# Video Frame Extractor

A camera for your videos. Slide to a moment, tap the shutter, keep the photo.

Everything happens in your browser. The page's Content Security Policy blocks it from sending anything out, so a video cannot be uploaded.

## Use it

Open `index.html`, or host the folder anywhere over HTTPS (GitHub Pages works) to install it on a phone and use it offline. There is nothing to build.

| Mode | What the shutter does |
| --- | --- |
| Photo | Takes the frame you are looking at |
| Burst | Takes 5 to 30 photos across one second |
| Best shots | Checks the range and keeps the sharpest, most varied frames |
| Interval | Takes a photo every 0.1 to 30 seconds, or any gap you set |

- Drag the strip to move through the video, or drag the picture to go frame by frame. Tap the picture to play.
- In Best shots and Interval, drag the pink handles to set the range.
- Tap the shutter again during a run to stop. Photos already taken are kept.
- Photos collect in the roll, across several videos if you like. Hold one to select, swipe to browse, then share or save. Several photos save as one ZIP.
- Photo settings: JPG, PNG or WebP, size and quality.

Keyboard: Space plays, arrow keys step a frame (a second with Shift), Enter takes a photo.

## Limits

- Opens whatever your browser can play. MP4 (H.264) and WebM are the safest choices.
- One frame step is 1/30 second, whatever the video's frame rate.
- Up to 5,000 photos per run, and 4 GB per ZIP.
- Photos live in memory. Save them before closing the page.

## Code

| File | Contents |
| --- | --- |
| `assets/core.js` | Sampling, best-shot choice, file names, ZIP writer. No DOM. |
| `assets/decoder.js` | Seeking, capturing and rating frames with off-screen video elements |
| `assets/aperture.js` | The animated iris |
| `assets/script.js` | Interface |
| `sw.js`, `manifest.webmanifest` | Install and offline support |
| `tests/` | Unit tests for `core.js`. Run `node --test` |

Plain HTML, CSS and JavaScript with no dependencies. The Gabarito font is bundled under the SIL Open Font License (`assets/fonts/OFL.txt`).
