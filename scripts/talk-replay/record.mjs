// Records a time-driven canvas page to MP4, fast: the GPU draws each frame, the page
// reads the pixels itself (WebCodecs VideoFrame) and posts raw RGBA to this script,
// which pipes them to ffmpeg. Lossless up to the x264 encode.
//
// The page contract (nothing else is assumed):
//   <dir>/<page>?record&format=<key> sizes its first <canvas> to the format's pixels and sets
//   window.replay = { DURATION, seek(t), ready, error }, where seek(t) draws the frame at t seconds.
//   The canvas is opaque.
//
// node record.mjs <dir> --format <key>=<W>x<H> [--format ...] --out <path with {format}>
//   [--fps 30] [--draft] [--crf 19] [--preset slow] [--jobs N] [--limit N] [--page index.html]
//   [--stills t1,t2,...] [--force]
//
//   --out     an .mp4 path; must contain {format} when more than one format is given.
//             With --stills, a directory: each still is <format>-<t>.png.
//   --draft   10fps and x264 -preset medium, to check motion before the full render.
//   --jobs    how many formats render at once, each in its own process (default: all).
//   --limit   only the first N frames, for timing and quick checks.
//   --force   overwrite an existing output file.
import http from "node:http";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const PLAYWRIGHT = `${process.env.HOME}/Projects/playhtml/node_modules/playwright/index.mjs`;
// Metal-backed ANGLE: about 10x faster canvas drawing than the default SwiftShader on a Mac.
const CHROME_ARGS = ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"];
const TYPES = {
  ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".otf": "font/otf",
  ".ttf": "font/ttf", ".woff": "font/woff", ".woff2": "font/woff2",
};
const BATCH = 30; // frames per page.evaluate
const IN_FLIGHT = 3; // frame uploads the page keeps open while it draws the next

function parseArgs(argv) {
  const o = { formats: [], fps: undefined, draft: false, crf: 19, preset: undefined, jobs: undefined, limit: undefined, page: "index.html", stills: undefined, force: false };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); return argv[++i]; };
    if (a === "--format") {
      const m = /^([^=]+)=(\d+)x(\d+)$/.exec(val());
      if (!m) throw new Error(`--format must look like 169=1920x1080, got ${argv[i]}`);
      o.formats.push({ key: m[1], w: Number(m[2]), h: Number(m[3]) });
    } else if (a === "--out") o.out = val();
    else if (a === "--fps") o.fps = Number(val());
    else if (a === "--draft") o.draft = true;
    else if (a === "--crf") o.crf = Number(val());
    else if (a === "--preset") o.preset = val();
    else if (a === "--jobs") o.jobs = Number(val());
    else if (a === "--limit") o.limit = Number(val());
    else if (a === "--page") o.page = val();
    else if (a === "--stills") o.stills = val().split(",").map(Number);
    else if (a === "--force") o.force = true;
    else if (a.startsWith("--")) throw new Error(`unknown option ${a}`);
    else rest.push(a);
  }
  if (rest.length !== 1) throw new Error("give exactly one page folder");
  o.dir = resolve(rest[0]);
  if (!o.formats.length) throw new Error("give at least one --format key=WxH");
  if (!o.out) throw new Error("give --out");
  if (o.formats.length > 1 && !o.stills && !o.out.includes("{format}")) throw new Error("--out must contain {format} when recording several formats");
  o.fps ??= o.draft ? 10 : 30;
  o.preset ??= o.draft ? "medium" : "slow";
  for (const [k, v] of [["fps", o.fps], ["crf", o.crf], ["jobs", o.jobs ?? 1], ["limit", o.limit ?? 1]]) {
    if (!Number.isFinite(v) || v <= 0) throw new Error(`--${k} must be a positive number`);
  }
  if (o.stills?.some((t) => !Number.isFinite(t))) throw new Error("--stills must be numbers, like 3,9,24.9");
  return o;
}

/** Serves the page folder and receives frames, on 127.0.0.1 only. */
async function startServer(dir, onFrame) {
  const server = http.createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (req.method === "POST" && path.startsWith("/__frame/")) {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        try { onFrame(Number(path.slice(9)), Buffer.concat(chunks)); res.writeHead(200, { "content-type": "text/plain" }).end("ok"); }
        catch (e) { res.writeHead(500).end(e.message); }
      });
      return;
    }
    const file = join(dir, path.slice(1) || "index.html");
    if (!file.startsWith(dir + sep) || !existsSync(file)) return res.writeHead(404).end();
    res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" }).end(readFileSync(file));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return server;
}

