const test = require('node:test');
const assert = require('node:assert/strict');
const Core = require('../assets/core.js');

test('parseTime accepts seconds and clock formats, rejects the rest', () => {
    assert.equal(Core.parseTime('83.5'), 83.5);
    assert.equal(Core.parseTime(' 1:23.5 '), 83.5);
    assert.equal(Core.parseTime('1:01:05'), 3665);
    assert.equal(Core.parseTime('1:23,5'), 83.5);
    for (const bad of ['', 'abc', '-1', '1:75', '1:2:3:4', '1e3']) assert.equal(Core.parseTime(bad), null, bad);
});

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
