# Talk replay

Turns a Play Together talk's room into a short video: every loop the audience drew, in the order they drew it, then every wish, ending on the finale slide. Each person keeps their own colour, and a row of dots along the bottom shows who was there.

## Make a replay

1. Save the room. Pass the event name the talk used (`?event=` on the stage):

   ```bash
   node scripts/talk-replay/fetch-room.mjs ncm-2026 ~/Movies/ncm-2026/room.json
   ```

   The file contains phone ids, so keep it out of the repo.

2. Build the replay folder. It holds the page, its font and paper, and `data.json` with the phone ids removed:

   ```bash
   node scripts/talk-replay/build-data.mjs ~/Movies/ncm-2026/room.json ~/Movies/ncm-2026/page --credit "NCM, 26 November 2026"
   ```

   To leave wishes out, list their exact text in a JSON array and add `--exclude wishes.json`.

3. Record it:

   ```bash
   node scripts/talk-replay/record.mjs ~/Movies/ncm-2026/page --format 45=1080x1350 --format 916=1080x1920 --format 169=1920x1080 --out ~/Movies/ncm-2026/replay-{format}.mp4
   ```

   A 25-second 1920x1080 video takes about 20 seconds.

To watch or scrub through it first, serve the page folder (for example `bunx serve ~/Movies/ncm-2026/page`) and open it in a browser.

## Formats

The page knows these format keys. Pass the matching size to `--format`.

| Key | Size | For |
| --- | --- | --- |
| `45` | 1080x1350 | Instagram feed |
| `916` | 1080x1920 | Reels, TikTok, Stories |
| `169` | 1920x1080 | YouTube, X, LinkedIn, slides |
| `191` | 1920x1006 | Wide link-style posts |

In the tall formats the loops are drawn upright, the way the phones held them. In the wide ones they are drawn on their side, the way the finale slide showed them.

## Recorder options

| Option | What it does |
| --- | --- |
| `--draft` | Records at 10fps with faster encoding, to check the motion before the full render |
| `--stills 3,9,24.9` | Saves PNGs at those times, in seconds, instead of a video. `--out` is then a folder |
| `--limit N` | Records only the first N frames |
| `--force` | Overwrites a video that already exists |

The recorder works with any page that sets `window.replay = { DURATION, seek(t), ready }` and sizes its canvas from `?record&format=<key>`, not only this one.

## Needs

- Playwright, from `~/Projects/playhtml/node_modules`
- `ffmpeg`
- A Mac. The recorder draws with the GPU through Metal, and stops with an error if the GPU is off.

Change the title, byline and prompt in `index.html`. The credit line comes from `--credit`.
