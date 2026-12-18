// Self-hosts media from the Coda creations doc.
//
// In Dec 2026 Coda turned off its imgix proxy (codaio.imgix.net answers 410)
// and the old codahosted.io links 404. Blobs are now served from
// https://coda.io/blobs/docs/<doc>/blobs/<blob>/<hash>?t=<token>, where the
// token is a short-lived (15 minute) doc-wide JWT. So the sync downloads every
// image once into public/creation-images and links to the local copy.
//
// A fresh token comes from the Coda API (CODA_API_TOKEN, which needs access to
// the creations doc), or from CODA_BLOB_TOKEN for a manual run.
import { spawnSync } from "child_process";
import fs from "fs";
import path from "path";
import sharp from "sharp";

export const CREATIONS_DOC_ID = "_ObKm8enqO";
const CREATIONS_TABLE_ID = "grid-XKBPGXQRwp";

export const IMAGE_DIR = path.join(__dirname, "../public/creation-images");
const IMAGE_URL_PREFIX = "/creation-images";
// Wide enough for the full-width hero on a 2x screen, small enough to keep
// the repo and Cloudflare deploys light.
const MAX_IMAGE_WIDTH = 2000;
const IMAGE_EXTENSIONS = ["webp", "gif", "svg"];

export class MediaLinkError extends Error {}

// Matches legacy codahosted.io / codaio.imgix.net links and new coda.io/blobs
// links: .../docs/<doc>/blobs/<blob>/<hash>
const BLOB_URL_RE = /docs\/([^/]+)\/blobs\/(bl-[^/?#]+)\/([a-f0-9]+)/;

export function parseBlobUrl(
  url: string,
): { docId: string; blobId: string; hash: string } | null {
  const match = url?.match(BLOB_URL_RE);
  if (!match) return null;
  return { docId: match[1], blobId: match[2], hash: match[3] };
}

export function getLocalImagePath(blobId: string): string | null {
  for (const ext of IMAGE_EXTENSIONS) {
    const file = path.join(IMAGE_DIR, `${blobId}.${ext}`);
    if (fs.existsSync(file) && fs.statSync(file).size > 0) {
      return `${IMAGE_URL_PREFIX}/${blobId}.${ext}`;
    }
  }
  return null;
}

let tokenPromise: Promise<string> | null = null;

// Returns a fresh doc-wide blob token for the creations doc.
export function getBlobToken(): Promise<string> {
  if (!tokenPromise) tokenPromise = fetchBlobToken();
  return tokenPromise;
}

async function fetchBlobToken(): Promise<string> {
  if (process.env.CODA_BLOB_TOKEN) return process.env.CODA_BLOB_TOKEN;

  const apiToken = process.env.CODA_API_TOKEN;
  if (!apiToken) {
    throw new MediaLinkError(
      "New Coda media needs downloading, but CODA_API_TOKEN is not set. " +
        "Add a Coda API token with access to the creations doc as a GitHub secret.",
    );
  }
  const resp = await fetch(
    `https://coda.io/apis/v1/docs/${CREATIONS_DOC_ID}/tables/${CREATIONS_TABLE_ID}/rows?valueFormat=rich&limit=50`,
    { headers: { Authorization: `Bearer ${apiToken}` } },
  );
  if (!resp.ok) {
    throw new MediaLinkError(
      `Coda API returned ${resp.status} when fetching a blob token: ${await resp.text()}`,
    );
  }
  const match = (await resp.text()).match(/coda\.io\/blobs\/[^"\s]*?[?&]t=([^"&\s]+)/);
  if (!match) {
    throw new MediaLinkError(
      "Could not find a signed blob link in the Coda API response",
    );
  }
  return match[1];
}

// A link to the blob that works right now (valid for ~15 minutes).
export async function getFreshBlobUrl(url: string): Promise<string> {
  const parsed = parseBlobUrl(url);
  if (!parsed) throw new MediaLinkError(`Not a Coda blob link: ${url}`);
  if (parsed.docId !== CREATIONS_DOC_ID) {
    throw new MediaLinkError(
      `Blob ${parsed.blobId} lives in Coda doc ${parsed.docId}, which this sync has no token for`,
    );
  }
  const token = await getBlobToken();
  return `https://coda.io/blobs/docs/${parsed.docId}/blobs/${parsed.blobId}/${parsed.hash}?t=${token}`;
}

// Saves an image blob into public/creation-images and returns its site path.
// Animated GIFs and SVGs are kept as-is; everything else becomes a resized webp.
export async function saveImage(
  blobId: string,
  buffer: Buffer,
  contentType: string,
): Promise<string> {
  fs.mkdirSync(IMAGE_DIR, { recursive: true });
  let ext = "webp";
  let output: Buffer;
  if (contentType.includes("svg")) {
    ext = "svg";
    output = buffer;
  } else if (contentType.includes("gif")) {
    ext = "gif";
    output = buffer;
  } else {
    const toWebp = (input: Buffer) =>
      sharp(input, { failOn: "none" })
        .rotate() // respect EXIF orientation
        .resize({ width: MAX_IMAGE_WIDTH, withoutEnlargement: true })
        .webp({ quality: 80 })
        .toBuffer();
    try {
      output = await toWebp(buffer);
    } catch {
      // sharp's prebuilt binary can't decode some formats (notably HEIC
      // from iPhones), so let ImageMagick turn it into a PNG first.
      console.log(`sharp can't read ${blobId} (${contentType}), using ImageMagick`);
      output = await toWebp(convertWithImageMagick(buffer));
    }
  }
  const file = path.join(IMAGE_DIR, `${blobId}.${ext}`);
  fs.writeFileSync(file, output);
  console.log(
    `Saved image ${blobId}.${ext} (${(output.length / 1024).toFixed(0)}KB)`,
  );
  return `${IMAGE_URL_PREFIX}/${blobId}.${ext}`;
}

function convertWithImageMagick(buffer: Buffer): Buffer {
  const result = spawnSync("convert", ["-", "png:-"], {
    input: buffer,
    maxBuffer: 512 * 1024 * 1024,
  });
  if (result.status !== 0 || !result.stdout?.length) {
    throw new MediaLinkError(
      `ImageMagick could not convert image: ${result.stderr?.toString() ?? result.error}`,
    );
  }
  return result.stdout;
}

// Downloads a blob that has no local copy yet.
export async function downloadBlob(
  url: string,
): Promise<{ buffer: Buffer; contentType: string; freshUrl: string }> {
  const freshUrl = await getFreshBlobUrl(url);
  const resp = await fetch(freshUrl);
  if (!resp.ok) {
    throw new MediaLinkError(`Coda blob returned ${resp.status} for ${url}`);
  }
  const contentType = resp.headers.get("Content-Type") ?? "";
  const buffer = Buffer.from(await resp.arrayBuffer());
  return { buffer, contentType, freshUrl };
}

export function deleteUnreferencedImages(referenced: Set<string>) {
  if (!fs.existsSync(IMAGE_DIR)) return;
  for (const file of fs.readdirSync(IMAGE_DIR)) {
    const blobId = file.replace(/\.[^.]+$/, "");
    if (blobId.startsWith("bl-") && !referenced.has(blobId)) {
      console.log(`Deleting unreferenced image: ${file}`);
      fs.unlinkSync(path.join(IMAGE_DIR, file));
    }
  }
}
