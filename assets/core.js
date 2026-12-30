/* Pure logic: no DOM, so it runs in the browser and under `node --test`. */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.FrameCore = api;
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    const MAX_FRAMES = 5000;
    const LOOKALIKE = 2; // mean difference, 0-255
    const EPS = 1e-6;

    /** 83.5 -> "1:23.50" */
    function formatTime(seconds, decimals = 2) {
        const unit = 10 ** decimals;
        const ticks = Math.round(Math.max(0, seconds) * unit);
        const whole = Math.floor(ticks / unit);
        const h = Math.floor(whole / 3600);
        const m = Math.floor((whole % 3600) / 60);
        const sec = String(whole % 60).padStart(2, '0');
        const frac = decimals ? '.' + String(ticks % unit).padStart(decimals, '0') : '';
        return (h ? `${h}:${String(m).padStart(2, '0')}` : `${m}`) + `:${sec}${frac}`;
    }

    /**
     * Number of frames a request produces, without building the list.
     * mode: "fps" (value per second), "interval" (seconds apart), "count" (total).
     */
    function sampleCount({ start, end, duration, mode, value }) {
        if (!(value > 0) || !(end >= start)) return 0;
        if (mode === 'count') return Math.floor(value);
        const step = mode === 'fps' ? 1 / value : value;
        let n = Math.floor((end - start) / step + EPS) + 1;
        // Nothing is displayed at exactly t = duration, so that sample is dropped.
        if (n > 1 && start + (n - 1) * step >= duration - EPS) n--;
        return n;
    }

    /** Sample times. Computed by multiplication, so long ranges do not drift. */
    function sampleTimes(req) {
        const n = Math.min(sampleCount(req), MAX_FRAMES);
        const { start, end, mode, value } = req;
        const step = mode === 'count' ? (n > 1 ? (end - start) / (n - 1) : 0)
            : mode === 'fps' ? 1 / value : value;
        return Array.from({ length: n }, (_, i) => start + i * step);
    }

    /** Mean absolute difference (0-255) between two equal-length luma signatures. */
    function difference(a, b) {
        let sum = 0;
        for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
        return sum / a.length;
    }

    /**
     * Chooses up to `n` candidates that are sharp and unlike each other.
     * Each candidate: { time, sharpness, mean, contrast, signature }.
     */
    function pickBest(candidates, n) {
        const usable = candidates.filter((c) => c.contrast > 6 && c.mean > 14 && c.mean < 244);
        const pool = (usable.length ? usable : candidates).map((c) => ({ c, apart: Infinity }));
        const sharpest = Math.max(1e-9, ...pool.map((p) => p.c.sharpness));
        const picked = [];
        while (picked.length < n && pool.length) {
            let best = -1;
            let bestValue = -1;
            pool.forEach((p, i) => {
                const value = 0.6 * Math.min(p.apart / 40, 1) + 0.4 * Math.sqrt(p.c.sharpness / sharpest);
                if (value > bestValue) { best = i; bestValue = value; }
            });
            const [{ c }] = pool.splice(best, 1);
            picked.push(c);
            for (let i = pool.length - 1; i >= 0; i--) {
                pool[i].apart = Math.min(pool[i].apart, difference(pool[i].c.signature, c.signature));
                if (pool[i].apart < LOOKALIKE) pool.splice(i, 1);
            }
        }
        return picked.sort((a, b) => a.time - b.time);
    }

    /** "My clip.mp4", 83.5, "jpg" -> "My clip_00-01-23.500.jpg"; sorts by time. */
    function frameName(videoName, seconds, ext) {
        const base = videoName.replace(/\.[^.]+$/, '')
            .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').slice(0, 80).trim() || 'video';
        const ms = Math.round(seconds * 1000);
        const p = (n, w = 2) => String(n).padStart(w, '0');
        const s = Math.floor(ms / 1000);
        return `${base}_${p(Math.floor(s / 3600))}-${p(Math.floor(s / 60) % 60)}-${p(s % 60)}.${p(ms % 1000, 3)}.${ext}`;
    }

    /** Adds " (2)" and so on, so no file overwrites another in an archive. */
    function uniqueNames(names) {
        const used = new Set();
        return names.map((name) => {
            let out = name;
            for (let i = 2; used.has(out); i++) out = name.replace(/(\.[^.]+)$/, ` (${i})$1`);
            used.add(out);
            return out;
        });
    }

    const CRC = new Uint32Array(256).map((_, n) => {
        for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
        return n;
    });

    function crc32(bytes) {
        let c = 0xffffffff;
        for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
        return (c ^ 0xffffffff) >>> 0;
    }

    /**
     * Store-only ZIP. Images are already compressed, so deflating gains nothing.
     * Entries are read one at a time and the blobs are referenced, not copied.
     * @param {{name: string, blob: Blob}[]} files
     */
    async function buildZip(files, onProgress = () => {}) {
        const total = files.reduce((sum, f) => sum + f.blob.size + 200, 0);
        if (total > 0xffffffff || files.length > 0xffff) {
            throw new Error('That is over the 4 GB ZIP limit. Select fewer frames and try again.');
        }
        const now = new Date();
        const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
        const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
        const encoder = new TextEncoder();
        const body = [];
        const directory = [];
        let offset = 0;
        let directorySize = 0;

        for (let i = 0; i < files.length; i++) {
            const { blob } = files[i];
            const name = encoder.encode(files[i].name);
            const crc = crc32(new Uint8Array(await blob.arrayBuffer()));

            // Fields shared by the local header and the central directory entry.
            const common = new DataView(new ArrayBuffer(26));
            common.setUint16(0, 20, true);
            common.setUint16(2, 0x0800, true); // UTF-8 names
            common.setUint16(6, time, true);
            common.setUint16(8, date, true);
            common.setUint32(10, crc, true);
            common.setUint32(14, blob.size, true);
            common.setUint32(18, blob.size, true);
            common.setUint16(22, name.length, true);

            const local = new Uint8Array(30);
            local.set([0x50, 0x4b, 3, 4]);
            local.set(new Uint8Array(common.buffer), 4);
            body.push(local, name, blob);

            const entry = new Uint8Array(46);
            entry.set([0x50, 0x4b, 1, 2, 20, 0]);
            entry.set(new Uint8Array(common.buffer), 6);
            new DataView(entry.buffer).setUint32(42, offset, true);
            directory.push(entry, name);

            offset += 30 + name.length + blob.size;
            directorySize += 46 + name.length;
            onProgress(i + 1, files.length);
        }

        const tail = new DataView(new ArrayBuffer(22));
        tail.setUint32(0, 0x06054b50, true);
        tail.setUint16(8, files.length, true);
        tail.setUint16(10, files.length, true);
        tail.setUint32(12, directorySize, true);
        tail.setUint32(16, offset, true);
        return new Blob([...body, ...directory, tail.buffer], { type: 'application/zip' });
    }

    return {
        MAX_FRAMES, LOOKALIKE, pickBest, formatTime, sampleCount, sampleTimes,
        difference, frameName, uniqueNames, crc32, buildZip,
    };
});
