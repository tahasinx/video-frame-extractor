/* UI: file loading, timeline, settings, extraction, contact sheet, lightbox. */
(function () {
    'use strict';

    const Core = window.FrameCore;
    const Decoder = window.FrameDecoder;
    const $ = (id) => document.getElementById(id);

    const TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
    const LARGE_SET = 1000;
    const SAME_FRAME = 2; // mean luma difference, 0-255
    const NUDGE_SECONDS = 1 / 30;
    const LANES = Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency || 2) / 2)));
    const STORE_KEY = 'frame-extractor-settings';

    const video = $('video');
    const strip = $('strip');
    const lightbox = $('lightbox');

    /** @type {{file: File, url: string, duration: number, start: number, end: number} | null} */
    let clip = null;
    let loading = null;      // AbortController for the file being opened
    let run = null;          // AbortController for the extraction in progress
    let frames = [];         // sorted by time
    let lastPicked = null;
    let shown = null;        // frame open in the lightbox
    let shownUrl = null;

    const settings = {
        mode: 'fps', amounts: { fps: 5, interval: 2, count: 24 },
        format: 'jpg', size: 0, quality: 90, dedupe: false,
    };

    /* ---------- Messages ---------- */

    function showNotice(message) {
        $('notice').textContent = message || '';
        $('notice').hidden = !message;
    }

    const announce = (message) => { $('status').textContent = message; };
    const plural = (n, word = 'frame') => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

    /* ---------- Opening a file ---------- */

    async function openFile(file) {
        if (!file) return;
        // Some systems report no type for MKV and similar, so let the decoder judge those.
        if (file.type && !file.type.startsWith('video/')) {
            showNotice(`${file.name} is not a video. Choose a video file.`);
            return;
        }
        loading?.abort();
        const job = loading = new AbortController();
        const url = URL.createObjectURL(file);
        showNotice('');
        $('chooseBtn').disabled = true;
        $('chooseBtn').textContent = 'Opening…';

        // Checked off-screen first, so a bad file leaves the current work alone.
        let probe;
        try {
            probe = await Decoder.open(url, job.signal);
        } catch (error) {
            URL.revokeObjectURL(url);
            if (error.name !== 'AbortError') showNotice(error.message);
            return;
        } finally {
            if (loading === job) {
                $('chooseBtn').disabled = false;
                $('chooseBtn').textContent = 'Choose video';
            }
        }

        run?.abort();
        clearFrames();
        if (clip) URL.revokeObjectURL(clip.url);
        clip = { file, url, duration: probe.duration, start: 0, end: probe.duration };
        video.src = url;

        $('fileName').textContent = $('fileName').title = file.name;
        $('fileMeta').textContent = `${probe.videoWidth} × ${probe.videoHeight}`;
        $('total').textContent = Core.formatTime(clip.duration);
        $('empty').hidden = $('privacyNote').hidden = true;
        $('fileInfo').hidden = $('workspace').hidden = false;
        setRange(0, clip.duration);
        updateClock();
        announce(`Opened ${file.name}`);
        drawThumbs(probe, job.signal);
    }

    $('videoInput').addEventListener('change', (e) => {
        openFile(e.target.files[0]);
        e.target.value = ''; // lets the same file be chosen again
    });
    $('chooseBtn').addEventListener('click', () => $('videoInput').click());
    $('changeBtn').addEventListener('click', () => $('videoInput').click());

    // The whole page is a drop target, so a near miss never navigates away.
    let dragDepth = 0;
    const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
    const setDrag = (depth) => {
        dragDepth = Math.max(0, depth);
        $('dropCover').hidden = dragDepth === 0;
    };
    addEventListener('dragenter', (e) => { if (hasFiles(e)) { e.preventDefault(); setDrag(dragDepth + 1); } });
    addEventListener('dragleave', (e) => { if (hasFiles(e)) setDrag(dragDepth - 1); });
    addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
    addEventListener('drop', (e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        setDrag(0);
        if (lightbox.open) lightbox.close();
        openFile(e.dataTransfer.files[0]);
    });

    /* ---------- Timeline ---------- */

    async function drawThumbs(source, signal) {
        const canvas = $('stripThumbs');
        const dpr = Math.min(devicePixelRatio || 1, 2);
        const width = canvas.width = Math.round(strip.clientWidth * dpr);
        const height = canvas.height = Math.round(80 * dpr);
        const ctx = canvas.getContext('2d');
        const natural = height * source.videoWidth / source.videoHeight;
        const count = Math.min(40, Math.max(1, Math.round(width / natural)));
        const cell = width / count;
        // Cover-crop each cell, so thumbnails keep their proportions.
        const scale = Math.max(cell / source.videoWidth, height / source.videoHeight);
        const sw = cell / scale;
        const sh = height / scale;
        try {
            for (let i = 0; i < count; i++) {
                await Decoder.seek(source, source.duration * (i + 0.5) / count, signal);
                ctx.drawImage(source, (source.videoWidth - sw) / 2, (source.videoHeight - sh) / 2, sw, sh,
                    i * cell, 0, cell, height);
            }
        } catch {
            // The strip is only a guide; the timeline works without it.
        } finally {
            Decoder.dispose(source);
        }
    }

    function drawTicks() {
        const canvas = $('stripTicks');
        const dpr = Math.min(devicePixelRatio || 1, 2);
        canvas.width = Math.round(strip.clientWidth * dpr);
        canvas.height = Math.round(24 * dpr);
        const request = clip && getRequest();
        if (!request || request.error) return;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffc61a';
        const toX = (t) => t / clip.duration * canvas.width;
        const span = toX(clip.end) - toX(clip.start);
        if (request.count * 3 * dpr > span) {
            ctx.fillRect(toX(clip.start), canvas.height * 0.35, Math.max(span, 2), canvas.height * 0.3);
            return;
        }
        for (const t of Core.sampleTimes(request)) {
            ctx.fillRect(Math.min(toX(t), canvas.width - 2 * dpr), canvas.height * 0.2, 2 * dpr, canvas.height * 0.6);
        }
    }

    function setRange(start, end) {
        clip.start = Math.max(0, Math.min(start, clip.duration));
        clip.end = Math.max(clip.start, Math.min(end, clip.duration));
        strip.style.setProperty('--start', `${clip.start / clip.duration * 100}%`);
        strip.style.setProperty('--end', `${clip.end / clip.duration * 100}%`);
        for (const [id, field, value] of [['handleStart', 'startTime', clip.start], ['handleEnd', 'endTime', clip.end]]) {
            $(id).setAttribute('aria-valuemax', clip.duration.toFixed(2));
            $(id).setAttribute('aria-valuenow', value.toFixed(2));
            $(id).setAttribute('aria-valuetext', Core.formatTime(value));
            $(field).value = Core.formatTime(value);
            $(field).removeAttribute('aria-invalid');
        }
        $('rangeError').textContent = '';
        updateSummary();
    }

    const setStart = (t) => setRange(Math.min(t, clip.end), clip.end);
    const setEnd = (t) => setRange(clip.start, Math.max(t, clip.start));

    function preview(time) {
        video.currentTime = Math.max(0, Math.min(time, clip.duration));
        updateClock();
    }

    function timeAt(event) {
        const box = strip.getBoundingClientRect();
        return Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)) * clip.duration;
    }

    function dragOn(element, onMove) {
        element.addEventListener('pointerdown', (e) => {
            if (e.button !== 0 || !clip) return;
            e.stopPropagation();
            element.setPointerCapture(e.pointerId);
            video.pause();
            onMove(timeAt(e));
        });
        element.addEventListener('pointermove', (e) => {
            if (element.hasPointerCapture(e.pointerId)) onMove(timeAt(e));
        });
    }
    dragOn(strip, preview);

    for (const [id, set, get] of [
        ['handleStart', setStart, () => clip.start],
        ['handleEnd', setEnd, () => clip.end],
    ]) {
        const move = (t) => { if (!run) { set(t); preview(get()); } };
        dragOn($(id), move);
        $(id).addEventListener('keydown', (e) => {
            const step = e.shiftKey ? 1 : 0.1;
            const target = {
                ArrowLeft: get() - step, ArrowDown: get() - step,
                ArrowRight: get() + step, ArrowUp: get() + step,
                Home: 0, End: clip.duration,
            }[e.key];
            if (target === undefined) return;
            e.preventDefault();
            e.stopPropagation();
            move(target);
        });
    }

    function commitTime(field, set, isValid, message) {
        const input = $(field);
        const value = Core.parseTime(input.value);
        let error = '';
        if (value === null) error = 'Enter a time like 1:23.5 or 83.5.';
        else if (value > clip.duration + 0.01) error = `The video ends at ${Core.formatTime(clip.duration)}.`;
        else if (!isValid(value)) error = message;
        if (error) {
            input.setAttribute('aria-invalid', 'true');
            $('rangeError').textContent = error;
            updateSummary();
        } else if (Core.formatTime(field === 'startTime' ? clip.start : clip.end) !== Core.formatTime(value)) {
            set(value);
        } else {
            setRange(clip.start, clip.end); // unchanged: keep full precision
        }
    }
    const commitStart = () => commitTime('startTime', setStart, (v) => v <= clip.end, 'Start must be before the end.');
    const commitEnd = () => commitTime('endTime', setEnd, (v) => v >= clip.start, 'End must be after the start.');
    for (const [field, commit] of [['startTime', commitStart], ['endTime', commitEnd]]) {
        $(field).addEventListener('change', commit);
        $(field).addEventListener('keydown', (e) => { if (e.key === 'Enter') commit(); });
    }

    const startHere = () => { if (!run) setRange(video.currentTime, Math.max(clip.end, video.currentTime)); };
    const endHere = () => { if (!run) setRange(Math.min(clip.start, video.currentTime), video.currentTime); };
    $('startHere').addEventListener('click', startHere);
    $('endHere').addEventListener('click', endHere);
    $('resetRange').addEventListener('click', () => setRange(0, clip.duration));

    let resizeTimer;
    let stripWidth = 0;
    new ResizeObserver(() => {
        if (!clip || !strip.clientWidth) return;
        drawTicks();
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(async () => {
            const changed = Math.abs(strip.clientWidth - stripWidth) > stripWidth * 0.2;
            const first = stripWidth === 0;
            if (!first && !changed) return;
            stripWidth = strip.clientWidth;
            if (first) return;
            const { signal } = loading;
            try {
                drawThumbs(await Decoder.open(clip.url, signal), signal);
            } catch { /* keep the stretched thumbnails */ }
        }, 300);
    }).observe(strip);

    /* ---------- Playback ---------- */

    function updateClock() {
        $('now').textContent = Core.formatTime(video.currentTime);
        if (clip) strip.style.setProperty('--now', `${Math.min(1, video.currentTime / clip.duration) * 100}%`);
    }
    function followPlayback() {
        updateClock();
        if (!video.paused && !video.ended) requestAnimationFrame(followPlayback);
    }
    const togglePlay = () => {
        if (video.paused) video.play().catch(() => showNotice('Playback was blocked by the browser. Press Play again.'));
        else video.pause();
    };
    video.addEventListener('click', togglePlay);
    $('playBtn').addEventListener('click', togglePlay);
    video.addEventListener('play', () => { $('playBtn').textContent = 'Pause'; followPlayback(); });
    video.addEventListener('pause', () => { $('playBtn').textContent = 'Play'; updateClock(); });
    video.addEventListener('seeked', updateClock);
    $('muteBtn').addEventListener('click', () => {
        video.muted = !video.muted;
        $('muteBtn').setAttribute('aria-pressed', video.muted);
    });

    /* ---------- Settings ---------- */

    function supportsWebp() {
        const c = document.createElement('canvas');
        c.width = c.height = 1;
        return c.toDataURL('image/webp').startsWith('data:image/webp');
    }

    function loadSettings() {
        try {
            const saved = JSON.parse(localStorage.getItem(STORE_KEY)) || {};
            if (saved.mode in settings.amounts) settings.mode = saved.mode;
            for (const key of Object.keys(settings.amounts)) {
                if (saved.amounts?.[key] > 0) settings.amounts[key] = Number(saved.amounts[key]);
            }
            if (saved.format in TYPES) settings.format = saved.format;
            if ([0, 480, 720, 1080].includes(saved.size)) settings.size = saved.size;
            if (saved.quality >= 40 && saved.quality <= 100) settings.quality = saved.quality;
            settings.dedupe = saved.dedupe === true;
        } catch { /* storage blocked or damaged: use the defaults */ }
        if (!supportsWebp()) {
            $('format').querySelector('[value="webp"]').remove();
            if (settings.format === 'webp') settings.format = 'jpg';
        }
        $('mode').value = settings.mode;
        $('amount').value = settings.amounts[settings.mode];
        $('format').value = settings.format;
        $('size').value = settings.size;
        $('quality').value = settings.quality;
        $('dedupe').checked = settings.dedupe;
    }

    function readSettings(e) {
        if (e?.target.id === 'mode') {
            settings.mode = $('mode').value;
            $('amount').value = settings.amounts[settings.mode];
        }
        settings.amounts[settings.mode] = Number($('amount').value);
        settings.format = $('format').value;
        settings.size = Number($('size').value);
        settings.quality = Number($('quality').value);
        settings.dedupe = $('dedupe').checked;
        try {
            localStorage.setItem(STORE_KEY, JSON.stringify(settings));
        } catch { /* settings just won't be remembered */ }
        updateSummary();
    }
    $('settings').addEventListener('input', readSettings);

    function getRequest() {
        const { mode } = settings;
        const value = settings.amounts[mode];
        const request = { mode, value, start: clip.start, end: clip.end, duration: clip.duration };
        request.count = Core.sampleCount(request);
        if (!(value > 0)) request.error = 'Enter a number above 0.';
        else if (mode === 'fps' && value > 60) request.error = 'Enter 60 frames per second or fewer.';
        else if (request.count < 1) request.error = 'Enter at least 1 frame.';
        else if (request.count > Core.MAX_FRAMES) {
            request.error = `That is ${plural(request.count)}. The limit is ${Core.MAX_FRAMES.toLocaleString()}, so take fewer or shorten the range.`;
        } else if ($('startTime').hasAttribute('aria-invalid') || $('endTime').hasAttribute('aria-invalid')) {
            request.error = 'Fix the start and end times first.';
        }
        return request;
    }

    function updateSummary() {
        $('qualityOut').textContent = `${settings.quality}%`;
        $('qualityField').hidden = settings.format === 'png';
        if (!clip) return;
        const request = getRequest();
        const summary = $('summary');
        summary.classList.toggle('is-error', Boolean(request.error));
        if (request.error) {
            summary.textContent = request.error;
        } else {
            const total = document.createElement('strong');
            total.textContent = plural(request.count);
            const large = request.count > LARGE_SET ? ' This many can take a while and use a lot of memory.' : '';
            summary.replaceChildren(total, ` from ${Core.formatTime(clip.end - clip.start)} of video.${large}`);
        }
        $('extractBtn').disabled = Boolean(request.error);
        drawTicks();
    }

    const outputOptions = () => ({
        type: TYPES[settings.format], quality: settings.quality / 100, maxHeight: settings.size,
    });

    /* ---------- Extraction ---------- */

    function setRunning(on) {
        $('settingsFields').disabled = on;
        $('extractBtn').hidden = on;
        $('summary').hidden = on;
        $('progress').hidden = !on;
        for (const id of ['startTime', 'endTime', 'startHere', 'endHere', 'resetRange', 'clearBtn']) $(id).disabled = on;
    }

    async function extract() {
        const request = getRequest();
        if (request.error || run) return;
        const job = run = new AbortController();
        const times = Core.sampleTimes(request);
        const ext = settings.format;
        const { dedupe } = settings;
        const name = clip.file.name;

        video.pause();
        showNotice('');
        clearFrames((f) => f.manual); // frames saved by hand survive a new run
        setRunning(true);
        $('stopBtn').focus();
        $('progressBar').value = 0;
        $('progressText').textContent = `0 of ${times.length}`;

        const began = performance.now();
        let last = null;
        let kept = 0;
        let skipped = 0;
        let failed = 0;
        let message = '';
        try {
            await Decoder.extract({
                url: clip.url, times, output: outputOptions(), signal: job.signal, lanes: LANES,
                onFrame(index, frame) {
                    if (!frame) failed++;
                    else if (dedupe && last && Core.difference(last, frame.signature) < SAME_FRAME) skipped++;
                    else {
                        last = frame.signature;
                        kept++;
                        addFrame({ ...frame, time: times[index], ext, name, manual: false });
                    }
                    const done = index + 1;
                    const left = (performance.now() - began) / done * (times.length - done) / 1000;
                    $('progressBar').value = done / times.length;
                    $('progressText').textContent = `${done} of ${times.length}`
                        + (done > 5 && left > 2 ? `, about ${Core.formatTime(left, 0)} left` : '');
                },
            });
            message = `Extracted ${plural(kept)}.`;
            if (skipped) message += ` Skipped ${skipped} near-identical.`;
            if (failed) showNotice(`${plural(failed)} could not be read and ${failed === 1 ? 'was' : 'were'} left out.`);
        } catch (error) {
            if (error.name === 'AbortError') message = `Stopped. Kept ${plural(kept)}.`;
            else showNotice(error.message);
        }
        if (run !== job) return;
        run = null;
        setRunning(false);
        updateResults();
        announce(message);
        if (skipped) $('summary').textContent = message;
        if (document.activeElement === document.body) $('extractBtn').focus({ preventScroll: true });
    }

    $('settings').addEventListener('submit', (e) => { e.preventDefault(); extract(); });
    $('stopBtn').addEventListener('click', () => run?.abort());

    async function grabFrame() {
        if (!clip) return;
        const owner = clip;
        try {
            await Decoder.settle(video);
            const time = video.currentTime;
            const frame = await Decoder.createCapturer(outputOptions())(video);
            if (clip !== owner) return;
            addFrame({ ...frame, time, ext: settings.format, name: clip.file.name, manual: true });
            announce(`Saved the frame at ${Core.formatTime(time)}`);
            $('grabBtn').textContent = 'Saved below';
            setTimeout(() => { $('grabBtn').textContent = 'Save this frame'; }, 1200);
        } catch (error) {
            showNotice(error.message);
        }
    }
    $('grabBtn').addEventListener('click', grabFrame);

    /* ---------- Contact sheet ---------- */

    const pencilMark = (() => {
        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('viewBox', '0 0 100 60');
        svg.setAttribute('preserveAspectRatio', 'none');
        svg.setAttribute('class', 'pencil');
        svg.setAttribute('aria-hidden', 'true');
        const path = document.createElementNS(ns, 'path');
        path.setAttribute('d', 'M9 11C28 3 71 3 90 8c6 8 5 35 1 44C70 58 27 57 8 53 3 40 4 18 13 7');
        svg.append(path);
        return svg;
    })();

    function addFrame(frame) {
        frame.selected = false;
        frame.thumbUrl = URL.createObjectURL(frame.thumb);
        const label = Core.formatTime(frame.time);

        const img = document.createElement('img');
        img.src = frame.thumbUrl;
        img.alt = '';
        img.loading = 'lazy';
        img.decoding = 'async';
        img.style.setProperty('--ratio', `${frame.width} / ${frame.height}`);
        const caption = document.createElement('span');
        caption.textContent = label;
        const open = document.createElement('button');
        open.type = 'button';
        open.className = 'frame-open';
        open.setAttribute('aria-label', `View frame at ${label}`);
        open.append(img, caption);
        open.addEventListener('click', () => showFrame(frame));

        const box = document.createElement('input');
        box.type = 'checkbox';
        box.setAttribute('aria-label', `Select frame at ${label}`);
        box.addEventListener('click', (e) => pick(frame, box.checked, e.shiftKey));
        const pickArea = document.createElement('label');
        pickArea.className = 'frame-pick';
        pickArea.append(box);

        frame.box = box;
        frame.node = document.createElement('li');
        frame.node.className = 'frame';
        frame.node.append(open, pencilMark.cloneNode(true), pickArea);

        let at = frames.length;
        while (at > 0 && frames[at - 1].time > frame.time) at--;
        $('frames').insertBefore(frame.node, frames[at]?.node || null);
        frames.splice(at, 0, frame);
        updateResults();
    }

    function clearFrames(keep = () => false) {
        for (const frame of frames) {
            if (keep(frame)) continue;
            URL.revokeObjectURL(frame.thumbUrl);
            frame.node.remove();
        }
        frames = frames.filter(keep);
        lastPicked = null;
        updateResults();
    }

    function setSelected(frame, on) {
        frame.selected = frame.box.checked = on;
        frame.node.classList.toggle('is-selected', on);
    }

    function pick(frame, on, extend) {
        const from = frames.indexOf(lastPicked);
        const to = frames.indexOf(frame);
        if (extend && from >= 0) {
            for (let i = Math.min(from, to); i <= Math.max(from, to); i++) setSelected(frames[i], on);
        } else setSelected(frame, on);
        lastPicked = frame;
        updateResults();
    }

    function updateResults() {
        const chosen = frames.filter((f) => f.selected).length;
        $('results').hidden = frames.length === 0;
        $('resultsTitle').textContent = plural(frames.length) + (chosen ? `, ${chosen} selected` : '');
        $('selectAllBtn').textContent = chosen ? 'Clear selection' : 'Select all';
        if (!zipping) $('downloadBtn').textContent = chosen ? `Download ${chosen} selected` : 'Download all';
        $('downloadBtn').disabled = zipping || Boolean(run);
    }

    $('selectAllBtn').addEventListener('click', () => {
        const on = !frames.some((f) => f.selected);
        frames.forEach((f) => setSelected(f, on));
        updateResults();
    });
    $('clearBtn').addEventListener('click', () => clearFrames());

    /* ---------- Downloads ---------- */

    let zipping = false;

    function saveBlob(blob, name) {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    }
    const nameOf = (frame) => Core.frameName(frame.name, frame.time, frame.ext);

    $('downloadBtn').addEventListener('click', async () => {
        const chosen = frames.filter((f) => f.selected);
        const list = chosen.length ? chosen : [...frames];
        if (list.length === 1) return saveBlob(list[0].blob, nameOf(list[0]));
        const names = Core.uniqueNames(list.map(nameOf));
        zipping = true;
        updateResults();
        try {
            const zip = await Core.buildZip(
                list.map((f, i) => ({ name: names[i], blob: f.blob })),
                (done, total) => { $('downloadBtn').textContent = `Zipping ${done} of ${total}`; },
            );
            saveBlob(zip, `${clip.file.name.replace(/\.[^.]+$/, '')}_frames.zip`);
            announce(`Downloaded ${plural(list.length)}`);
        } catch (error) {
            showNotice(error.message);
        } finally {
            zipping = false;
            updateResults();
        }
    });

    /* ---------- Lightbox ---------- */

    function showFrame(frame) {
        shown = frame;
        if (shownUrl) URL.revokeObjectURL(shownUrl);
        shownUrl = URL.createObjectURL(frame.blob);
        const at = frames.indexOf(frame);
        $('lbImage').src = shownUrl;
        $('lbImage').alt = `Frame at ${Core.formatTime(frame.time)}`;
        $('lbTitle').textContent = `${Core.formatTime(frame.time)}, ${frame.width} × ${frame.height}, ${Math.max(1, Math.round(frame.blob.size / 1024)).toLocaleString()} KB`;
        $('lbSelect').setAttribute('aria-pressed', frame.selected);
        $('lbSelect').textContent = frame.selected ? 'Selected' : 'Select';
        $('lbPrev').disabled = at <= 0;
        $('lbNext').disabled = at >= frames.length - 1;
        setZoom(false);
        if (!lightbox.open) {
            video.pause();
            lightbox.showModal();
            $('lbStage').focus();
        }
    }

    function setZoom(on) {
        $('lbStage').classList.toggle('is-actual', on);
        $('lbZoom').setAttribute('aria-pressed', on);
    }
    const toggleZoom = () => setZoom(!$('lbStage').classList.contains('is-actual'));
    const step = (by) => {
        const next = frames[frames.indexOf(shown) + by];
        if (next) showFrame(next);
    };
    const toggleShown = () => { pick(shown, !shown.selected, false); showFrame(shown); };

    $('lbPrev').addEventListener('click', () => step(-1));
    $('lbNext').addEventListener('click', () => step(1));
    $('lbZoom').addEventListener('click', toggleZoom);
    $('lbImage').addEventListener('click', toggleZoom);
    $('lbSelect').addEventListener('click', toggleShown);
    $('lbDownload').addEventListener('click', () => saveBlob(shown.blob, nameOf(shown)));
    $('lbClose').addEventListener('click', () => lightbox.close());
    lightbox.addEventListener('close', () => {
        URL.revokeObjectURL(shownUrl);
        shownUrl = null;
        $('lbImage').removeAttribute('src');
        shown?.node.querySelector('.frame-open')?.focus();
        shown = null;
    });
    lightbox.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowLeft') step(-1);
        else if (e.key === 'ArrowRight') step(1);
        else return;
        e.preventDefault();
    });

    if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') $('lbCopy').hidden = true;

    async function toPng(blob) {
        if (blob.type === 'image/png') return blob;
        const bitmap = await createImageBitmap(blob);
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        canvas.getContext('2d').drawImage(bitmap, 0, 0);
        bitmap.close();
        return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    }
    $('lbCopy').addEventListener('click', async () => {
        let label = 'Copied';
        try {
            // Passing the promise keeps Safari's user-gesture check satisfied.
            await navigator.clipboard.write([new ClipboardItem({ 'image/png': toPng(shown.blob) })]);
        } catch {
            label = 'Copy failed';
        }
        $('lbCopy').textContent = label;
        setTimeout(() => { $('lbCopy').textContent = 'Copy'; }, 1500);
    });

    /* ---------- Keyboard ---------- */

    addEventListener('keydown', (e) => {
        if (!clip || lightbox.open || e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.target.closest('input, select, button, [role="slider"]')) return;
        const by = e.shiftKey ? 1 : NUDGE_SECONDS;
        const action = {
            ' ': togglePlay,
            ArrowLeft: () => { video.pause(); preview(video.currentTime - by); },
            ArrowRight: () => { video.pause(); preview(video.currentTime + by); },
            i: startHere,
            o: endHere,
            s: grabFrame,
        }[e.key.length === 1 ? e.key.toLowerCase() : e.key];
        if (!action) return;
        e.preventDefault();
        action();
    });

    loadSettings();
    updateSummary();
})();
