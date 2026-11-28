// 024-ansi: color codes of terminals in the lines of a board; 011 isSerialTelemetry: which serial lines are telemetry
const test = require('./helpers/mini-test');
const assert = require('node:assert/strict');
const { loadTeleplot } = require('./helpers/load');

test('ansi: colors become spans, the text has no escape sequence; a plain line costs nothing', () => {
    const T = loadTeleplot();
    const state = T.ansi.newState();
    const line = T.ansi.parse('\x1b[0;32mI (312) cpu_start: Starting\x1b[0m', state);
    assert.equal(line.text, 'I (312) cpu_start: Starting');
    assert.deepEqual(line.spans, [{ text: 'I (312) cpu_start: Starting', fg: 'green', bold: false }]);
    assert.deepEqual(state, { fg: null, bold: false }, 'reset at the end');
    assert.deepEqual(T.ansi.parse('plain', state), { text: 'plain', spans: null });
    const mixed = T.ansi.parse('ok \x1b[1;31mFAIL\x1b[39m done', state);
    assert.equal(mixed.text, 'ok FAIL done');
    assert.deepEqual(mixed.spans.map(s => [s.text, s.fg, s.bold]), [['ok ', null, false], ['FAIL', 'red', true], [' done', null, true]]);
    assert.equal(T.ansi.strip('\x1b[2K\x1b[1G\x1b]0;title\x07>>> '), '>>> ', 'cursor moves and titles are removed');
});

test('ansi: colors carry over to the next line as in a terminal; 256 colors and true colors', () => {
    const T = loadTeleplot();
    const state = T.ansi.newState();
    T.ansi.parse('\x1b[33mwarning starts', state);
    assert.deepEqual(T.ansi.parse('still yellow', state).spans, [{ text: 'still yellow', fg: 'yellow', bold: false }]);
    T.ansi.parse('\x1b[0m', state);
    assert.equal(T.ansi.parse('\x1b[38;5;196mx', state).spans[0].fg, '#ff0000');
    assert.equal(T.ansi.parse('\x1b[38;2;1;2;3my', state).spans[0].fg, '#010203');
    assert.equal(T.ansi.parse('\x1b[92mz', state).spans[0].fg, 'bright-green');
});

test('serial telemetry: ">" then a name, with ":" or "|"; prompts and texts starting with ">" are not', () => {
    const T = loadTeleplot();
    const is = T.protocol.isSerialTelemetry;
    for (const line of ['>temp:24.5', '>3D|box:S:cube', '>ATTR|battery|min=9', '>a,label:1', '>TH|x:low<1']) assert.equal(is(line), true, line);
    for (const line of ['>>> ', '> ready', '>help', '>', 'temp:24.5', '>> 1']) assert.equal(is(line), false, line);
});

test('parser: a value of a number telemetry that is not a number is not understood, and not stored as NaN', () => {
    const T = loadTeleplot();
    assert.equal(T.parseDataText({ data: 'temp:24.5:bad\ntemp:bad\ntemp:25\nspeed:nan', timestamp: 1000 }), 2);
    assert.deepEqual(T.datastore.getTelemetry('temp').data[20].data[0], [25]);
    assert.ok(Number.isNaN(T.datastore.getTelemetry('speed').data[20].data[0][0]), 'a NaN written as such is kept');
    assert.equal(T.parseDataText({ data: '>>> ', fromSerial: true, timestamp: 1000 }), 0, 'a prompt is a log line of the port');
});
