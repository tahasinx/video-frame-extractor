/* The interface: a camera whose subject is a video. */
(function () {
    'use strict';

    const Core = window.FrameCore;
    const Decoder = window.FrameDecoder;
    const $ = (id) => document.getElementById(id);

    const TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
    const FRAME = 1 / 30;           // size of one step
    const PIXELS_PER_FRAME = 9;     // when dragging across the picture
    const STORE_KEY = 'frame-camera';
    const HOLE = 0.5;               // resting size of the shutter's aperture
    const BLADES = ['#ff5c8a', '#ff86a8', '#ff6f98', '#ffa3bd', '#ff7ba1', '#ff94b2'];
    const touch = matchMedia('(pointer: coarse)');
    const docked = matchMedia('(min-width: 900px) and (min-height: 561px)');
    const calm = matchMedia('(prefers-reduced-motion: reduce)');

    const app = $('app');
    const video = $('video');
    const strip = $('strip');
    const stage = $('stage');

    const state = {
        mode: 'photo', burst: 10, best: 12, every: 1,
        format: 'jpg', size: 0, quality: 92, dedupe: true,
    };
    const CHOICES = {
        burst: [[5, '5 photos'], [10, '10 photos'], [20, '20 photos'], [30, '30 photos']],
        best: [[6, '6 photos'], [12, '12 photos'], [24, '24 photos'], [48, '48 photos']],
        every: [[0.1, '0.1 sec'], [0.2, '0.2 sec'], [0.5, '0.5 sec'], [1, '1 sec'], [2, '2 sec'], [5, '5 sec'], [10, '10 sec'], [30, '30 sec']],
    };
    const optionKey = () => ({ burst: 'burst', best: 'best', interval: 'every' }[state.mode]);

    /** @type {{file: File, url: string, duration: number, start: number, end: number, order: number} | null} */
    let clip = null;
    let clipCount = 0;
    let opening = null;     // AbortController for the file being opened
    let run = null;         // AbortController for a multi-photo run
    let photos = [];        // ordered by video, then time

    const plural = (n) => `${n.toLocaleString()} photo${n === 1 ? '' : 's'}`;
    const buzz = (pattern) => navigator.vibrate?.(pattern);
    const setIcon = (button, name) => button.querySelector('use').setAttribute('href', `#i-${name}`);

    const homeAperture = createAperture($('homeAperture'), ['#ffa3bd', '#ff86a8', '#ffc2d3', '#ff94b2', '#ffb3c8', '#ff7ba1'], 0.42);
    const shutterAperture = createAperture($('shutterAperture'), BLADES, HOLE);
    const iris = createAperture($('iris'), BLADES, 0);

    /* ---------- Toast ---------- */

    let toastTimer;
    let toastDone = null;
    function toast(message, action, onAction, onExpire) {
        closeToast();
        const [text, button] = $('toast').children;
        text.textContent = message;
        button.hidden = !action;
        button.textContent = action || '';
        button.onclick = () => { toastDone = null; closeToast(); onAction(); };
        toastDone = onExpire || null;
        // A modal dialog hides everything outside it, so the toast moves inside.
        (document.querySelector('dialog[open]') || document.body).append($('toast'));
        $('toast').classList.add('is-on');
        toastTimer = setTimeout(closeToast, action ? 6000 : 3000);
    }
    function closeToast() {
        clearTimeout(toastTimer);
        $('toast').classList.remove('is-on');
        const done = toastDone;
        toastDone = null;
        done?.();
    }

    /* ---------- Layers: the phone's Back button closes what is on top ---------- */

    const layers = [];
    let leaving = false;
    function pushLayer(close) {
        layers.push(close);
        history.pushState({ layer: layers.length }, '');
    }
    function goBack() {
        if (leaving || !layers.length) return;
        leaving = true;
        history.back();
    }
    addEventListener('popstate', () => {
        leaving = false;
        layers.pop()?.();
    });
    for (const id of ['viewer', 'sheet']) {
        $(id).addEventListener('cancel', (e) => { e.preventDefault(); goBack(); });
        $(id).addEventListener('click', (e) => { if (e.target === $(id)) goBack(); });
    }
    function closeDialog(dialog) {
        if (dialog.contains($('toast'))) document.body.append($('toast'));
        dialog.close();
    }

    /* ---------- Opening a video ---------- */

    async function openFile(file) {
        if (!file) return;
        // Some systems report no type for MKV and similar, so let the decoder judge those.
        if (file.type && !file.type.startsWith('video/')) {
            toast(`${file.name} isn’t a video.`);
            return;
        }
        opening?.abort();
        const job = opening = new AbortController();
        const url = URL.createObjectURL(file);
        const fromHome = !$('home').hidden;
        $('chooseBtn').textContent = 'Opening…';
        const shut = fromHome ? homeAperture.to(0, 420) : null;

        let probe;
        try {
            [probe] = await Promise.all([Decoder.open(url, job.signal), shut]);
        } catch (error) {
            URL.revokeObjectURL(url);
            if (opening !== job) return;
            $('chooseBtn').textContent = 'Choose a video';
            if (fromHome) homeAperture.to(0.42, 420);
            toast(error.message);
            return;
        }
        $('chooseBtn').textContent = 'Choose a video';

        run?.abort();
        if (clip) URL.revokeObjectURL(clip.url);
        clip = { file, url, duration: probe.duration, start: 0, end: probe.duration, order: ++clipCount };
        $('fileName').textContent = file.name;
        $('changeBtn').title = 'Open another video';

        $('iris').hidden = false;
        await iris.to(0);
        $('home').hidden = true;
        app.hidden = false;
        document.querySelector('meta[name="theme-color"]').content = '#1b1418';
        video.src = url;
        video.addEventListener('loadedmetadata', () => scrub(0), { once: true });
        paintAmbient(probe);
        setRange(0, clip.duration);
        updateOptions();
        drawThumbs(probe, job.signal);
        await iris.to(1.8, 700);
        $('iris').hidden = true;
    }

    const choose = () => $('videoInput').click();
    $('videoInput').addEventListener('change', (e) => {
        openFile(e.target.files[0]);
        e.target.value = ''; // lets the same file be chosen again
    });
    $('home').addEventListener('click', (e) => { if (e.target !== $('installBtn')) choose(); });
    $('changeBtn').addEventListener('click', choose);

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
        openFile(e.dataTransfer.files[0]);
    });

    /* ---------- Moving through the video ---------- */

    const ambient = $('ambient').getContext('2d', { alpha: false });
    function paintAmbient(source = video) {
        if (source.readyState >= 2) ambient.drawImage(source, 0, 0, 16, 16);
    }

    let wanted = null;  // latest time asked for while a seek is still running
    let position = 0;
    let shooting = 0;   // photos waiting to be read; scrubbing holds until they are

    /** Seeks at the pace the device can manage, always ending on the last request. */
    function scrub(time) {
        position = Math.max(0, Math.min(time, clip.duration));
        showPosition();
        if (shooting || video.seeking || video.readyState < 1) wanted = position;
        else video.currentTime = aim(position);
    }
    // Just inside the frame, and never at the very end, where there is no picture.
    const aim = (t) => Math.max(0, Math.min(t + 0.001, clip.duration - 0.001));

    video.addEventListener('seeked', () => {
        paintAmbient();
        catchUp();
    });
    function catchUp() {
        if (shooting || wanted === null) return;
        const next = wanted;
        wanted = null;
        video.currentTime = aim(next);
    }

    function showPosition() {
        const text = Core.formatTime(position);
        $('now').textContent = text;
        strip.style.setProperty('--now', `${position / clip.duration * 100}%`);
        $('playhead').setAttribute('aria-valuemax', clip.duration.toFixed(2));
        $('playhead').setAttribute('aria-valuenow', position.toFixed(2));
        $('playhead').setAttribute('aria-valuetext', text);
    }

    const step = (by) => { video.pause(); scrub(position + by); };
    const togglePlay = () => {
        if (!video.paused) return video.pause();
        if (position >= clip.duration - 0.05) scrub(0);
        video.play().catch(() => toast('The browser blocked playback. Tap play again.'));
    };

    let painted = 0;
    function follow(now) {
        if (video.paused) return;
        if (!video.seeking) position = Math.min(video.currentTime, clip.duration);
        showPosition();
        if (now - painted > 200) { painted = now; paintAmbient(); }
        requestAnimationFrame(follow);
    }
    video.addEventListener('play', () => {
        setIcon($('playBtn'), 'pause');
        $('playBtn').setAttribute('aria-label', 'Pause');
        requestAnimationFrame(follow);
    });
    video.addEventListener('pause', () => {
        setIcon($('playBtn'), 'play');
        $('playBtn').setAttribute('aria-label', 'Play');
        if (!video.seeking && clip) { position = Math.min(video.currentTime, clip.duration); showPosition(); }
    });
    $('playBtn').addEventListener('click', togglePlay);
    $('stepBack').addEventListener('click', () => step(-FRAME));
    $('stepNext').addEventListener('click', () => step(FRAME));
    $('muteBtn').addEventListener('click', () => {
        video.muted = !video.muted;
        setIcon($('muteBtn'), video.muted ? 'mute' : 'sound');
        $('muteBtn').setAttribute('aria-pressed', !video.muted);
    });

    /** Pointer dragging with capture. onMove gets the event and the distance moved. */
    function draggable(element, { start, move, end }) {
        let from = null;
        element.addEventListener('pointerdown', (e) => {
            if (e.button !== 0 || from || !e.isPrimary) return;
            if (start(e) === false) return;
            e.stopPropagation();
            from = { x: e.clientX, y: e.clientY, at: e.timeStamp, moved: false };
            element.setPointerCapture(e.pointerId);
        });
        element.addEventListener('pointermove', (e) => {
            if (!from) return;
            const dx = e.clientX - from.x;
            const dy = e.clientY - from.y;
            if (!from.moved && Math.hypot(dx, dy) < 6) return;
            from.moved = true;
            move(e, dx, dy);
        });
        const finish = (e) => {
            if (!from) return;
            const { x, y, at, moved } = from;
            from = null;
            end?.(e, { dx: e.clientX - x, dy: e.clientY - y, moved, ms: e.timeStamp - at });
        };
        element.addEventListener('pointerup', finish);
        element.addEventListener('pointercancel', finish);
    }

    // Drag across the picture for single frames; tap it to play.
    let grabbedAt = 0;
    draggable(stage, {
        start() { grabbedAt = position; },
        move(e, dx) {
            if (run) return;
            video.pause();
            const next = grabbedAt + Math.round(dx / PIXELS_PER_FRAME) * FRAME;
            if (Math.abs(next - position) > 1e-6) scrub(next);
        },
        end(e, { moved }) { if (!moved && !run && e.type === 'pointerup') togglePlay(); },
    });

    function timeAt(e) {
        const box = strip.getBoundingClientRect();
        return Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)) * clip.duration;
    }
    draggable(strip, {
        start(e) { video.pause(); scrub(timeAt(e)); },
        move(e) { scrub(timeAt(e)); },
    });

    function setRange(start, end) {
        clip.start = Math.max(0, Math.min(start, clip.duration));
        clip.end = Math.max(clip.start, Math.min(end, clip.duration));
        for (const [name, id, value] of [['--start', 'handleStart', clip.start], ['--end', 'handleEnd', clip.end]]) {
            strip.style.setProperty(name, `${value / clip.duration * 100}%`);
            $(id).setAttribute('aria-valuemax', clip.duration.toFixed(2));
            $(id).setAttribute('aria-valuenow', value.toFixed(2));
            $(id).setAttribute('aria-valuetext', Core.formatTime(value));
        }
        updateHint();
    }

    const setStart = (t) => { setRange(Math.min(t, clip.end), clip.end); scrub(clip.start); };
    const setEnd = (t) => { setRange(clip.start, Math.max(t, clip.start)); scrub(clip.end); };
    for (const [id, set, get] of [
        ['handleStart', setStart, () => clip.start],
        ['handleEnd', setEnd, () => clip.end],
        ['playhead', (t) => scrub(t), () => position],
    ]) {
        if (id !== 'playhead') draggable($(id), { start() { video.pause(); }, move(e) { set(timeAt(e)); } });
        $(id).addEventListener('keydown', (e) => {
            const by = e.shiftKey ? 1 : id === 'playhead' ? FRAME : 0.1;
            const target = {
                ArrowLeft: get() - by, ArrowDown: get() - by, ArrowRight: get() + by, ArrowUp: get() + by,
                Home: 0, End: clip.duration,
            }[e.key];
            if (target === undefined) return;
            e.preventDefault();
            e.stopPropagation();
            video.pause();
            set(target);
        });
    }

    async function drawThumbs(source, signal) {
        const canvas = $('stripThumbs');
        const dpr = Math.min(devicePixelRatio || 1, 2);
        const width = canvas.width = Math.max(1, Math.round(strip.clientWidth * dpr));
        const height = canvas.height = Math.max(1, Math.round(strip.clientHeight * dpr));
        const ctx = canvas.getContext('2d');
        const count = Math.min(30, Math.max(1, Math.round(width / (height * source.videoWidth / source.videoHeight))));
        const cell = width / count;
        const scale = Math.max(cell / source.videoWidth, height / source.videoHeight);
        const sw = cell / scale;
        const sh = height / scale;
        try {
            for (let i = 0; i < count; i++) {
                await Decoder.seek(source, source.duration * (i + 0.5) / count, signal);
                ctx.drawImage(source, (source.videoWidth - sw) / 2, (source.videoHeight - sh) / 2, sw, sh, i * cell, 0, cell, height);
            }
        } catch {
            // The strip is only a guide; everything works without it.
        } finally {
            Decoder.dispose(source);
        }
    }
    let resizeTimer;
    let stripWidth = 0;
    new ResizeObserver(() => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(async () => {
            if (!clip || !strip.clientWidth) return;
            const before = stripWidth;
            stripWidth = strip.clientWidth;
            if (!before || Math.abs(before - stripWidth) < before * 0.2) return;
            const { signal } = opening;
            try { drawThumbs(await Decoder.open(clip.url, signal), signal); } catch { /* keep the stretched strip */ }
        }, 300);
    }).observe(strip);

    /* ---------- Modes and settings ---------- */

    function plan() {
        const { duration, start, end } = clip;
        if (state.mode === 'burst') {
            const from = Math.min(position, Math.max(0, duration - 1));
            return { mode: 'count', value: state.burst, start: from, end: Math.min(from + 1, duration), duration };
        }
        if (state.mode === 'interval') return { mode: 'interval', value: state.every, start, end, duration };
        // Candidates to judge: at least 4 a photo, at most 10 a second.
        const looks = Math.min(240, Math.max(state.best * 4, 40), Math.ceil((end - start) * 10) + 1);
        return { mode: 'count', value: looks, start, end, duration };
    }

    function updateHint() {
        if (!clip || run) return;
        const { mode } = state;
        const whole = clip.start === 0 && clip.end === clip.duration;
        const where = whole ? 'the whole video' : `${Core.formatTime(clip.start, 1)} to ${Core.formatTime(clip.end, 1)}`;
        let text;
        let error = false;
        if (mode === 'photo') text = photos.length ? 'Drag the picture to move frame by frame' : 'Slide to a moment, then tap the shutter';
        else if (mode === 'burst') text = 'Quick shots across one second from here';
        else if (mode === 'best') text = `Sharp, varied shots from ${where}`;
        else {
            const count = Core.sampleCount(plan());
            error = !count || count > Core.MAX_FRAMES;
            text = !count ? 'Set the interval to more than 0 seconds'
                : error ? `${plural(count)} is over the ${Core.MAX_FRAMES.toLocaleString()} limit`
                    : `${plural(count)} from ${where}`;
        }
        $('hint').textContent = text;
        $('hint').classList.toggle('is-error', error);
        $('shutter').disabled = error;
        $('shutter').setAttribute('aria-label', {
            photo: 'Take photo', burst: 'Take burst', best: 'Find best shots', interval: 'Take photos at intervals',
        }[mode]);
    }

    function updateOptions() {
        app.classList.toggle('has-range', state.mode === 'best' || state.mode === 'interval');
        const key = optionKey();
        const list = key ? [...CHOICES[key]] : [];
        if (key === 'every' && !list.some(([v]) => v === state.every)) list.push([state.every, `${state.every} sec`]);
        $('options').classList.toggle('is-empty', !key);
        $('options').replaceChildren(...list.map(([value, text]) => {
            const label = document.createElement('label');
            const input = document.createElement('input');
            input.type = 'radio';
            input.name = 'option';
            input.value = value;
            input.checked = value === state[key];
            const span = document.createElement('span');
            span.textContent = text;
            label.append(input, span);
            return label;
        }));
        const box = $('options');
        const on = box.querySelector(':checked')?.parentElement;
        if (on) box.scrollLeft = on.offsetLeft - (box.clientWidth - on.offsetWidth) / 2;
        updateHint();
    }
    $('options').addEventListener('change', (e) => {
        state[optionKey()] = Number(e.target.value);
        remember();
        updateHint();
        buzz(5);
    });
    $('modes').addEventListener('change', (e) => {
        state.mode = e.target.value;
        remember();
        updateOptions();
        buzz(5);
    });

    function remember() {
        try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch { /* just not remembered */ }
    }
    function restore() {
        try {
            const saved = JSON.parse(localStorage.getItem(STORE_KEY)) || {};
            const allowed = {
                mode: (v) => ['photo', 'burst', 'best', 'interval'].includes(v),
                burst: (v) => CHOICES.burst.some(([n]) => n === v),
                best: (v) => CHOICES.best.some(([n]) => n === v),
                every: (v) => v > 0, format: (v) => v in TYPES,
                size: (v) => [0, 480, 720, 1080].includes(v),
                quality: (v) => v >= 40 && v <= 100, dedupe: (v) => typeof v === 'boolean',
            };
            for (const key of Object.keys(allowed)) if (key in saved && allowed[key](saved[key])) state[key] = saved[key];
        } catch { /* storage blocked or damaged: use the defaults */ }
        const probe = document.createElement('canvas');
        probe.width = probe.height = 1;
        if (!probe.toDataURL('image/webp').startsWith('data:image/webp')) {
            $('webpOption').remove();
            if (state.format === 'webp') state.format = 'jpg';
        }
        document.querySelector(`[name="mode"][value="${state.mode}"]`).checked = true;
        document.querySelector(`[name="format"][value="${state.format}"]`).checked = true;
        document.querySelector(`[name="size"][value="${state.size}"]`).checked = true;
        $('quality').value = state.quality;
        $('every').value = state.every;
        $('dedupe').checked = state.dedupe;
    }
    function showSettings() {
        $('settingsLabel').textContent = `${state.format === 'webp' ? 'WebP' : state.format.toUpperCase()} ${state.size ? `${state.size}p` : 'full size'}`;
        $('qualityOut').textContent = state.quality;
        $('qualityRow').hidden = state.format === 'png';
    }
    $('settings').addEventListener('input', () => {
        const data = new FormData($('settings'));
        state.format = data.get('format');
        state.size = Number(data.get('size'));
        state.quality = Number($('quality').value);
        state.every = Math.max(0, Number($('every').value));
        state.dedupe = $('dedupe').checked;
        remember();
        showSettings();
    });
    $('settingsBtn').addEventListener('click', () => {
        video.pause();
        $('every').value = state.every;
        $('sheet').showModal();
        pushLayer(() => { closeDialog($('sheet')); updateOptions(); });
    });
    $('settings').addEventListener('submit', (e) => { e.preventDefault(); goBack(); });
    draggable($('grab'), {
        start() {},
        move(e, dx, dy) { $('sheet').style.transform = `translateY(${Math.max(0, dy)}px)`; },
        end(e, { dy }) { $('sheet').style.transform = ''; if (dy > 80) goBack(); },
    });

    /* ---------- The shutter ---------- */

    const output = () => ({ type: TYPES[state.format], quality: state.quality / 100, maxHeight: state.size });

    // Shots are read one at a time, each at the moment showing when it was pressed,
    // so tapping "next frame, shutter" quickly never loses or repeats a photo.
    let queue = Promise.resolve();
    function takePhoto() {
        const owner = clip;
        const moment = video.paused ? position : null;
        shooting++;
        buzz(12);
        shutterAperture.to(0, 90).then(() => shutterAperture.to(HOLE, 220));
        if (!calm.matches) $('flash').animate([{ opacity: 0.75 }, { opacity: 0 }], { duration: 260, easing: 'ease-out' });
        queue = queue.then(async () => {
            try {
                if (clip !== owner) return;
                if (moment === null) await Decoder.settle(video);
                else if (video.seeking || Math.abs(video.currentTime - aim(moment)) > 0.0005) await Decoder.seek(video, moment);
                const time = moment ?? video.currentTime;
                const shot = await Decoder.createCapturer(output())(video);
                if (clip !== owner) return;
                const photo = addPhoto(shot, time);
                if (photo) fly(photo);
                else toast('You already have that frame.');
            } catch (error) {
                toast(error.message);
            } finally {
                shooting--;
                catchUp();
            }
        });
    }

    /** The shot shrinks from the picture into the roll. */
    function fly(photo) {
        if (calm.matches) return;
        const box = stage.getBoundingClientRect();
        const scale = Math.min(box.width / photo.width, box.height / photo.height);
        const w = photo.width * scale;
        const h = photo.height * scale;
        if (docked.matches) photo.node.scrollIntoView({ block: 'nearest' });
        const to = (docked.matches ? photo.node : $('rollBtn')).getBoundingClientRect();
        const img = new Image();
        img.src = photo.thumbUrl;
        img.className = 'flyer';
        document.body.append(img);
        img.animate([
            { left: `${box.left + (box.width - w) / 2}px`, top: `${box.top + (box.height - h) / 2}px`, width: `${w}px`, height: `${h}px` },
            { left: `${to.left}px`, top: `${to.top}px`, width: `${to.width}px`, height: `${to.height}px` },
        ], { duration: 420, easing: 'cubic-bezier(.5, 0, .2, 1)' }).onfinish = () => img.remove();
    }

    const ring = document.querySelector('.ring circle');
    function setProgress(done, text) {
        ring.style.strokeDashoffset = 1 - done;
        $('hint').textContent = text;
    }

    async function takeMany() {
        const job = run = new AbortController();
        const { signal } = job;
        const { url } = clip;
        const { mode, dedupe } = state;
        const cores = Math.floor((navigator.hardwareConcurrency || 2) / 2);
        const lanes = Math.max(1, Math.min(touch.matches ? 2 : 4, cores));
        let times = Core.sampleTimes(plan());
        let added = 0;
        let skipped = 0;
        let failed = 0;
        let base = 0;
        let problem = '';

        video.pause();
        closeToast();
        app.classList.add('is-running');
        $('shutter').setAttribute('aria-label', 'Stop');
        $('hint').setAttribute('aria-live', 'off');
        setProgress(0, 'Starting');
        shutterAperture.to(0.2, 250);
        buzz(12);
        // Keeps the phone from locking, which would freeze the run.
        const lock = await navigator.wakeLock?.request('screen').catch(() => null);
        try {
            if (mode === 'best') {
                const looks = [];
                await Decoder.visit({
                    url, times, signal, lanes, createReader: Decoder.createMeter,
                    onFrame(i, look) {
                        if (look) looks.push({ ...look, time: times[i] });
                        setProgress((i + 1) / times.length * 0.7, `Looking at ${i + 1} of ${times.length} moments`);
                    },
                });
                times = Core.pickBest(looks, state.best).map((look) => look.time);
                if (!times.length) throw new Error('No readable frames in that range. Try another part of the video.');
                base = 0.7;
            }
            let last = null;
            await Decoder.visit({
                url, times, signal, lanes, createReader: () => Decoder.createCapturer(output()),
                onFrame(i, shot) {
                    if (!shot) failed++;
                    else if (mode === 'interval' && dedupe && last && Core.difference(last, shot.signature) < Core.LOOKALIKE) skipped++;
                    else {
                        last = shot.signature;
                        if (addPhoto(shot, times[i])) added++;
                    }
                    setProgress(base + (1 - base) * (i + 1) / times.length, `${i + 1} of ${times.length}`);
                },
            });
        } catch (error) {
            if (error.name !== 'AbortError') problem = error.message;
        }
        lock?.release();
        run = null;
        app.classList.remove('is-running');
        $('hint').setAttribute('aria-live', 'polite');
        ring.style.strokeDashoffset = 0;
        shutterAperture.to(HOLE, 300);
        updateHint();

        if (problem) return toast(problem);
        buzz([12, 60, 12]);
        let message = signal.aborted ? `Stopped. Kept ${plural(added)}.` : added ? `Added ${plural(added)}.` : 'You already have those photos.';
        if (skipped) message += ` Skipped ${skipped} look-alike${skipped === 1 ? '' : 's'}.`;
        if (failed) message += ` ${failed} couldn’t be read.`;
        if (added && !docked.matches) toast(message, 'View', openRoll);
        else toast(message);
    }

    $('shutter').addEventListener('click', () => {
        if (run) run.abort();
        else if (state.mode === 'photo') takePhoto();
        else takeMany();
    });

    /* ---------- The roll ---------- */

    let selecting = false;

    /** Returns null when the roll already has the same frame in the same format. */
    function addPhoto(shot, time) {
        const { order } = clip;
        const ext = state.format;
        const same = (p) => p.order === order && Math.abs(p.time - time) < 0.0005
            && p.ext === ext && p.width === shot.width && p.blob.size === shot.blob.size;
        if (photos.some(same)) return null;
        const photo = {
            ...shot, time, order, ext, selected: false,
            name: Core.frameName(clip.file.name, time, ext), thumbUrl: URL.createObjectURL(shot.thumb),
        };
        const label = Core.formatTime(time);
        const img = new Image();
        img.src = photo.thumbUrl;
        img.alt = '';
        img.loading = 'lazy';
        img.decoding = 'async';
        img.draggable = false;
        const caption = document.createElement('span');
        caption.textContent = label;
        photo.button = document.createElement('button');
        photo.button.type = 'button';
        photo.button.setAttribute('aria-label', `Photo at ${label}`);
        photo.button.append(img, caption);
        photo.node = document.createElement('li');
        photo.node.className = 'cell';
        photo.node.append(photo.button);
        insertPhoto(photo);
        $('rollThumb').src = photo.thumbUrl;
        updateRoll();
        return photo;
    }

    function insertPhoto(photo) {
        let at = photos.length;
        while (at > 0 && (photos[at - 1].order - photo.order || photos[at - 1].time - photo.time) > 0) at--;
        $('grid').insertBefore(photo.node, photos[at]?.node || null);
        photos.splice(at, 0, photo);
    }

    function removePhotos(list) {
        const gone = new Set(list);
        photos = photos.filter((p) => !gone.has(p));
        list.forEach((p) => p.node.remove());
        setSelecting(false);
        toast(`Deleted ${plural(list.length)}.`, 'Undo', () => {
            list.forEach(insertPhoto);
            updateRoll();
        }, () => list.forEach((p) => URL.revokeObjectURL(p.thumbUrl)));
    }

    const chosen = () => photos.filter((p) => p.selected);

    function updateRoll() {
        const n = photos.length;
        const picked = selecting ? chosen().length : 0;
        $('rollThumb').hidden = $('rollCount').hidden = !n;
        if (n && !photos.some((p) => p.thumbUrl === $('rollThumb').src)) $('rollThumb').src = photos[n - 1].thumbUrl;
        $('rollCount').textContent = n > 999 ? '999+' : n;
        $('rollBtn').setAttribute('aria-label', n ? `Your photos, ${n}` : 'Your photos, none yet');
        $('rollTitle').textContent = selecting ? (picked ? `${picked} selected` : 'Tap to select') : n ? plural(n) : 'No photos yet';
        $('rollEmpty').hidden = n > 0;
        $('rollActions').hidden = $('selectBtn').hidden = !n;
        $('selectBtn').textContent = selecting ? 'Cancel' : 'Select';
        $('selectBtn').setAttribute('aria-pressed', selecting);
        for (const id of ['deleteBtn', 'shareBtn', 'saveBtn']) $(id).disabled = selecting && !picked;
        if (!zipping) $('saveBtn').textContent = selecting ? `Save ${picked || ''}`.trim() : n === 1 ? 'Save' : 'Save all';
        updateHint();
    }

    function setSelecting(on) {
        selecting = on;
        $('roll').classList.toggle('is-selecting', on);
        for (const p of photos) mark(p, false);
        updateRoll();
    }
    function mark(photo, on) {
        photo.selected = on;
        if (selecting) photo.button.setAttribute('aria-pressed', on);
        else photo.button.removeAttribute('aria-pressed');
    }

    let anchor = null;
    let held = false;
    let holdTimer;
    const photoOf = (e) => photos.find((p) => p.node === e.target.closest('.cell'));
    $('grid').addEventListener('click', (e) => {
        const photo = photoOf(e);
        if (held) { held = false; return; }
        if (!photo) return;
        if (!selecting) return openViewer(photo);
        const on = !photo.selected;
        const from = photos.indexOf(anchor);
        const to = photos.indexOf(photo);
        if (e.shiftKey && from >= 0) for (let i = Math.min(from, to); i <= Math.max(from, to); i++) mark(photos[i], on);
        else mark(photo, on);
        anchor = photo;
        buzz(5);
        updateRoll();
    });
    // Press and hold a photo to start selecting, as in a phone gallery.
    $('grid').addEventListener('pointerdown', (e) => {
        const photo = photoOf(e);
        held = false;
        if (!photo || selecting) return;
        holdTimer = setTimeout(() => {
            held = true;
            setSelecting(true);
            mark(photo, true);
            anchor = photo;
            buzz(20);
            updateRoll();
        }, 450);
    });
    for (const type of ['pointerup', 'pointercancel', 'pointerleave']) $('grid').addEventListener(type, () => clearTimeout(holdTimer));
    $('grid').addEventListener('scroll', () => clearTimeout(holdTimer), { passive: true });
    $('grid').addEventListener('contextmenu', (e) => { if (touch.matches) e.preventDefault(); });

    function openRoll() {
        if (docked.matches || $('roll').classList.contains('is-open')) return;
        video.pause();
        $('roll').classList.add('is-open');
        document.querySelector('.camera').inert = true;
        $('rollClose').focus({ preventScroll: true });
        pushLayer(() => {
            $('roll').classList.remove('is-open');
            document.querySelector('.camera').inert = false;
            setSelecting(false);
            $('rollBtn').focus({ preventScroll: true });
        });
    }
    $('rollBtn').addEventListener('click', openRoll);
    $('rollClose').addEventListener('click', goBack);
    $('selectBtn').addEventListener('click', () => setSelecting(!selecting));

    /* ---------- Saving and sharing ---------- */

    let zipping = false;
    const canShare = (() => {
        try {
            return Boolean(navigator.canShare?.({ files: [new File([new Uint8Array(1)], 'a.jpg', { type: 'image/jpeg' })] }));
        } catch { return false; }
    })();
    $('shareBtn').hidden = document.querySelector('[data-do="share"]').hidden = !canShare;

    function download(blob, name) {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    }

    async function share(list) {
        const names = Core.uniqueNames(list.map((p) => p.name));
        const files = list.map((p, i) => new File([p.blob], names[i], { type: p.blob.type }));
        try {
            await navigator.share({ files });
        } catch (error) {
            if (error.name === 'AbortError') return;
            toast(list.length > 10 ? 'Too many to share at once. Select 10 or fewer.' : 'Sharing didn’t work. Use Save instead.');
        }
    }

    async function save(list) {
        if (list.length === 1) return download(list[0].blob, list[0].name);
        const names = Core.uniqueNames(list.map((p) => p.name));
        zipping = true;
        $('saveBtn').disabled = true;
        try {
            const zip = await Core.buildZip(list.map((p, i) => ({ name: names[i], blob: p.blob })), (done, total) => {
                $('saveBtn').textContent = `Packing ${done} of ${total}`;
            });
            download(zip, `${clip.file.name.replace(/\.[^.]+$/, '')}_photos.zip`);
            toast(`Saved ${plural(list.length)} as a ZIP.`);
        } catch (error) {
            toast(error.message);
        }
        zipping = false;
        updateRoll();
    }

    const target = () => (selecting ? chosen() : [...photos]);
    $('saveBtn').addEventListener('click', () => save(target()));
    $('shareBtn').addEventListener('click', () => share(target()));
    $('deleteBtn').addEventListener('click', () => removePhotos(target()));

    /* ---------- Viewer ---------- */

    const pager = $('pager');
    const track = $('track');
    const slots = Array.from(track.querySelectorAll('img'));
    let shown = null;
    let sliding = false;
    let urls = new Map();

    function render() {
        const at = photos.indexOf(shown);
        const next = new Map();
        slots.forEach((img, i) => {
            const photo = photos[at + i - 1];
            if (!photo) return img.removeAttribute('src');
            const url = urls.get(photo) || URL.createObjectURL(photo.blob);
            next.set(photo, url);
            if (img.src !== url) img.src = url;
            img.alt = i === 1 ? `Photo at ${Core.formatTime(photo.time)}` : '';
        });
        for (const [photo, url] of urls) if (!next.has(photo)) URL.revokeObjectURL(url);
        urls = next;
        track.style.transform = '';
        setZoom(false);
        $('viewerPrev').disabled = at <= 0;
        $('viewerNext').disabled = at >= photos.length - 1;
        const kb = Math.max(1, Math.round(shown.blob.size / 1024));
        $('viewerInfo').textContent = `${at + 1} of ${photos.length}`;
        $('viewerInfo').title = `${shown.width} × ${shown.height}, ${kb.toLocaleString()} KB`;
        document.querySelector('[data-do="jump"]').disabled = shown.order !== clip.order;
    }

    function openViewer(photo) {
        shown = photo;
        render();
        $('viewer').showModal();
        pager.tabIndex = -1;
        pager.focus({ preventScroll: true });
        pushLayer(() => {
            closeDialog($('viewer'));
            for (const url of urls.values()) URL.revokeObjectURL(url);
            urls = new Map();
            slots.forEach((img) => img.removeAttribute('src'));
            shown?.button.focus({ preventScroll: true });
            shown?.node.scrollIntoView({ block: 'nearest' });
            shown = null;
        });
    }

    async function slide(by, from = 0) {
        const next = photos[photos.indexOf(shown) + by];
        if (sliding) return;
        sliding = true;
        const to = next ? -by * pager.clientWidth : 0;
        if (!calm.matches) {
            await track.animate(
                [{ transform: `translateX(${from}px)` }, { transform: `translateX(${to}px)` }],
                { duration: 220, easing: 'cubic-bezier(.2, .8, .2, 1)' },
            ).finished;
        }
        sliding = false;
        if (!shown) return;
        if (next) shown = next;
        render();
    }

    function setZoom(on) {
        pager.classList.toggle('is-zoomed', on);
        $('zoomBtn').setAttribute('aria-pressed', on);
        if (on) pager.scrollTo((pager.scrollWidth - pager.clientWidth) / 2, (pager.scrollHeight - pager.clientHeight) / 2);
    }
    const toggleZoom = () => setZoom(!pager.classList.contains('is-zoomed'));

    let lastTap = 0;
    draggable(pager, {
        start(e) { if (sliding || (pager.classList.contains('is-zoomed') && e.pointerType !== 'touch' && e.target === pager)) return false; },
        move(e, dx, dy) {
            if (pager.classList.contains('is-zoomed')) return;
            track.style.transform = Math.abs(dx) > Math.abs(dy) ? `translateX(${dx}px)` : `translateY(${Math.max(0, dy)}px)`;
        },
        end(e, { dx, dy, moved, ms }) {
            if (!moved && e.type === 'pointerup') {
                if (e.timeStamp - lastTap < 320) { lastTap = 0; toggleZoom(); } else lastTap = e.timeStamp;
                return;
            }
            if (pager.classList.contains('is-zoomed')) return;
            track.style.transform = '';
            const quick = ms < 250;
            if (Math.abs(dx) > Math.abs(dy)) {
                const far = Math.abs(dx) > (quick ? 30 : pager.clientWidth * 0.3);
                slide(far ? -Math.sign(dx) : 0, dx);
            } else if (dy > (quick ? 50 : 120)) goBack();
        },
    });
    $('zoomBtn').addEventListener('click', toggleZoom);
    $('viewerPrev').addEventListener('click', () => slide(-1));
    $('viewerNext').addEventListener('click', () => slide(1));
    $('viewerClose').addEventListener('click', goBack);
    $('viewer').addEventListener('keydown', (e) => {
        if (e.key === 'ArrowLeft') slide(-1);
        else if (e.key === 'ArrowRight') slide(1);
        else return;
        e.preventDefault();
    });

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
    if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') document.querySelector('[data-do="copy"]').hidden = true;

    const viewerActions = {
        share: () => share([shown]),
        save: () => save([shown]),
        async copy() {
            try {
                // Passing the promise keeps Safari's user-gesture check satisfied.
                await navigator.clipboard.write([new ClipboardItem({ 'image/png': toPng(shown.blob) })]);
                toast('Copied.');
            } catch { toast('Copying didn’t work. Use Save instead.'); }
        },
        jump() {
            scrub(shown.time);
            goBack();
            // The roll, if open, is one layer further down.
            if (!docked.matches) addEventListener('popstate', () => goBack(), { once: true });
        },
        delete() {
            const photo = shown;
            const at = photos.indexOf(photo);
            const next = photos[at + 1] || photos[at - 1];
            removePhotos([photo]);
            shown = next || null;
            if (next) render();
            else goBack();
        },
    };
    document.querySelector('.viewer-actions').addEventListener('click', (e) => {
        const button = e.target.closest('[data-do]');
        if (button && shown && !sliding) viewerActions[button.dataset.do]();
    });

    /* ---------- Keyboard ---------- */

    addEventListener('keydown', (e) => {
        if (!clip || layers.length || run || e.ctrlKey || e.metaKey || e.altKey) return;
        const on = e.target;
        const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
        if (on.matches('input, [role="slider"]')) return;
        if ((key === ' ' || key === 'Enter') && on.closest('button')) return;
        const action = {
            ' ': togglePlay,
            Enter: () => $('shutter').click(),
            ArrowLeft: () => step(e.shiftKey ? -1 : -FRAME),
            ArrowRight: () => step(e.shiftKey ? 1 : FRAME),
        }[key];
        if (!action) return;
        e.preventDefault();
        action();
    });

    /* ---------- Install and offline use (only when served over HTTP) ---------- */

    if (location.protocol.startsWith('http')) {
        const link = document.createElement('link');
        link.rel = 'manifest';
        link.href = 'manifest.webmanifest';
        document.head.append(link);
        navigator.serviceWorker?.register('sw.js').catch(() => { /* works online only */ });
    }
    let installPrompt = null;
    addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        installPrompt = e;
        $('installBtn').hidden = false;
    });
    $('installBtn').addEventListener('click', () => {
        installPrompt?.prompt();
        $('installBtn').hidden = true;
    });

    restore();
    showSettings();
    updateRoll();
})();
