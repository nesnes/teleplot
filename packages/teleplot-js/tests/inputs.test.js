// 026-inputs: keys and controllers declared by the device (doc/telecmd.md "Keys and controllers")
const test = require('./helpers/mini-test');
const assert = require('node:assert/strict');
const { loadTeleplot, captureConsole } = require('./helpers/load');
const { PacketBuilder } = require('./helpers/packet');

const INPUTS = 18;

function setup(lines) {
    const T = loadTeleplot();
    const written = [];
    const device = T.connection.addConnectionLocal('Robot', (message) => written.push(message));
    let pads = [];
    T.commands.inputs.__reset(() => pads, () => true);
    if (lines) device.sendText(lines);
    return { T, device, written, telem: (name) => T.datastore.getTelemetry(name), texts: () => written.map((m) => m.text), setPads: (p) => { pads = p; } };
}
const key = (key, code, more = {}) => Object.assign({ key, code, target: null }, more);
// A controller of the standard layout: buttons by name, axes [lx, ly, rx, ry]
function pad(buttons = {}, axes = [0, 0, 0, 0]) {
    const names = ['a', 'b', 'x', 'y', 'lb', 'rb', 'lt', 'rt', 'back', 'start', 'ls', 'rs', 'up', 'down', 'left', 'right', 'home'];
    return { id: 'Test pad', index: 0, mapping: 'standard', connected: true, axes, buttons: names.map((n) => ({ value: buttons[n] || 0, pressed: !!buttons[n] })) };
}

test('keys= and pad= are read: places, characters, pairs, a sign, a hold; what is wrong is refused', () => {
    const { T, telem } = setup([
        'ATTR|cmd_vel|write=pose2d|axes=x,yaw|rate=20|hold=200|keys=KeyW:KeyS,Space&KeyA:KeyD|pad=rb&-ls.y,rb&-rs.x',
        'ATTR|robot.arm|action|keys=a|pad=a',
        'ATTR|speed|write|keys=+:-|pad=up:down',
        'ATTR|sep|action|keys=%3A',
    ].join('\n'));
    assert.deepEqual(telem('cmd_vel').getAttribute(INPUTS), {
        keys: [{ plus: 'KeyW', minus: 'KeyS', sign: 1, hold: [] }, { plus: 'KeyA', minus: 'KeyD', sign: 1, hold: ['Space'] }],
        pad: [{ plus: 'ls.y', sign: -1, hold: ['rb'] }, { plus: 'rs.x', sign: -1, hold: ['rb'] }] });
    assert.deepEqual(telem('speed').getAttribute(INPUTS).keys, [{ plus: '+', minus: '-', sign: 1, hold: [] }]);
    assert.deepEqual(telem('sep').getAttribute(INPUTS).keys, [{ plus: ':', sign: 1, hold: [] }], 'a character that separates is written %XX');
    const bad = (line) => { let result; captureConsole(() => { result = T.parseDataText(line); }); return result === 1; };
    for (const line of ['ATTR|x|write|keys=c', 'ATTR|x|write|keys=Escape', 'ATTR|x|write|keys=KeyWW', 'ATTR|x|write|pad=zz', 'ATTR|x|write|pad=ls.x&a', 'ATTR|x|write|pad=-up:down']) {
        assert.ok(bad(line), line + ' is refused');
    }
    T.parseDataText('ATTR|robot.arm|keys=|pad=');
    assert.equal(telem('robot.arm').getAttribute(INPUTS), undefined, 'emptied: no bindings');
});

test('binary: attribute 18 holds the texts of keys= and pad=', () => {
    const { T, device, telem } = setup();
    device.sendBinary(new PacketBuilder(7).attrs(1, [[0, 'jog'], [11, { kind: 1, type: 1, step: 0.5 }], [INPUTS, '+:-\u0000up:down']]).build()); // (two texts)
    const jog = T.datastore.getTelemetry('jog') || T.datastore.getTelemetry(7 * 0x10000 + 1);
    assert.deepEqual(jog.getAttribute(INPUTS), { keys: [{ plus: '+', minus: '-', sign: 1, hold: [] }], pad: [{ plus: 'up', minus: 'down', sign: 1, hold: [] }] });
});

