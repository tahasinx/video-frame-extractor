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
        const message = 'This browser can’t read that video. Try an MP4 (H.264) or WebM file.';
        const ready = once(video, 'loadeddata', { signal, timeout: LOAD_TIMEOUT, message });
        video.src = url;
        video.load();
        await ready;
        if (!video.videoWidth) throw new Error('That file has no picture, only sound. Choose a video file.');

        // Recordings made in a browser often omit their length. Seeking far
        // past the end makes the browser work it out.
        if (!Number.isFinite(video.duration)) {
            const known = once(video, 'seeked', { signal, timeout: LOAD_TIMEOUT, message });
            video.currentTime = 1e7;
            await known;
            if (!Number.isFinite(video.duration)) {
                throw new Error('This video has no readable length. Re-save it as an MP4 and try again.');
            }
            await seek(video, 0, signal);
        }
    }

    async function seek(video, time, signal) {
        const target = Math.max(0, Math.min(time + NUDGE, video.duration - NUDGE));
        const done = once(video, 'seeked', {
            signal, timeout: SEEK_TIMEOUT, message: 'A frame could not be read.',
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

    /**
     * Reads frames at `times` with several decoders at once and hands them to
     * `onFrame(index, frame | null)` in time order. null means unreadable.
     */
    async function extract({ url, times, output, signal, lanes, onFrame }) {
        const waiting = new Map();
        let next = 0;
        let emitted = 0;

        async function lane() {
            const video = await open(url, signal);
            const capture = createCapturer(output);
            try {
                while (next < times.length) {
                    const index = next++;
                    let frame = null;
                    try {
                        await seek(video, times[index], signal);
                        frame = await capture(video);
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

    window.FrameDecoder = { seek, settle, open, dispose, createCapturer, extract };
})();
