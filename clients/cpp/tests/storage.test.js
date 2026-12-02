// Files written by the C++ client for storage (doc/storage.md), read back by the library of the page: each file alone, segments
// together, what each output took, what a trigger wrote. The files are written by test_storage.cpp (./test.sh runs it first).
const fs = require('node:fs');
const path = require('node:path');
const test = require('../../../packages/teleplot-js/tests/helpers/mini-test');
const assert = require('node:assert/strict');
const { loadTeleplot } = require('../../../packages/teleplot-js/tests/helpers/load');

const OUT = process.env.TELEPLOT_STORAGE_OUT || path.join(process.env.TELEPLOT_CPP_OUT || path.join(__dirname, '..', 'build'), 'storage');
const T0 = 1760000000; // seconds (test_storage.cpp: ns)
const exists = fs.existsSync(OUT);

function load(...files) {
    const U = loadTeleplot();
    for (const file of files) {
        const result = U.files.importData(new Uint8Array(fs.readFileSync(path.join(OUT, file))));
        assert.equal(result.problems, 0, `${file} is read without problems`);
    }
    U.__timers.run();
    return U;
}
const list = (dir) => fs.readdirSync(path.join(OUT, dir)).filter((n) => n.endsWith('.teleplot')).sort();
const find = (U, name) => U.datastore.findByName(name);
function values(U, name, type) {
    const telem = find(U, name);
    if (!telem || !telem.data[type]) return [];
    return telem.data[type].data[0].slice();
}
function times(U, name, type) {
    const telem = find(U, name);
    return telem && telem.data[type] ? telem.data[type].timestamps.slice() : [];
}

test('segments: each file alone has what is in force (descriptions, the latest value, the dashboard)', { skip: !exists && 'run ./test.sh' }, () => {
    for (const file of list('segments')) {
        const U = load('segments/' + file);
        const P = U.protocol;
        assert.equal(find(U, 'speed').getAttribute(P.TELEM_ATTR_UNIT), 'm/s', file);
        assert.deepEqual(find(U, 'battery').getRange(), { min: 10, max: 13 }, file);
        assert.deepEqual(values(U, 'battery', P.SECTION_TYPE_TELEM_DATA_NUMBER), [12.5], file);
        assert.deepEqual(values(U, 'state', P.SECTION_TYPE_TELEM_DATA_TEXT), ['docked'], file);
        assert.ok(U.dashboards.dashboards.Robot, file + ': the dashboard');
        assert.equal(U.clients.getClient(find(U, 'speed').clientId).name, 'robot');
    }
});

test('segments together: every sample once, at its time', { skip: !exists && 'run ./test.sh' }, () => {
    const U = load(...list('segments').map((f) => 'segments/' + f));
    const P = U.protocol;
    const v = values(U, 'speed', P.SECTION_TYPE_TELEM_DATA_NUMBER);
    const t = times(U, 'speed', P.SECTION_TYPE_TELEM_DATA_NUMBER);
    assert.equal(v.length, 2000);
    v.forEach((value, i) => { assert.equal(value, i); assert.ok(Math.abs(t[i] - (T0 + i / 1000)) < 1e-6); });
});

test('two writers in one folder: the file the other one wrote was never deleted', { skip: !exists && 'run ./test.sh' }, () => {
    const files = list('shared');
    const withB = files.filter((f) => find(load('shared/' + f), 'b'));
    assert.equal(withB.length, 1, 'b wrote one file');
    const U = load('shared/' + withB[0]);
    const P = U.protocol;
    const count = values(U, 'b.count', P.SECTION_TYPE_TELEM_DATA_NUMBER)[0];
    assert.deepEqual(values(U, 'b', P.SECTION_TYPE_TELEM_DATA_NUMBER), Array.from({ length: count }, (_, i) => i));
});

