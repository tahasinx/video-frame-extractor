const test = require('node:test');
const assert = require('node:assert/strict');
const Core = require('../assets/core.js');

test('formatTime carries rounding into the next unit', () => {
    assert.equal(Core.formatTime(83.5), '1:23.50');
    assert.equal(Core.formatTime(59.999), '1:00.00');
    assert.equal(Core.formatTime(3665, 0), '1:01:05');
});

test('sampling by rate, interval and total', () => {
    const base = { start: 0, end: 10, duration: 10 };
    const fps = Core.sampleTimes({ ...base, mode: 'fps', value: 5 });
    assert.equal(fps.length, 50); // nothing at t = duration
    assert.equal(fps[49], 49 * 0.2);
    assert.deepEqual(Core.sampleTimes({ start: 1, end: 5, duration: 10, mode: 'interval', value: 2 }), [1, 3, 5]);
    assert.deepEqual(Core.sampleTimes({ ...base, mode: 'count', value: 3 }), [0, 5, 10]);
    assert.deepEqual(Core.sampleTimes({ ...base, mode: 'count', value: 1 }), [0]);
    assert.deepEqual(Core.sampleTimes({ start: 4, end: 4, duration: 10, mode: 'fps', value: 5 }), [4]);
    assert.equal(Core.sampleCount({ ...base, mode: 'fps', value: 0 }), 0);
});

test('long ranges do not drift', () => {
    const times = Core.sampleTimes({ start: 0, end: 900, duration: 1000, mode: 'fps', value: 5 });
    assert.equal(times.length, 4501);
    assert.ok(Math.abs(times.at(-1) - 900) < 1e-9);
});

test('names are safe, sortable and unique', () => {
    assert.equal(Core.frameName('a/b:c.mp4', 83.5, 'jpg'), 'a_b_c_00-01-23.500.jpg');
    assert.deepEqual(Core.uniqueNames(['a.jpg', 'a.jpg', 'a.jpg']), ['a.jpg', 'a (2).jpg', 'a (3).jpg']);
});

test('crc32 matches the standard check value', () => {
    assert.equal(Core.crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});

test('pickBest prefers sharp, varied frames and drops black or repeated ones', () => {
    const make = (time, sharpness, level, extra = {}) => ({
        time, sharpness, mean: 120, contrast: 40, signature: new Uint8Array(12).fill(level), ...extra,
    });
    const picks = Core.pickBest([
        make(0, 900, 0, { mean: 2, contrast: 1 }), // black
        make(1, 100, 50), make(2, 400, 50),        // same scene, second is sharper
        make(3, 300, 150), make(4, 200, 230),
    ], 10);
    assert.deepEqual(picks.map((p) => p.time), [2, 3, 4]);
    assert.equal(Core.pickBest([make(0, 0, 0, { mean: 2, contrast: 1 })], 5).length, 1);
});
