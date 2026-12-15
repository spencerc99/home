// Builds a ready-to-record replay folder from a saved room (see fetch-room.mjs):
// the page, its font and paper texture from public/, and data.json, in which
// phone ids become plain person numbers and times become milliseconds from the
// first loop. A wish whose text is listed in the --exclude file is left out.
//
//   node scripts/talk-replay/build-data.mjs <room.json> <out-folder> --credit "NCM, 26 November 2026" [--exclude wishes.json]
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const pub = join(here, "../../public");
const args = process.argv.slice(2);
const option = (name) => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  if (v === undefined) throw new Error(`${name} needs a value`);
  args.splice(i, 2);
  return v;
};
const credit = option("--credit");
const excludeFile = option("--exclude");
const [src, out] = args;
if (!src || !out || !credit) throw new Error('usage: build-data.mjs <room.json> <out-folder> --credit "<where, date>" [--exclude wishes.json]');

const room = JSON.parse(readFileSync(src, "utf8"));
const exclude = new Set(excludeFile ? JSON.parse(readFileSync(excludeFile, "utf8")) : []);
const at = (key) => parseInt(key.split(":")[1], 36);
const pidOf = (key) => key.split(":")[0];

const loopKeys = Object.keys(room.loops).sort((a, b) => at(a) - at(b));
if (!loopKeys.length) throw new Error(`${src} has no loops`);
const wishKeys = Object.entries(room.answers)
  .filter(([, a]) => a.kind === "wish")
  .sort(([, a], [, b]) => a.at - b.at)
  .map(([k]) => k);
const t0 = at(loopKeys[0]);

const people = new Map();
const person = (pid, color) => {
  if (!people.has(pid)) people.set(pid, { n: people.size, color });
  return people.get(pid).n;
};
const loops = loopKeys.map((key) => {
  const loop = room.loops[key];
  if (!loop.color || !Array.isArray(loop.points)) throw new Error(`loop ${key} is missing its colour or points`);
  return { p: person(pidOf(key), loop.color), t: at(key) - t0, c: loop.color, pts: loop.points.map((v) => Math.round(v * 1000) / 1000) };
});
const skipped = [];
const wishes = [];
for (const key of wishKeys) {
  const a = room.answers[key];
  if (typeof a.text !== "string" || !a.color || !a.at) throw new Error(`wish ${key} is missing text, colour or time`);
  if (exclude.has(a.text)) { skipped.push(a.text); continue; }
  wishes.push({ p: person(pidOf(key), a.color), t: a.at - t0, c: a.color, text: a.text });
}
const data = { credit, people: [...people.values()].map((v) => v.color), loops, wishes };

mkdirSync(out, { recursive: true });
writeFileSync(join(out, "data.json"), JSON.stringify(data));
copyFileSync(join(here, "index.html"), join(out, "index.html"));
copyFileSync(join(pub, "talk/perpetual-play/img/paper.webp"), join(out, "paper.webp"));
for (const w of ["Regular", "Bold"]) copyFileSync(join(pub, `fonts/VulfSansDemo-${w}.otf`), join(out, `VulfSansDemo-${w}.otf`));
console.log(`people ${data.people.length}, loops ${loops.length}, wishes ${wishes.length}, left out ${skipped.length}${skipped.length ? ": " + skipped.join(" | ") : ""}`);
console.log(`replay folder: ${out}`);