async function recordOne(o, fmt, out) {
  const { w, h, key } = fmt;
  const started = performance.now();
  let deliver = () => { throw new Error("a frame arrived before recording started"); };
  const server = await startServer(o.dir, (i, buf) => deliver(i, buf));
  const { chromium } = await import(PLAYWRIGHT);
  const browser = await chromium.launch({ args: CHROME_ARGS });
  try {
    const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    page.on("requestfailed", (r) => errors.push(`request failed: ${r.url()} ${r.failure()?.errorText}`));
    page.on("response", (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
    const failOnErrors = () => { if (errors.length) throw new Error(`page errors in ${key}:\n  ${errors.join("\n  ")}`); };

    await page.goto(`http://127.0.0.1:${server.address().port}/${o.page}?record&format=${encodeURIComponent(key)}`);
    await page.waitForFunction(() => window.replay?.ready || window.replay?.error);
    const info = await page.evaluate(() => {
      const c = document.querySelector("canvas");
      const gl = document.createElement("canvas").getContext("webgl");
      const ext = gl?.getExtension("WEBGL_debug_renderer_info");
      return {
        error: window.replay.error, duration: window.replay.DURATION,
        canvas: c ? [c.width, c.height] : null,
        renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null,
        videoFrame: typeof VideoFrame === "function",
      };
    });
    if (info.error) throw new Error(`page reported: ${info.error}`);
    failOnErrors();
    if (!(info.duration > 0)) throw new Error(`window.replay.DURATION must be a positive number, got ${info.duration}`);
    if (!info.canvas) throw new Error("the page has no <canvas>");
    if (info.canvas[0] !== w || info.canvas[1] !== h) throw new Error(`canvas is ${info.canvas.join("x")} but format ${key} is ${w}x${h}`);
    if (!info.renderer) throw new Error("could not read the WebGL renderer, so cannot confirm the GPU is drawing");
    if (/swiftshader|software/i.test(info.renderer)) throw new Error(`Chromium fell back to software drawing (${info.renderer}); this would be about 10x slower`);
    if (!info.videoFrame) throw new Error("this Chromium has no WebCodecs VideoFrame");

    if (o.stills) {
      mkdirSync(out, { recursive: true });
      for (const t of o.stills) {
        const url = await page.evaluate((t) => { window.replay.seek(t); return document.querySelector("canvas").toDataURL("image/png"); }, t);
        failOnErrors();
        const file = join(out, `${key}-${t}.png`);
        if (existsSync(file) && !o.force) throw new Error(`${file} exists; pass --force to overwrite`);
        writeFileSync(file, Buffer.from(url.slice(url.indexOf(",") + 1), "base64"));
      }
      console.log(`${key}: ${o.stills.length} stills in ${out}`);
      return;
    }

    // Same frame count as the original recorder: frames 0..ceil(DURATION*fps) inclusive.
    const total = Math.min(Math.ceil(info.duration * o.fps) + 1, o.limit ?? Infinity);
    mkdirSync(dirname(out), { recursive: true });
    const ff = spawn("ffmpeg", ["-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${w}x${h}`,
      "-framerate", String(o.fps),
      // pipe:0, not "-": on macOS "-" makes ffmpeg read the pipe's buffer size as the file size.
      "-i", "pipe:0",
      "-c:v", "libx264", "-preset", o.preset, "-crf", String(o.crf), "-pix_fmt", "yuv420p", "-movflags", "+faststart", out],
      { stdio: ["pipe", "inherit", "inherit"] });
    const encoded = new Promise((res, rej) => {
      ff.on("error", rej);
      ff.on("close", (c) => (c === 0 ? res() : rej(new Error(`ffmpeg exited ${c} for ${key}`))));
    });
    const frameBytes = w * h * 4;
    const waiting = new Map();
    let next = 0;
    deliver = (i, buf) => {
      if (!Number.isInteger(i) || i < next || i >= total || waiting.has(i)) throw new Error(`unexpected frame ${i}`);
      if (buf.length !== frameBytes) throw new Error(`frame ${i} is ${buf.length} bytes, expected ${frameBytes}`);
      waiting.set(i, buf);
    };
    const writeReady = async () => {
      while (waiting.has(next)) {
        const buf = waiting.get(next);
        waiting.delete(next++);
        if (!ff.stdin.write(buf)) await Promise.race([new Promise((r) => ff.stdin.once("drain", r)), encoded.then(() => { throw new Error("ffmpeg closed early"); })]);
      }
    };
    let lastLog = performance.now();
    for (let first = 0; first < total; first += BATCH) {
      const count = Math.min(BATCH, total - first);
      await page.evaluate(async ({ first, count, fps, inFlight }) => {
        const canvas = document.querySelector("canvas");
        const open = new Set();
        for (let i = first; i < first + count; i++) {
          window.replay.seek(i / fps);
          const frame = new VideoFrame(canvas, { timestamp: Math.round((i * 1e6) / fps) });
          const pixels = new Uint8Array(frame.allocationSize({ format: "RGBA" }));
          await frame.copyTo(pixels, { format: "RGBA" });
          frame.close();
          // A Blob body uploads in ~10ms; a typed-array body takes ~400ms for 8MB.
          const sent = fetch(`/__frame/${i}`, { method: "POST", body: new Blob([pixels]) }).then(async (r) => {
            const body = await r.text();
            if (!r.ok) throw new Error(`frame ${i} upload: ${r.status} ${body}`);
            open.delete(sent);
          });
          open.add(sent);
          if (open.size >= inFlight) await Promise.race(open);
        }
        await Promise.all(open);
      }, { first, count, fps: o.fps, inFlight: IN_FLIGHT });
      failOnErrors();
      await writeReady();
      if (next !== first + count) throw new Error(`${key}: expected ${first + count} frames written, have ${next}`);
      if (performance.now() - lastLog > 5000 || next === total) {
        lastLog = performance.now();
        console.log(`${key}: frame ${next}/${total}, ${((performance.now() - started) / next).toFixed(0)}ms per frame so far`);
      }
    }
    ff.stdin.end();
    await encoded;

    const probe = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=nb_frames,width,height", "-of", "csv=p=0", out], { encoding: "utf8" });
    if (probe.status !== 0) throw new Error(`ffprobe failed on ${out}: ${probe.stderr}`);
    const [pw, ph, frames] = probe.stdout.trim().split(",").map(Number);
    if (pw !== w || ph !== h || frames !== total) throw new Error(`${out} is ${pw}x${ph} with ${frames} frames, expected ${w}x${h} with ${total}`);
    const secs = (performance.now() - started) / 1000;
    console.log(`${key}: done, ${total} frames (${(total / o.fps).toFixed(2)}s of video) in ${secs.toFixed(1)}s, ${((secs * 1000) / total).toFixed(0)}ms per frame -> ${out}`);
  } finally {
    await browser.close();
    server.close();
  }
}

const o = parseArgs(process.argv.slice(2));
const outFor = (key) => resolve(o.out.replaceAll("{format}", key));
for (const f of o.formats) {
  const out = outFor(f.key);
  if (!o.stills && existsSync(out) && !o.force) throw new Error(`${out} exists; pass --force to overwrite`);
}

if (o.formats.length === 1) {
  await recordOne(o, o.formats[0], outFor(o.formats[0].key));
} else {
  // One process per format, so each gets its own browser and ffmpeg.
  const self = fileURLToPath(import.meta.url);
  const shared = ["--fps", String(o.fps), "--crf", String(o.crf), "--preset", o.preset, "--page", o.page];
  if (o.limit) shared.push("--limit", String(o.limit));
  if (o.stills) shared.push("--stills", o.stills.join(","));
  if (o.force) shared.push("--force");
  const queue = [...o.formats];
  const started = performance.now();
  const failures = [];
  const worker = async () => {
    while (queue.length) {
      const f = queue.shift();
      const child = spawn(process.execPath, [self, o.dir, "--format", `${f.key}=${f.w}x${f.h}`, "--out", o.stills ? o.out : outFor(f.key), ...shared], { stdio: "inherit" });
      const code = await new Promise((r) => child.on("close", r));
      if (code !== 0) failures.push(f.key);
    }
  };
  await Promise.all(Array.from({ length: Math.min(o.jobs ?? o.formats.length, o.formats.length) }, worker));
  if (failures.length) { console.error(`failed: ${failures.join(", ")}`); process.exit(1); }
  console.log(`all ${o.formats.length} formats in ${((performance.now() - started) / 1000).toFixed(1)}s`);
}