test('keys drive a continuous setting while CMD is on, anywhere but a text field; the shortcut gives way; released, the rest value', () => {
    const { T, telem, texts } = setup('ATTR|cmd_vel|write=pose2d|axes=x,yaw|rate=20|hold=200|min=-1|max=1|keys=KeyW:KeyS,KeyA:KeyD\ncmd_vel:0:0:0|xyz');
    const I = T.commands.inputs;
    assert.equal(I.__keyDown(key('z', 'KeyW')), false, 'CMD off: the key is the page\'s');
    T.commands.setEnabled(true);
    assert.equal(I.__keyDown(key('w', 'KeyW', { target: { tagName: 'input' } })), false, 'typing in a field');
    assert.equal(I.__keyDown(key('z', 'KeyW')), true, 'a place: the key printed Z on AZERTY');
    assert.equal(I.__keyDown(key('q', 'KeyA')), true);
    assert.deepEqual(texts(), ['cmd_vel:1:0:0'], 'sent at once, then at its rate');
    assert.deepEqual(I.drivenValue(telem('cmd_vel')), [1, 0, 1]);
    assert.equal(I.isDriving(telem('cmd_vel')), true);
    assert.equal(I.__keyDown(key('w', 'KeyW', { ctrlKey: true })), false, 'with Ctrl: not ours');
    I.__keyUp(key('z', 'KeyW'));
    I.__keyUp(key('q', 'KeyA'));
    assert.equal(T.commands.isHeld(telem('cmd_vel')), false, 'released');
    assert.equal(texts().at(-1), 'cmd_vel:0:0:0', 'the rest value');
    assert.equal(I.__keyDown(key('c', 'KeyC')), false, 'C stays the page\'s');
});

