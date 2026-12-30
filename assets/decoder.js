/* Reads frames from a video file through off-screen <video> elements. */
(function () {
    'use strict';

    const LOAD_TIMEOUT = 20000;
    const SEEK_TIMEOUT = 15000;
    const PRESENT_TIMEOUT = 250;
    // Aim just inside a frame: a time exactly on a boundary can round to the previous one.
    const NUDGE = 0.001;

    const aborted = () => new DOMException('Stopped', 'AbortError');

    /** Resolves on `type`; rejects on media error, abort or timeout. Always cleans up. */
    function once(target, type, { signal, timeout, message }) {
        return new Promise((resolve, reject) => {
            if (signal?.aborted) return reject(aborted());
            const listeners = new AbortController();
            const finish = (fn, value) => {
                clearTimeout(timer);
                listeners.abort();
                fn(value);
            };
            const timer = setTimeout(() => finish(reject, new Error(message)), timeout);
            const options = { signal: listeners.signal };
            target.addEventListener(type, () => finish(resolve), options);
            target.addEventListener('error', () => finish(reject, new Error(message)), options);
            signal?.addEventListener('abort', () => finish(reject, aborted()), options);
        });
    }

    async function load(video, url, signal) {
        const message = 'This browser can’t read that video. Try an MP4 or WebM file.';
        const options = { signal, timeout: LOAD_TIMEOUT, message };
        const ready = once(video, 'loadedmetadata', options);
        video.src = url;
        video.load();
        await ready;
        if (!video.videoWidth) throw new Error('That file has sound but no picture. Choose a video.');

        // Recordings made in a browser often omit their length. Seeking far
        // past the end makes the browser work it out.
        if (!Number.isFinite(video.duration)) {
            const known = once(video, 'seeked', options);
            video.currentTime = 1e7;
            await known;
            if (!Number.isFinite(video.duration)) {
                throw new Error('This video has no readable length. Save it again as an MP4 and retry.');
            }
        }
        // iOS holds back picture data until something asks for a frame.
        await seek(video, 0, signal, message);
    }

    async function seek(video, time, signal, message = 'A frame could not be read.') {
        const target = Math.max(0, Math.min(time + NUDGE, video.duration - NUDGE));
        const done = once(video, 'seeked', {
            signal, timeout: SEEK_TIMEOUT, message,
        });
        const shown = presented(video);
        video.currentTime = target;
        await done;
        await shown(PRESENT_TIMEOUT);
    }

    /**
     * "seeked" can fire some milliseconds before the new picture is drawable,
     * which would capture the previous frame. Call before seeking, then await
     * the returned function. The timeout covers browsers that skip the callback.
     */
    function presented(video) {
        if (!video.requestVideoFrameCallback) return async () => {};
        let id;
        const frame = new Promise((resolve) => { id = video.requestVideoFrameCallback(resolve); });
        return async (timeout) => {
            let timer;
            await Promise.race([frame, new Promise((resolve) => { timer = setTimeout(resolve, timeout); })]);
            clearTimeout(timer);
            video.cancelVideoFrameCallback(id);
        };
    }

    /** Waits for any seek in progress, so the picture matches currentTime. */
    async function settle(video) {
        if (!video.seeking && video.readyState >= 2) return;
        await once(video, video.seeking ? 'seeked' : 'canplay', {
            timeout: SEEK_TIMEOUT, message: 'That frame could not be read. Move to another time and try again.',
        });
    }

    function dispose(video) {
        video.removeAttribute('src');
        video.load();
    }

    async function open(url, signal) {
        const video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.preload = 'auto';
        try {
            await load(video, url, signal);
        } catch (error) {
            dispose(video);
            throw error;
        }
        return video;
    }

    const toBlob = (canvas, type, quality) => new Promise((resolve, reject) => {
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('A frame could not be saved.'))), type, quality);
    });

    /** Reuses its canvases, so make one per concurrent reader. */
    function createCapturer({ type, quality, maxHeight }) {
        const full = document.createElement('canvas');
        const small = document.createElement('canvas');
        const tiny = document.createElement('canvas');
        tiny.width = tiny.height = 16;
        const fullCtx = full.getContext('2d', { alpha: false });
        const smallCtx = small.getContext('2d', { alpha: false });
        const tinyCtx = tiny.getContext('2d', { alpha: false, willReadFrequently: true });

        return async function capture(video) {
            const scale = maxHeight ? Math.min(1, maxHeight / video.videoHeight) : 1;
            const width = Math.max(1, Math.round(video.videoWidth * scale));
            const height = Math.max(1, Math.round(video.videoHeight * scale));
            if (full.width !== width || full.height !== height) {
                full.width = width;
                full.height = height;
                const thumbScale = Math.min(1, 400 / Math.max(width, height));
                small.width = Math.max(1, Math.round(width * thumbScale));
                small.height = Math.max(1, Math.round(height * thumbScale));
            }
            fullCtx.imageSmoothingQuality = 'high';
            fullCtx.drawImage(video, 0, 0, width, height);
            smallCtx.drawImage(full, 0, 0, small.width, small.height);
            tinyCtx.drawImage(small, 0, 0, 16, 16);

            const rgba = tinyCtx.getImageData(0, 0, 16, 16).data;
            const signature = new Uint8Array(256);
            for (let i = 0; i < 256; i++) {
                signature[i] = (rgba[i * 4] * 77 + rgba[i * 4 + 1] * 150 + rgba[i * 4 + 2] * 29) >> 8;
            }
            const [blob, thumb] = await Promise.all([
                toBlob(full, type, quality), toBlob(small, 'image/jpeg', 0.75),
            ]);
            return { blob, thumb, signature, width, height };
        };
    }

    /** Rates a frame for sharpness and exposure on a small copy; saves nothing. */
    function createMeter() {
        const W = 160;
        const canvas = document.createElement('canvas');
        const tiny = document.createElement('canvas');
        tiny.width = tiny.height = 8;
        const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
        const tinyCtx = tiny.getContext('2d', { alpha: false, willReadFrequently: true });

        return async function measure(video) {
            const H = Math.max(3, Math.round(W * video.videoHeight / video.videoWidth));
            if (canvas.height !== H || canvas.width !== W) { canvas.width = W; canvas.height = H; }
            ctx.drawImage(video, 0, 0, W, H);
            tinyCtx.drawImage(canvas, 0, 0, 8, 8);
            const rgba = ctx.getImageData(0, 0, W, H).data;
            const luma = new Float32Array(W * H);
            let sum = 0;
            let squares = 0;
            for (let i = 0; i < luma.length; i++) {
                const y = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
                luma[i] = y;
                sum += y;
                squares += y * y;
            }
            const mean = sum / luma.length;
            // Mean squared Laplacian: high when edges are crisp, low when blurred.
            let edges = 0;
            for (let y = 1; y < H - 1; y++) {
                for (let x = 1; x < W - 1; x++) {
                    const i = y * W + x;
                    edges += (4 * luma[i] - luma[i - 1] - luma[i + 1] - luma[i - W] - luma[i + W]) ** 2;
                }
            }
            return {
                mean,
                contrast: Math.sqrt(Math.max(0, squares / luma.length - mean * mean)),
                sharpness: edges / ((W - 2) * (H - 2)),
                signature: tinyCtx.getImageData(0, 0, 8, 8).data.filter((_, i) => i % 4 !== 3),
            };
        };
    }

    /**
     * Visits `times` with several decoders at once and hands each result of
     * `createReader()(video)` to `onFrame(index, result | null)` in time order.
     * null means unreadable.
     */
    async function visit({ url, times, createReader, signal, lanes, onFrame }) {
        const waiting = new Map();
        let next = 0;
        let emitted = 0;

        async function lane() {
            const video = await open(url, signal);
            const read = createReader();
            try {
                while (next < times.length) {
                    const index = next++;
                    let frame = null;
                    try {
                        await seek(video, times[index], signal);
                        frame = await read(video);
                    } catch (error) {
                        if (error.name === 'AbortError') throw error;
                    }
                    if (signal.aborted) throw aborted();
                    waiting.set(index, frame);
                    while (waiting.has(emitted)) {
                        const ready = waiting.get(emitted);
                        waiting.delete(emitted);
                        onFrame(emitted++, ready);
                    }
                }
            } finally {
                dispose(video);
            }
        }

        const count = Math.max(1, Math.min(lanes, times.length));
        const results = await Promise.allSettled(Array.from({ length: count }, lane));
        if (signal.aborted) throw aborted();
        // A lane that fails to open is fine as long as another finished the work.
        if (emitted < times.length) throw results.find((r) => r.status === 'rejected').reason;
    }

    window.FrameDecoder = { seek, settle, open, dispose, createCapturer, createMeter, visit };
})();
