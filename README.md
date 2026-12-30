# Video Frame Extractor

Pull still images from a video in your browser. Nothing is uploaded: the page's Content Security Policy blocks all outgoing requests.

## Use it

Open `index.html`. There is nothing to install or build.

1. Drop a video anywhere on the page, or choose one.
2. Drag the yellow handles, or type times such as `1:23.5`, to set the range.
3. Choose how many frames to take: per second, seconds apart, or a total. Yellow ticks on the timeline show where each frame will come from.
4. Extract, then download all the frames or only the ones you select. Several frames download as one ZIP.

**Save this frame** takes a single still at the current time.

## Features

- JPG, PNG or WebP, at original size, 1080p, 720p or 480p
- Skips near-identical frames, which suits slides and screen recordings
- Stop at any time and keep the frames already extracted
- Viewer with actual size, copy, download and select
- Handles recordings with no stored length, such as those made with MediaRecorder
- Remembers your settings, follows light or dark mode, works on phones and by keyboard

| Key | Action |
| --- | --- |
| Space | Play or pause |
| Left, Right | Move 1/30 second (with Shift, 1 second) |
| I, O | Set the start or end to the current time |
| S | Save this frame |
| Shift + click a checkbox | Select a run of frames |

## Limits

- Opens whatever your browser can play. MP4 (H.264) and WebM are the safest choices.
- Up to 5,000 frames per run, and 4 GB per ZIP.

## Code

| File | Contents |
| --- | --- |
| `assets/core.js` | Time parsing, sampling, file names, ZIP writer. No DOM. |
| `assets/decoder.js` | Loading, seeking and capturing with off-screen video elements |
| `assets/script.js` | Interface |
| `tests/` | Unit tests for `core.js`. Run `node --test` |

Plain HTML, CSS and JavaScript with no dependencies. The Archivo font is bundled under the SIL Open Font License (`assets/fonts/OFL.txt`).