test('a character is the key that types it; a hold only lets its entry drive while held', () => {
    const { T, telem, texts } = setup('ATTR|cmd_vel|write=pose2d|axes=x,yaw|rate=20|hold=200|keys=Space&KeyW:KeyS\nATTR|robot.arm|action|keys=a');
    const I = T.commands.inputs;
    T.commands.setEnabled(true);
    assert.equal(I.__keyDown(key('A', 'KeyQ', { shiftKey: true })), true, 'the key that types a (AZERTY: KeyQ), Shift ignored');
    assert.match(texts()[0], /^!robot\.arm#\d+$/);
    assert.equal(I.__keyDown(key('w', 'KeyW')), true, 'taken (bound) even when its hold is not held');
    assert.equal(I.drivenValue(telem('cmd_vel')), undefined, 'but it does not drive');
    I.__keyDown(key(' ', 'Space'));
    assert.deepEqual(I.drivenValue(telem('cmd_vel')), [1, 0, 0]);
    I.__keyUp(key(' ', 'Space'));
    assert.equal(I.drivenValue(telem('cmd_vel')), undefined);
});

test('buttons: an action is called (confirm: twice; longpress: held 1 s), a bool switches, a number steps, choices go round', () => {
    const { T, device, telem, texts } = setup([
        'ATTR|go|action|keys=g', 'ATTR|stop|action|confirm|keys=x', 'ATTR|dock|action|longpress|keys=k',
        'ATTR|lights|write=bool|keys=l', 'lights:0',
        'ATTR|speed|write|min=0|max=2|step=0.1|keys=+:-', 'speed:1.2',
        'ATTR|mode|write|keys=m', 'mode:idle,auto,manual|enum',
        'ATTR|goto|action|keys=t', 'ATTR|goto|arg=x|type=number'].join('\n'));
    const I = T.commands.inputs;
    T.commands.setEnabled(true);
    const tap = (k, now) => { I.__keyDown(key(k, 'Key' + k.toUpperCase()), now); I.__keyUp(key(k, 'Key' + k.toUpperCase())); };
    tap('g');
    assert.match(texts().at(-1), /^!go#/);
    tap('x');
    assert.equal(texts().length, 1, 'confirm: armed by the first press');
    assert.equal(I.isArmed(telem('stop')), true);
    tap('x');
    assert.match(texts().at(-1), /^!stop#/);
    const now = Date.now();
    I.__keyDown(key('k', 'KeyK'), now);
    I.__update(now + 500);
    assert.equal(texts().length, 2, 'not before 1 s');
    assert.ok(I.pressProgress(telem('dock'), now + 500) > 0.4);
    I.__update(now + 1100);
    assert.match(texts().at(-1), /^!dock#/);
    I.__keyUp(key('k', 'KeyK'));
    tap('l');
    assert.equal(texts().at(-1), 'lights:1');
    I.__keyDown(key('+', 'Equal', { shiftKey: true }));
    assert.equal(texts().at(-1), 'speed:1.3');
    I.__keyDown(key('+', 'Equal', { repeat: true }), Date.now() + 100);
    I.__keyUp(key('+', 'Equal'));
    assert.equal(T.commands.request(telem('speed')).target, 1.4, 'the keyboard repeats a step from the target asked');
    device.sendText('mode:idle|t');
    tap('m');
    T.commands.__update(Date.now() + 100);
    assert.equal(T.commands.request(telem('mode')).target, 'auto');
    const before = texts().length;
    tap('t');
    assert.equal(texts().length, before, 'an action with a required argument and no default is not called');
    assert.equal(I.callable(telem('goto')), false);
});

test('the controller: sticks drive while the hold is held (deadzone), buttons on their press; CMD off says so once', () => {
    const { T, telem, texts, setPads } = setup('ATTR|cmd_vel|write=pose2d|axes=x,yaw|rate=20|hold=200|pad=rb&-ls.y,rb&-rs.x\nATTR|robot.arm|action|pad=a');
    const I = T.commands.inputs;
    let blocked = 0;
    T.commands.onBlockedHooks.push(() => blocked++);
    setPads([pad({ a: 1 })]);
    I.__update(1000);
    I.__update(1050);
    assert.equal(blocked, 1, 'CMD off: told once per press');
    T.commands.setEnabled(true);
    setPads([pad({}, [0, -0.06, 0, 0])]);
    I.__update(2000);
    setPads([pad({ a: 1 })]);
    I.__update(2100);
    I.__update(2150);
    assert.equal(texts().filter((t) => t.startsWith('!robot.arm')).length, 1, 'called once per press');
    setPads([pad({}, [0, -1, 0.5, 0])]);
    I.__update(2200);
    assert.equal(I.drivenValue(telem('cmd_vel')), undefined, 'without RB the sticks do nothing');
    setPads([pad({ rb: 1 }, [0, -1, 0.5, 0])]);
    I.__update(2300);
    const v = I.drivenValue(telem('cmd_vel'));
    assert.equal(v[0], 1, 'stick up = forward with -ls.y');
    assert.ok(v[2] < 0 && v[2] > -0.5, 'right = turning right, past the deadzone: ' + v[2]);
    assert.equal(T.commands.isHeld(telem('cmd_vel')), true);
    assert.deepEqual(I.gamepad(), { id: 'Test pad', index: 0 });
    setPads([]);
    I.__update(2400);
    assert.equal(T.commands.isHeld(telem('cmd_vel')), false, 'unplugged: released');
});

test('hints: glyphs for views, with this keyboard\'s caps when known', () => {
    const { T, telem } = setup('ATTR|cmd_vel|write=pose2d|axes=x,yaw|rate=20|hold=200|keys=KeyW:KeyS,KeyA:KeyD|pad=rb&-ls.y\nATTR|robot.arm|action|keys=a|pad=a');
    const I = T.commands.inputs;
    assert.equal(I.keyLabel('KeyW'), 'W', 'unknown layout: the US name');
    I.__setLayout(new Map([['KeyW', 'z'], ['KeyA', 'q'], ['KeyQ', 'a']]));
    const h = I.hints(telem('cmd_vel'));
    assert.deepEqual(h.keys.map((e) => [e.axis, e.plus.label, e.minus.label]), [['x', 'Z', 'S'], ['yaw', 'Q', 'D']]);
    assert.deepEqual([h.pad[0].analog, h.pad[0].plus.kind, h.pad[0].hold[0].label], [true, 'stick', 'RB']);
    assert.equal(I.codeOf('a'), 'KeyQ');
    assert.equal(I.hints(telem('robot.arm')).callable, true);
    assert.deepEqual(I.list().map((b) => b.name), ['cmd_vel', 'robot.arm']);
});

test('pressed without its hold: does nothing, and views are told what to hold, for a moment after', () => {
    const { T, telem, setPads } = setup('ATTR|cmd_vel|write=pose2d|axes=x,yaw|rate=20|hold=200|keys=Space&KeyW:KeyS|pad=rb&-ls.y');
    const I = T.commands.inputs;
    T.commands.setEnabled(true);
    I.__keyDown(key('w', 'KeyW'));
    let h = I.hints(telem('cmd_vel'));
    assert.equal(h.keys[0].blocked, true);
    assert.equal(h.keys[0].plus.blocked, true, 'the key pressed is crossed');
    assert.equal(h.keys[0].hold[0].needed, true, 'its hold is asked for');
    assert.deepEqual(h.needs.map((g) => g.label), ['Space']);
    I.__keyUp(key('w', 'KeyW'));
    assert.deepEqual(I.hints(telem('cmd_vel')).needs.map((g) => g.label), ['Space'], 'still said a moment after');
    I.__keyDown(key(' ', 'Space'));
    I.__keyDown(key('w', 'KeyW'));
    I.__keyUp(key(' ', 'Space'));
    I.__keyUp(key('w', 'KeyW'));
    setPads([pad({}, [0, -1, 0, 0])]);
    I.__update(Date.now());
    h = I.hints(telem('cmd_vel'));
    assert.equal(h.pad[0].blocked, true, 'a stick pushed without RB');
    assert.ok(h.needs.some((g) => g.label === 'RB'));
    assert.equal(I.drivenValue(telem('cmd_vel')), undefined);
});
