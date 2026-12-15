// Saves a talk's room (every loop and every answer) to a JSON file. It only
// reads: it opens the stage page, which never presents, so phones ignore it.
// The file has phone ids in it, so keep it out of the repo.
//
//   node scripts/talk-replay/fetch-room.mjs <event> <room.json>      e.g. ncm-2026
//
// Uses the Playwright installed in ~/Projects/playhtml.
const { chromium } = await import(`${process.env.HOME}/Projects/playhtml/node_modules/playwright/index.mjs`);
import { writeFileSync } from "node:fs";

const [event, out] = process.argv.slice(2);
if (!event || !out) throw new Error("usage: fetch-room.mjs <event> <room.json>");
const browser = await chromium.launch();
try {
  const page = await (await browser.newContext()).newPage();
  await page.goto(`https://spencer.place/talk/stage/?event=${encodeURIComponent(event)}#1`);
  await page.waitForSelector(".talk-stage__live", { state: "attached" });
  // The page's room fills in over the socket; give it a moment to sync.
  await page.waitForTimeout(6000);
  const room = await page.evaluate(() => {
    const read = (name) => window.playhtml.createPageData(name, {}).getData();
    return { loops: read("talk-title-loops"), answers: read("talk-answers") };
  });
  const loops = Object.keys(room.loops).length;
  if (!loops) throw new Error(`the ${event} room has no loops: check the event name`);
  writeFileSync(out, JSON.stringify(room));
  console.log(`${event}: ${loops} loops, ${Object.keys(room.answers).length} answers -> ${out}`);
} finally {
  await browser.close();
}
