# Framecatcher

Catch great photos from any video, right in your browser: https://framecatcher.vercel.app

The page's Content Security Policy blocks it from sending anything out, so a video cannot be uploaded.

## Use it

1. Choose a video, or drop one on the page.
2. Slide to a moment you like and tap **Take photo**.
3. Open **My photos** to view, share or save them.

Want a set? Switch to **Many photos** and pick one: the 6, 12 or 24 best frames, one every few seconds, or a quick burst. Drag the pink ends of the strip to use only part of the video.

- **New video** goes back to the start. Your photos and the open video are kept.
- Zoom with the + and − buttons, a pinch or the mouse wheel. Zoom is for looking closer; photos keep the whole picture.
- Drag the picture to go frame by frame, or tap it to play.
- Hold a photo in the list to select several. Several photos save as one ZIP.
- On a phone, add the page to your home screen to use it like an app, even offline.

Keyboard: Space plays, arrow keys step a frame (a second with Shift), Enter takes the photo, + and − zoom, 0 resets the zoom.

## Limits

- Opens whatever your browser can play. MP4 (H.264) and WebM are the safest choices.
- One frame step is 1/30 second, whatever the video's frame rate.
- Up to 5,000 photos per run, and 4 GB per ZIP.
- Photos live in memory. Save them before closing the page.

## Code

There is nothing to build: open `index.html`, or host the folder anywhere.

| File | Contents |
| --- | --- |
| `assets/core.js` | Sampling, best-frame choice, file names, ZIP writer. No DOM. |
| `assets/decoder.js` | Seeking, capturing and rating frames with off-screen video elements |
| `assets/aperture.js` | The animated iris |
| `assets/script.js` | Interface |
| `sw.js`, `manifest.webmanifest` | Install and offline support |
| `tests/` | Unit tests for `core.js`. Run `node --test` |

## Third-party

- [lightGallery](https://www.lightgalleryjs.com) 3.0.0, GPL-3.0 or commercial licence (`assets/lightgallery/LICENSE`)
- Gabarito font, SIL Open Font License (`assets/fonts/OFL.txt`)
