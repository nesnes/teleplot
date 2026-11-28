// components/serial-console.js: what the console of a serial port shows (rows, folds, search, colors) and the bytes of keys
const fs = require('node:fs');
const path = require('node:path');
const test = require('../../teleplot-js/tests/helpers/mini-test');
const assert = require('node:assert/strict');

const code = fs.readFileSync(path.join(__dirname, '..', 'components', 'serial-console.js'), 'utf8');
const stored = {};
const host = { storage: () => ({ getItem: (k) => stored[k] || null, setItem: (k, v) => { stored[k] = v; } }) };
const C = new Function('Vue', 'teleplotHost', code + '\nreturn { serialConsoleRows, serialConsoleUi, serialConsoleParts, serialConsoleKeyBytes, serialConsoleText, serialConsoleHex, serialConsolePort, serialConsoleSave };')({ reactive: (x) => x }, host);

let n = 0;
const line = (text, more = {}) => Object.assign({ n: ++n, t: 0, text, spans: null, bytes: null, sent: false, telemetry: text.startsWith('>') && text.includes(':'), problem: false, mark: '' }, more);
const kinds = (rows) => rows.map((r) => r.kind == 'fold' ? `fold ${r.count}` : r.kind == 'mark' ? 'mark' : r.parts.map((p) => p.text).join(''));

test('runs of telemetry lines are folded in place, a line not understood stays (and does not end its run); a fold opens its whole run', () => {
    const lines = [line('boot'), line('>a:1'), line('>a:2'), line('>a:x', { problem: true }), line('>a:3'), line('done'), line('>b:1')];
    const ui = C.serialConsoleUi('t1');
    assert.deepEqual(kinds(C.serialConsoleRows(lines, ui)), ['boot', 'fold 2', '>a:x', 'fold 1', 'done', 'fold 1']);
    const firstFold = C.serialConsoleRows(lines, ui)[1];
    ui.opened[firstFold.first] = true;
    assert.deepEqual(kinds(C.serialConsoleRows(lines, ui)), ['boot', '>a:1', '>a:2', '>a:x', '>a:3', 'done', 'fold 1'], 'the run of a, not the one of b');
    ui.telemetry = true;
    assert.equal(C.serialConsoleRows(lines, ui).filter((r) => r.kind == 'fold').length, 0, 'the menu shows every telemetry line');
    assert.equal(C.serialConsoleRows(lines, ui)[1].cls, 'sc-tele');
    assert.equal(C.serialConsoleRows(lines, ui)[3].cls, 'sc-problem');
});

test('search: matches are cut out to be highlighted, telemetry lines that match are shown, "only" keeps the matching lines', () => {
    const lines = [line('E (1203) imu: timeout'), line('>imu:3'), line('>speed:1'), line('loop imu=892 IMU')];
    const ui = C.serialConsoleUi('t2');
    Object.assign(ui.search, { open: true, query: 'imu' });
    const rows = C.serialConsoleRows(lines, ui);
    assert.deepEqual(kinds(rows), ['E (1203) imu: timeout', '>imu:3', 'fold 1', 'loop imu=892 IMU']);
    assert.deepEqual(rows[3].parts.map((p) => [p.text, p.hl]), [['loop ', false], ['imu', true], ['=892 ', false], ['IMU', true]], 'case ignored');
    assert.deepEqual(rows.filter((r) => r.hits).length, 3);
    ui.search.only = true;
    assert.deepEqual(kinds(C.serialConsoleRows(lines, ui)), ['E (1203) imu: timeout', '>imu:3', 'loop imu=892 IMU']);
    ui.search.open = false;
    assert.deepEqual(kinds(C.serialConsoleRows(lines, ui)), ['E (1203) imu: timeout', 'fold 2', 'loop imu=892 IMU'], 'a closed search filters nothing');
});

test('colors of a line are kept as parts; control characters are made visible; bytes as hex; marks; the newest rows only', () => {
    const colored = line('E imu', { spans: [{ text: 'E imu', fg: 'red', bold: true }] });
    assert.deepEqual(C.serialConsoleParts(colored, ''), [{ text: 'E imu', fg: 'red', bold: true, hl: false }]);
    assert.equal(C.serialConsoleText('\x00\x01ÿ\tok\x7f'), '··ÿ\tok·');
    assert.equal(C.serialConsoleHex(new Uint8Array([0x3e, 0x3e, 0x3e, 0x20])), '3e 3e 3e 20');
    assert.match(C.serialConsoleHex(new Uint8Array(200)), / … \(200 bytes\)$/);
    const ui = C.serialConsoleUi('t3');
    ui.bytes = true;
    const rows = C.serialConsoleRows([line('x', { bytes: new Uint8Array([120]) }), line('reset', { mark: 'reset' }), line('sent', { sent: true })], ui);
    assert.deepEqual(rows.map((r) => [r.kind, r.hex || '', r.cls || '']), [['line', '78', ''], ['mark', '', ''], ['line', '', 'sc-sent']]);
    const many = Array.from({ length: 50 }, (_, i) => line('l' + i));
    assert.deepEqual(kinds(C.serialConsoleRows(many, C.serialConsoleUi('t4'), 3)), ['l47', 'l48', 'l49']);
});

test('keys mode: the bytes a terminal sends', () => {
    const k = (key, more = {}) => { const b = C.serialConsoleKeyBytes(Object.assign({ key, ctrlKey: false, metaKey: false, altKey: false }, more)); return b ? Array.from(b) : null; };
    assert.deepEqual(k('c', { ctrlKey: true }), [3], 'Ctrl+C');
    assert.deepEqual(k('D', { ctrlKey: true, shiftKey: true }), [4]);
    assert.deepEqual(k('Enter'), [13]);
    assert.deepEqual(k('Backspace'), [0x7f]);
    assert.deepEqual(k('Tab'), [9]);
    assert.deepEqual(k('ArrowUp'), [0x1b, 0x5b, 0x41]);
    assert.deepEqual(k('é'), Array.from(new TextEncoder().encode('é')));
    assert.equal(k('Shift'), null);
    assert.equal(k('v', { metaKey: true }), null, 'Cmd: the page');
});

test('per port: keys mode, line ending and what was sent are kept', () => {
    const port = C.serialConsolePort('CP210x 10c4:ea60');
    assert.deepEqual(port, { keys: false, ending: '\n', history: [] });
    Object.assign(port, { keys: true, history: ['machine.freq()'] });
    C.serialConsoleSave();
    assert.deepEqual(JSON.parse(stored['teleplot.serialConsole']).ports['CP210x 10c4:ea60'], { keys: true, ending: '\n', history: ['machine.freq()'] });
});