test('outputs take labels: an interval keeps real samples, texts are never thinned, skip wins, settings reach the live outputs', { skip: !exists && 'run ./test.sh' }, () => {
    const live = load('routes/live.teleplot');
    const P = live.protocol;
    const N = P.SECTION_TYPE_TELEM_DATA_NUMBER;
    const TXT = P.SECTION_TYPE_TELEM_DATA_TEXT;
    assert.deepEqual(values(live, 'motors.left', N), [0, 100, 200, 300, 400, 500, 600, 700, 800, 900]);
    assert.equal(values(live, 'motors.state', TXT).length, 1000);
    assert.equal(find(live, 'camera.fps'), undefined, 'skip("camera")');
    assert.equal(values(live, 'free', N).length, 100, 'take("*") takes a telemetry without a label');
    assert.ok(find(live, 'gain'), 'a setting of a skipped label still reaches the live output');

    const only = load('routes/only_0001.teleplot');
    assert.equal(values(only, 'motors.left', N).length, 1000);
    assert.equal(values(only, 'motors.state', TXT).length, 1000);
    for (const name of ['free', 'camera.fps', 'gain']) assert.equal(find(only, name), undefined, name);

    const noLabel = load('routes/nolabel_0001.teleplot');
    assert.equal(values(noLabel, 'free', N).length, 100);
    for (const name of ['motors.left', 'camera.fps', 'gain']) assert.equal(find(noLabel, name), undefined, name);

    const cam = load('routes/cam_0001.teleplot');
    assert.equal(values(cam, 'camera.fps', N).length, 100);
    assert.ok(find(cam, 'gain'), 'cam* matches its label');
    assert.equal(find(cam, 'motors.left'), undefined);
});

test('a trigger: before (from a checkpoint), after, a second during after in the same file, the reasons as logs', { skip: !exists && 'run ./test.sh' }, () => {
    const at = JSON.parse(fs.readFileSync(path.join(OUT, 'trigger-times.json'), 'utf8'));
    const [at1, at2, at3] = [at.at1, at.at2, at.at3].map((ns) => ns / 1e9);
    const [first, second] = list('trigger');
    const U = load('trigger/' + first);
    const P = U.protocol;
    const t = times(U, 'speed', P.SECTION_TYPE_TELEM_DATA_NUMBER);
    assert.ok(t[0] <= at1 - 0.3, 'before: at least 300 ms before the first trigger');
    assert.ok(t[t.length - 1] >= at2 + 0.15 && t[t.length - 1] <= at2 + 0.35, 'after: 200 ms after the second trigger');
    assert.deepEqual(values(U, 'teleplot.trigger', P.SECTION_TYPE_TELEM_DATA_TEXT), ['bumper', 'arm fault']);
    const V = load('trigger/' + second);
    const t2 = times(V, 'speed', P.SECTION_TYPE_TELEM_DATA_NUMBER);
    assert.ok(t2[t2.length - 1] >= at3 + 0.15);
    assert.deepEqual(values(V, 'teleplot.trigger', P.SECTION_TYPE_TELEM_DATA_TEXT).slice(-1), ['bumper']);
});

test('a long trigger goes on in files that can each be read alone', { skip: !exists && 'run ./test.sh' }, () => {
    const files = list('long');
    for (const file of files) assert.ok(values(load('long/' + file), 'x', 0).length >= 0 && find(load('long/' + file), 'x'), file);
    const U = load('long/' + files[0]);
    assert.deepEqual(values(U, 'teleplot.trigger', U.protocol.SECTION_TYPE_TELEM_DATA_TEXT), ['a', 'b', 'c', 'd', 'e']);
});

test('a long trigger: its files together give every sample once (each new file starts with what is in force, not a replay)', { skip: !exists && 'run ./test.sh' }, () => {
    const U = load(...list('long').map((f) => 'long/' + f));
    const t = times(U, 'x', U.protocol.SECTION_TYPE_TELEM_DATA_NUMBER);
    const v = values(U, 'x', U.protocol.SECTION_TYPE_TELEM_DATA_NUMBER);
    assert.ok(t.length > 100);
    for (let i = 1; i < t.length; i++) assert.ok(t[i] > t[i - 1], 'no sample twice');
    for (let i = 2; i < v.length; i++) assert.equal(v[i], v[i - 1] + 1);
});

test('a write the system refused: the file is cut back to whole packets', { skip: !fs.existsSync(path.join(OUT, 'failed')) && 'POSIX only' }, () => {
    for (const file of ['robot_0001.teleplot', 'plain.teleplot']) {
        const U = load('failed/' + file);
        const v = values(U, 'x', U.protocol.SECTION_TYPE_TELEM_DATA_NUMBER);
        assert.ok(v.length > 100, file);
        v.forEach((value, i) => assert.equal(value, i, file));
    }
});

test('a stalled disk: what was written is read without problems', { skip: !exists && 'run ./test.sh' }, () => {
    for (const file of list('stall')) load('stall/' + file);
});
