/*
 * Keys and controllers that drive commands, declared by the device (doc/telecmd.md "Keys and controllers"):
 *   ATTR|cmd_vel|write=pose2d|axes=x,yaw|rate=20|hold=200|keys=KeyW:KeyS,KeyA:KeyD|pad=rb&-ls.y,rb&-rs.x
 *   ATTR|robot.arm|action|keys=a|pad=a
 * keys: one entry per axis (or the key of a button), "plus:minus" or one key. A key is named either way: a browser code (KeyW,
 * Digit1, Minus, ArrowUp, Space...: a place on the keyboard) or a character (a, +, é: the key that types it, case and Shift ignored).
 * pad: the same with the controls of a controller of the standard layout (a, b, x, y, lb, rb, lt, rt, back, start, ls, rs, up, down,
 * left, right, home; axes ls.x, ls.y, rs.x, rs.y), "-" in front turns an axis over. "hold&" in front of an entry: it only drives
 * while hold is held too (a dead-man button), with the names of its own source. ":" "," "&" "|" "%" are written %XX.
 * Stored as TELEM_ATTR_INPUTS {keys: [entry], pad: [entry]}, entry {plus, minus, sign, hold: [names]}.
 * What they do: a continuous setting is driven while they are held (an entry per axis, in the order of its axes); a button calls an
 * action (longpress: held 1 s; confirm: pressed twice), switches a bool, steps a number by its step (plus / minus) and goes through
 * the choices of a text. Everything a key or a control does can be done on the screen: they are additions.
 * While CMD is on, bound keys drive from anywhere on the page but a text field, and the page's own shortcuts on them give way
 * (the event stops here); C and Esc stay the page's, and so do keys with Ctrl, Alt or Meta. The controller is read by the update
 * loop (Gamepad API). Everything is released when the window loses the focus or is hidden.
 */
const _inputs_PAD_BUTTONS = ["a", "b", "x", "y", "lb", "rb", "lt", "rt", "back", "start", "ls", "rs", "up", "down", "left", "right", "home"]; // Index = button of the standard layout
const _inputs_PAD_AXES = ["ls.x", "ls.y", "rs.x", "rs.y"]; // Index = axis of the standard layout (down and right are +)
const _inputs_CODE = /^(Key[A-Z]|Digit[0-9]|Numpad([0-9]|Add|Subtract|Multiply|Divide|Decimal|Enter)|F([1-9]|1[0-9]|2[0-4])|Arrow(Up|Down|Left|Right)|Space|Enter|Tab|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Backquote|Minus|Equal|BracketLeft|BracketRight|Backslash|IntlBackslash|Semicolon|Quote|Comma|Period|Slash|ShiftLeft|ShiftRight)$/;
const _inputs_US = { Backquote: "`", Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Backslash: "\\", IntlBackslash: "<", Semicolon: ";",
    Quote: "'", Comma: ",", Period: ".", Slash: "/", ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→", Space: "Space", Enter: "Enter", Tab: "Tab",
    Backspace: "⌫", Delete: "Del", Insert: "Ins", Home: "Home", End: "End", PageUp: "PgUp", PageDown: "PgDn", ShiftLeft: "Shift", ShiftRight: "Shift" };
const _inputs_DEADZONE = 0.12;   // Of a stick, rescaled after it
const _inputs_PRESSED = 0.5;     // A button (a trigger) is pressed past this
const _inputs_LONGPRESS_MS = 1000;
const _inputs_CONFIRM_MS = 3000; // A confirm action waits that long for its second press
const _inputs_REPEAT_MS = [400, 120]; // A control held on a step repeats after, then every

let _inputs_keys = new Map();     // event.code held -> [the names it matched: a code or a character]
let _inputs_learned = new Map();  // event.code -> what it typed (labels, when the browser does not tell the layout)
let _inputs_layout = undefined;   // event.code -> character, from navigator.keyboard.getLayoutMap() (Chromium)
let _inputs_pad = undefined;      // {id, buttons: [0..1], axes: [-1..1]} of the controller used, or undefined
let _inputs_padWas = new Set();   // Controls pressed at the previous read
let _inputs_driving = new Set();  // Ids of the continuous settings these inputs hold
let _inputs_presses = new Map();  // "telem id|source|entry" -> {at, fired, repeatAt}: buttons held (longpress, repeats)
let _inputs_armed = new Map();    // telem id -> until (ms): a confirm action pressed once
let _inputs_blocked = new Map();  // "telem id|source|entry" -> until (ms): pressed while its hold was not held (views say so for a while)
const _inputs_BLOCKED_MS = 1500;
let _inputs_gamepads = () => (typeof navigator !== "undefined" && typeof navigator.getGamepads === "function") ? navigator.getGamepads() : [];
let _inputs_focused = () => typeof document === "undefined" || typeof document.hasFocus !== "function" || document.hasFocus();

TELEPLOT.commands.inputs = {
    PAD_BUTTONS: _inputs_PAD_BUTTONS,
    PAD_AXES: _inputs_PAD_AXES,
    padIndex: undefined, // The controller to use (index of navigator.getGamepads()), undefined: the first of the standard layout
};
const _inputs = TELEPLOT.commands.inputs;

// ---------------------------------------------------------------------------------------------------------- what the device says

_inputs.isCode = (name) => _inputs_CODE.test(name);
const _inputs_unescape = (text) => String(text).replace(/%([0-9A-Fa-f]{2})/g, (match, hex) => String.fromCharCode(parseInt(hex, 16)));

// Reads the text of "keys=" or "pad=" (escaped as in a line): the entries, or undefined when empty. Throws what is wrong.
_inputs.parse = function(source, raw) {
    if(raw === undefined || String(raw).trim() === "") return undefined;
    let name = (text, where) => {
        let value = _inputs_unescape(text).trim();
        if(source === "pad") {
            if(!_inputs_PAD_BUTTONS.includes(value) && !_inputs_PAD_AXES.includes(value)) throw new Error("pad: " + value + "? " + _inputs_PAD_BUTTONS.join(", ") + ", " + _inputs_PAD_AXES.join(", "));
            if(where === "hold" && !_inputs_PAD_BUTTONS.includes(value)) throw new Error("pad: hold a button, not an axis (" + value + ")");
            return value;
        }
        if(value === "Escape" || value === "KeyC" || value.toLowerCase() === "c") throw new Error("keys: C and Esc stay the page's");
        if(!_inputs.isCode(value) && [...value].length !== 1) throw new Error("keys: " + value + "? a character (a, +) or a key name (KeyW, ArrowUp, Space)");
        return value;
    };
    return String(raw).split(",").map((text) => {
        let parts = text.split("&");
        let body = parts.pop(), hold = parts.map((h) => name(h, "hold"));
        let sign = 1;
        if(source === "pad" && body.trim().startsWith("-")) { sign = -1; body = body.trim().substring(1); }
        let [plus, minus, extra] = body.split(":");
        if(extra !== undefined) throw new Error(source + ": plus:minus, not more");
        let entry = { plus: name(plus), sign, hold };
        if(minus !== undefined) {
            entry.minus = name(minus);
            if(sign < 0) throw new Error("pad: - turns one axis over, not a pair");
        }
        return entry;
    });
}

// The bindings of a telemetry: {keys, pad} (either may be undefined), or undefined
_inputs.of = (telem) => (telem && telem.getAttribute(TELEPLOT.protocol.TELEM_ATTR_INPUTS)) || undefined;

// The telemetries that have bindings, in the order of the store
_inputs.telemetries = function() {
    let list = [];
    for(let id in TELEPLOT.datastore.telemetries) {
        let telem = TELEPLOT.datastore.telemetries[id];
        if(_inputs.of(telem) && TELEPLOT.commands.declaration(telem)) list.push(telem);
    }
    return list;
}

// The axes an entry of a continuous setting drives, in order ("value" for a number)
_inputs.axesOf = function(declaration) {
    if(declaration.type === "pose2d") return declaration.axes && declaration.axes.length ? TELEPLOT.protocol.WRITE_AXES.filter((a) => declaration.axes.includes(a)) : ["x", "y", "yaw"];
    if(declaration.type === "xy") { let axes = declaration.axes ? declaration.axes.filter((a) => a !== "yaw") : []; return axes.length ? axes : ["x", "y"]; }
    return ["value"];
}

// ---------------------------------------------------------------------------------------------------------- names shown

// The character a key types on this keyboard, when the browser told or it was pressed once; undefined otherwise
const _inputs_typed = (code) => (_inputs_layout && _inputs_layout.get(code)) || _inputs_learned.get(code);

// What is written on a key (a code of event.code): this keyboard's own cap when known, else its US name
_inputs.labelOfCode = function(code) {
    if(/^Arrow|^Space$|^Enter$|^Tab$|^Backspace$|^Delete$|^Insert$|^Home$|^End$|^Page|^Shift/.test(code)) return _inputs_US[code];
    let typed = _inputs_typed(code);
    if(typed) return typed.length === 1 ? typed.toUpperCase() : typed;
    let match = /^Key([A-Z])$|^Digit([0-9])$|^Numpad(.*)$|^(F\d+)$/.exec(code);
    if(match) return match[1] || match[2] || match[4] || ("Num " + ({ Add: "+", Subtract: "-", Multiply: "*", Divide: "/", Decimal: ".", Enter: "⏎" }[match[3]] || match[3]));
    return _inputs_US[code] || code;
}

// The key of a name on this keyboard (event.code), undefined when not known (yet)
_inputs.codeOf = function(name) {
    if(_inputs.isCode(name)) return name;
    let ch = String(name).toLowerCase();
    if(_inputs_layout) for(let [code, typed] of _inputs_layout) if(String(typed).toLowerCase() === ch) return code;
    for(let [code, typed] of _inputs_learned) if(String(typed).toLowerCase() === ch) return code;
    return undefined;
}

_inputs.keyLabel = (name) => _inputs.isCode(name) ? _inputs.labelOfCode(name) : (String(name).length === 1 ? String(name).toUpperCase() : String(name));

const _inputs_PAD_NAMES = { a: "A", b: "B", x: "X", y: "Y", lb: "LB", rb: "RB", lt: "LT", rt: "RT", back: "Back", start: "Start", ls: "L", rs: "R", up: "▲", down: "▼", left: "◀", right: "▶", home: "Home",
    "ls.x": "L", "ls.y": "L", "rs.x": "R", "rs.y": "R" };
const _inputs_PAD_TIPS = { a: "button A", b: "button B", x: "button X", y: "button Y", lb: "left bumper", rb: "right bumper", lt: "left trigger", rt: "right trigger",
    back: "Back", start: "Start", ls: "left stick pressed", rs: "right stick pressed", up: "pad up", down: "pad down", left: "pad left", right: "pad right", home: "Home",
    "ls.x": "left stick, sideways", "ls.y": "left stick, up and down", "rs.x": "right stick, sideways", "rs.y": "right stick, up and down" };
_inputs.padKind = (control) => _inputs_PAD_AXES.includes(control) || control === "ls" || control === "rs" ? "stick"
    : ["a", "b", "x", "y"].includes(control) ? "face" : ["lb", "rb"].includes(control) ? "bumper" : ["lt", "rt"].includes(control) ? "trigger"
    : ["up", "down", "left", "right"].includes(control) ? "dpad" : "menu";
_inputs.padLabel = (control) => _inputs_PAD_NAMES[control] || control;
_inputs.padTip = (control) => "Controller: " + (_inputs_PAD_TIPS[control] || control);

// ---------------------------------------------------------------------------------------------------------- what is held

const _inputs_keyHeld = (name) => { for(let names of _inputs_keys.values()) if(names.includes(name)) return true; return false; };

// The value of a control of the controller: a button 0..1, an axis -1..1 (up and left are -), 0 without a controller
function _inputs_padValue(control) {
    if(!_inputs_pad) return 0;
    let axis = _inputs_PAD_AXES.indexOf(control);
    if(axis >= 0) {
        let v = Number(_inputs_pad.axes[axis]) || 0;
        return Math.abs(v) < _inputs_DEADZONE ? 0 : Math.sign(v) * (Math.abs(v) - _inputs_DEADZONE) / (1 - _inputs_DEADZONE);
    }
    return Number(_inputs_pad.buttons[_inputs_PAD_BUTTONS.indexOf(control)]) || 0;
}
const _inputs_padHeld = (control) => _inputs_PAD_AXES.includes(control) ? _inputs_padValue(control) !== 0 : _inputs_padValue(control) > _inputs_PRESSED;

const _inputs_held = (source, name) => source === "keys" ? _inputs_keyHeld(name) : _inputs_padHeld(name);
const _inputs_value = (source, name) => source === "keys" ? (_inputs_keyHeld(name) ? 1 : 0) : _inputs_padValue(name);
const _inputs_enabled = (source, entry) => entry.hold.every((h) => _inputs_held(source, h));
const _inputs_active = (source, entry) => _inputs_held(source, entry.plus) || (entry.minus !== undefined && _inputs_held(source, entry.minus));

// Entries pressed while their hold is not held do nothing: remembered a moment, so that views can say what to hold
function _inputs_markBlocked(now) {
    if(!TELEPLOT.state.commands) return;
    for(let telem of _inputs.telemetries()) {
        let inputs = _inputs.of(telem);
        for(let source of ["keys", "pad"]) (inputs[source] || []).forEach((entry, i) => {
            if(entry.hold.length && _inputs_active(source, entry) && !_inputs_enabled(source, entry)) _inputs_blocked.set(telem.id + "|" + source + "|" + i, now + _inputs_BLOCKED_MS);
        });
    }
    for(let [key, until] of _inputs_blocked) if(until <= now) _inputs_blocked.delete(key);
}

// What an entry gives, -1..1 (0 while its hold is not held)
function _inputs_entryValue(source, entry) {
    if(!_inputs_enabled(source, entry)) return 0;
    let v = _inputs_value(source, entry.plus) - (entry.minus !== undefined ? _inputs_value(source, entry.minus) : 0); // (an axis as the controller gives it: up and left are -)
    return Math.max(-1, Math.min(1, entry.sign * v));
}

// The controller in use: {id, index} or undefined
_inputs.gamepad = () => _inputs_pad ? { id: _inputs_pad.id, index: _inputs_pad.index } : undefined;
_inputs.isKeyHeld = (name) => _inputs_keyHeld(name);
_inputs.isPadHeld = (control) => _inputs_padHeld(control);

// ---------------------------------------------------------------------------------------------------------- what they do

const _inputs_group = () => TELEPLOT.view && TELEPLOT.view.chosenGroup;
const _inputs_can = (telem) => TELEPLOT.commands.whyNotIn(telem, _inputs_group()) === "";

// The value a continuous setting is driven with now (of its type, scaled on its range), or undefined when nothing of it is held
_inputs.drivenValue = function(telem) {
    let inputs = _inputs.of(telem), declaration = TELEPLOT.commands.declaration(telem);
    if(!inputs || !declaration) return undefined;
    let axes = _inputs.axesOf(declaration), n = axes.map(() => 0), engaged = false;
    for(let source of ["keys", "pad"]) {
        (inputs[source] || []).forEach((entry, i) => {
            if(i >= axes.length) return;
            let v = _inputs_entryValue(source, entry);
            if(v !== 0 || (source === "keys" && _inputs_enabled(source, entry) && (_inputs_keyHeld(entry.plus) || (entry.minus !== undefined && _inputs_keyHeld(entry.minus))))) engaged = true;
            n[i] = Math.max(-1, Math.min(1, n[i] + v));
        });
    }
    if(!engaged) return undefined;
    let range = telem.getRange();
    let scale = (v) => { let max = range && range.max !== undefined ? range.max : 1, min = range && range.min !== undefined ? range.min : -1; return Math.round((v >= 0 ? v * max : -v * min) * 1000) / 1000 + 0; };
    if(declaration.type === "number") return scale(n[0]);
    let value = declaration.type === "xy" ? [0, 0] : [0, 0, 0];
    axes.forEach((axis, i) => { value[{ x: 0, y: 1, yaw: 2 }[axis]] = scale(n[i]); });
    return value;
}

// Drives or releases the continuous settings from what is held
function _inputs_drive() {
    const C = TELEPLOT.commands;
    for(let telem of _inputs.telemetries()) {
        if(!C.isContinuous(telem)) continue;
        let value = TELEPLOT.state.commands && _inputs_can(telem) ? _inputs.drivenValue(telem) : undefined;
        if(value !== undefined) {
            if(C.hold(telem, () => { let v = _inputs.drivenValue(telem); return v !== undefined ? v : C.restValue(telem); }) === "") _inputs_driving.add(telem.id);
        }
        else if(_inputs_driving.has(telem.id)) {
            _inputs_driving.delete(telem.id);
            C.release(telem);
        }
    }
}
_inputs.isDriving = (telem) => !!telem && _inputs_driving.has(telem.id);

// A confirm action pressed once, waiting for its second press: true until then
_inputs.isArmed = (telem, now = Date.now()) => !!telem && (_inputs_armed.get(telem.id) || 0) > now;

// A button of a command was pressed (repeat: held, again). step: +1 (plus) or -1 (minus).
function _inputs_press(telem, step, repeat, now) {
    const C = TELEPLOT.commands;
    let declaration = C.declaration(telem);
    if(!declaration || C.isContinuous(telem)) return;
    if(declaration.kind === "action") {
        if(repeat) return;
        if(declaration.longpress) return; // (called by the update loop once held long enough)
        if(declaration.confirm && !_inputs.isArmed(telem, now)) { _inputs_armed.set(telem.id, now + _inputs_CONFIRM_MS); return; }
        _inputs_armed.delete(telem.id);
        _inputs_call(telem);
        return;
    }
    let request = C.request(telem), reported = C.reported(telem);
    let current = request && request.status === "pending" ? request.target : (reported ? reported.value : undefined);
    if(declaration.type === "bool") { if(!repeat) C.write(telem, Number(current) ? 0 : 1); return; }
    if(declaration.choices && declaration.choices.length) {
        let list = declaration.choices, at = list.indexOf(String(current));
        C.write(telem, list[((at < 0 ? (step > 0 ? -1 : 0) : at) + step + list.length) % list.length]);
        return;
    }
    if(declaration.type === "number") {
        let range = telem.getRange() || {}, by = declaration.step > 0 ? declaration.step : 1;
        let base = Number.isFinite(Number(current)) && current !== undefined ? Number(current) : (range.min !== undefined ? range.min : 0);
        let value = Math.round((base + step * by) / by) * by;
        if(range.min !== undefined) value = Math.max(range.min, value);
        if(range.max !== undefined) value = Math.min(range.max, value);
        C.write(telem, Math.round(value * 1e9) / 1e9);
    }
}

// An action called from a key: its arguments are their defaults (the call is not made when one is required and has none)
function _inputs_call(telem) {
    let inputs = {};
    for(let arg of TELEPLOT.commands.args(telem)) if(arg.default !== undefined) inputs[arg.name] = arg.default;
    TELEPLOT.commands.call(telem, inputs);
}

// Can a key or a control be a button of this command (not an axis of a continuous setting)?
_inputs.callable = function(telem) {
    let declaration = TELEPLOT.commands.declaration(telem);
    if(!declaration || TELEPLOT.commands.isContinuous(telem)) return false;
    if(declaration.kind === "action") return TELEPLOT.commands.args(telem).every((a) => a.optional || a.default !== undefined);
    return declaration.type === "bool" || declaration.type === "number" || (declaration.choices && declaration.choices.length > 0);
}

// The entries of a telemetry a name pressed in a source matches: [{entry, step}]
function _inputs_matches(telem, source, matches) {
    let inputs = _inputs.of(telem), out = [];
    if(!inputs || !inputs[source]) return out;
    for(let entry of inputs[source]) {
        if(matches(entry.plus)) out.push({ entry, step: 1 });
        else if(entry.minus !== undefined && matches(entry.minus)) out.push({ entry, step: -1 });
    }
    return out;
}

const _inputs_isEditable = (target) => !!target && (target.isContentEditable || (typeof target.tagName === "string" && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName.toUpperCase())));
const _inputs_keyMatches = (event) => (name) => _inputs.isCode(name) ? name === event.code : typeof event.key === "string" && event.key.toLowerCase() === name.toLowerCase();

// A key went down: true when it is taken (bound to a command while CMD is on: the page does nothing else with it)
_inputs.__keyDown = function(event, now = Date.now()) {
    if(typeof event.key === "string" && event.key.length === 1 && event.code) _inputs_learned.set(event.code, event.key);
    if(!TELEPLOT.state.commands || event.ctrlKey || event.metaKey || event.altKey || _inputs_isEditable(event.target)) return false;
    if(event.key === "Escape" || event.key === "c" || event.key === "C") return false;
    let matches = _inputs_keyMatches(event), names = [], found = [];
    for(let telem of _inputs.telemetries()) {
        let entries = _inputs_matches(telem, "keys", matches);
        for(let { entry, step } of entries) { names.push(step > 0 ? entry.plus : entry.minus); found.push({ telem, entry, step }); }
        for(let entry of (_inputs.of(telem).keys || [])) for(let h of entry.hold) if(matches(h)) names.push(h);
    }
    if(!names.length) return false;
    let repeat = event.repeat === true || _inputs_keys.has(event.code);
    if(!repeat) _inputs_keys.set(event.code, names);
    for(let { telem, entry, step } of found) {
        if(!_inputs_enabled("keys", entry) || !_inputs_can(telem)) continue;
        if(_inputs.callable(telem)) {
            if(!repeat) _inputs_presses.set(telem.id + "|keys|" + (step > 0 ? entry.plus : entry.minus), { telem, at: now, fired: false });
            let declaration = TELEPLOT.commands.declaration(telem);
            if(!repeat || (declaration.kind === "setting" && declaration.type !== "bool")) _inputs_press(telem, step, repeat, now); // (the keyboard repeats steps by itself)
        }
    }
    _inputs_markBlocked(now);
    _inputs_drive();
    return true;
}

// A key went up: true when it was one of ours
_inputs.__keyUp = function(event) {
    let names = _inputs_keys.get(event.code);
    if(!names) return false;
    _inputs_keys.delete(event.code);
    for(let key of [..._inputs_presses.keys()]) if(key.includes("|keys|") && names.includes(key.split("|keys|")[1]) && !_inputs_keyHeld(key.split("|keys|")[1])) _inputs_presses.delete(key);
    _inputs_drive();
    return true;
}

// Lets go of everything (the window lost the focus, the page is hidden, CMD went off)
_inputs.releaseAll = function() {
    _inputs_keys.clear();
    _inputs_presses.clear();
    _inputs_padWas = new Set();
    _inputs_pad = undefined;
    _inputs_drive();
}

// Reads the controller (once per update)
function _inputs_readPad() {
    let pads = [];
    try { pads = Array.from(_inputs_gamepads() || []).filter((p) => p && p.connected !== false); } catch(e) { pads = []; }
    let pad = _inputs.padIndex !== undefined ? pads.find((p) => p.index === _inputs.padIndex) : (pads.find((p) => p.mapping === "standard") || pads[0]);
    if(!pad || !_inputs_focused()) { _inputs_pad = undefined; return; }
    _inputs_pad = { id: pad.id, index: pad.index, buttons: Array.from(pad.buttons || []).map((b) => typeof b === "number" ? b : (b.value !== undefined ? b.value : (b.pressed ? 1 : 0))), axes: Array.from(pad.axes || []) };
}

// The update loop: the controller, held buttons (longpress, repeats), confirms that expired
_inputs.__update = function(now = Date.now()) {
    const C = TELEPLOT.commands;
    let telemetries = _inputs.telemetries();
    if(!telemetries.length) { if(_inputs_driving.size) _inputs.releaseAll(); return; }
    _inputs_readPad();
    let pressed = new Set();
    if(_inputs_pad) for(let control of _inputs_PAD_BUTTONS) if(_inputs_padHeld(control)) pressed.add(control);
    for(let telem of telemetries) {
        let inputs = _inputs.of(telem);
        // Buttons of the controller: pressed now and not before
        for(let entry of (inputs.pad || [])) {
            for(let [name, step] of [[entry.plus, 1], [entry.minus, -1]]) {
                if(name === undefined || _inputs_PAD_AXES.includes(name)) continue;
                let key = telem.id + "|pad|" + name;
                if(!pressed.has(name) || !_inputs_enabled("pad", entry)) { _inputs_presses.delete(key); continue; }
                if(_inputs_padWas.has(name) && _inputs_presses.has(key)) continue;
                if(!TELEPLOT.state.commands) { if(!_inputs_padWas.has(name)) C.blockedWhileOff(telem); continue; }
                if(!_inputs.callable(telem) || !_inputs_can(telem)) continue;
                _inputs_presses.set(key, { telem, at: now, fired: false, repeatAt: now + _inputs_REPEAT_MS[0], step });
                _inputs_press(telem, step, false, now);
            }
        }
        // A continuous setting touched while commands are off: said once per touch
        if(!TELEPLOT.state.commands && C.isContinuous(telem) && (inputs.pad || []).some((e) => _inputs_entryValue("pad", e) !== 0)) {
            if(!_inputs_padWas.has("axis:" + telem.id)) C.blockedWhileOff(telem);
            pressed.add("axis:" + telem.id);
        }
    }
    // Held buttons: an action with longpress once held long enough, a step of the controller repeats
    for(let [key, press] of _inputs_presses) {
        let declaration = C.declaration(press.telem);
        if(!declaration) { _inputs_presses.delete(key); continue; }
        if(declaration.kind === "action" && declaration.longpress && !press.fired && now - press.at >= _inputs_LONGPRESS_MS) {
            press.fired = true;
            if(_inputs_can(press.telem)) _inputs_call(press.telem);
        }
        if(press.repeatAt !== undefined && now >= press.repeatAt && declaration.kind === "setting" && declaration.type !== "bool") {
            press.repeatAt = now + _inputs_REPEAT_MS[1];
            _inputs_press(press.telem, press.step, true, now);
        }
    }
    for(let [id, until] of _inputs_armed) if(until <= now) _inputs_armed.delete(id);
    _inputs_padWas = pressed;
    _inputs_markBlocked(now);
    _inputs_drive();
}

// How long a longpress action has been held by a key or a control, 0 to 1 (0: not held)
_inputs.pressProgress = function(telem, now = Date.now()) {
    let best = 0;
    for(let press of _inputs_presses.values()) if(press.telem === telem && !press.fired) best = Math.max(best, Math.min(1, (now - press.at) / _inputs_LONGPRESS_MS));
    return best;
}

// ---------------------------------------------------------------------------------------------------------- what views show

/*
 * The bindings of a telemetry as glyphs, for a view to draw next to its controls: undefined when it has none, else
 * {keys: [{plus, minus, hold, axis}], pad: [...], callable, continuous} where plus / minus / hold are glyphs
 * {kind ("key", "stick", "face", "bumper", "trigger", "dpad", "menu"), name, label, tip, held} (minus undefined for a single one)
 * and axis the axis of a continuous setting the entry drives ("x", "y", "yaw", "value"). analog: an axis of a stick (one name).
 * An entry pressed without its hold (and for a moment after): blocked, its glyphs held then "blocked", its holds "needed", and
 * needs: the holds to press (glyphs, once each), so that a view says what to hold.
 */
_inputs.hints = function(telem) {
    let inputs = _inputs.of(telem), declaration = TELEPLOT.commands.declaration(telem);
    if(!inputs || !declaration) return undefined;
    let continuous = TELEPLOT.commands.isContinuous(telem), axes = continuous ? _inputs.axesOf(declaration) : [];
    let glyph = (source, name, direction) => source === "keys"
        ? { kind: "key", name, label: _inputs.keyLabel(name), tip: "Key " + _inputs.keyLabel(name) + (_inputs.isCode(name) ? "" : " (the key that types " + name + ")"), held: _inputs_keyHeld(name) }
        : { kind: _inputs.padKind(name), name, label: _inputs.padLabel(name) + (_inputs_PAD_AXES.includes(name) ? (name.endsWith(".x") ? " ↔" : " ↕") : ""), tip: _inputs.padTip(name), held: _inputs_padHeld(name) };
    let out = { callable: _inputs.callable(telem), continuous, needs: [] }, now = Date.now();
    for(let source of ["keys", "pad"]) {
        if(!inputs[source]) continue;
        out[source] = inputs[source].map((entry, i) => {
            let blocked = (_inputs_blocked.get(telem.id + "|" + source + "|" + i) || 0) > now;
            let mark = (g) => { if(blocked && g.held) g.blocked = true; return g; };
            let hold = entry.hold.map((h) => { let g = glyph(source, h); if(blocked && !g.held) g.needed = true; return g; });
            if(blocked) for(let g of hold) if(g.needed && !out.needs.some((n) => n.kind === g.kind && n.name === g.name)) out.needs.push(g);
            return { plus: mark(glyph(source, entry.plus)), minus: entry.minus !== undefined ? mark(glyph(source, entry.minus)) : undefined,
                hold, axis: axes[i], analog: source === "pad" && _inputs_PAD_AXES.includes(entry.plus) && entry.minus === undefined, sign: entry.sign, blocked };
        }).filter((e) => !continuous || e.axis !== undefined);
    }
    return out;
}

// Every binding, for a summary (the CMD button of the webapp): [{telem, name, title, kind, hints}]
_inputs.list = function() {
    return _inputs.telemetries().map((telem) => {
        let declaration = TELEPLOT.commands.declaration(telem);
        return { telem, name: telem.getAttribute(TELEPLOT.protocol.TELEM_ATTR_NAME) || String(telem.id), title: telem.getAttribute(TELEPLOT.protocol.TELEM_ATTR_TITLE) || "",
            kind: declaration.kind, type: declaration.type, hints: _inputs.hints(telem) };
    });
}

// Glyphs in a Vue template: a list expression of glyphs
_inputs.glyphsHTML = (list) => `<span v-for="(g, gi) in ${list}" v-bind:key="gi" class="teleplot-js-input" v-bind:class="['teleplot-js-input-' + g.kind, {'teleplot-js-input-held': g.held && !g.blocked, 'teleplot-js-input-blocked': g.blocked, 'teleplot-js-input-needed': g.needed}]" v-bind:title="g.needed ? g.tip + ': hold it too' : g.blocked ? g.tip + ': does nothing without its hold' : g.tip">{{g.label}}</span>`;
// "Hold RB to drive": what a view writes when an input was pressed without its hold (needs: hints().needs)
_inputs.needsHTML = (needs, what) => `<span v-if="${needs} && ${needs}.length" class="teleplot-js-inputs teleplot-js-input-needs" role="status"><span>Hold</span>${_inputs.glyphsHTML(needs)}<span>${what}</span></span>`;

// For the tests
_inputs.__reset = function(gamepads, focused) {
    _inputs_keys = new Map(); _inputs_learned = new Map(); _inputs_pad = undefined; _inputs_padWas = new Set(); _inputs_driving = new Set(); _inputs_presses = new Map(); _inputs_armed = new Map();
    _inputs_layout = undefined; _inputs.padIndex = undefined; _inputs_blocked = new Map();
    if(gamepads) _inputs_gamepads = gamepads;
    if(focused) _inputs_focused = focused;
}
_inputs.__setLayout = (map) => { _inputs_layout = map; };

// The page listens to the keys before anything else (capture on the window): a bound key is not a shortcut while CMD is on
if(typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("keydown", (event) => { if(_inputs.__keyDown(event)) { event.preventDefault(); event.stopImmediatePropagation(); } }, true);
    window.addEventListener("keyup", (event) => { if(_inputs.__keyUp(event)) { event.preventDefault(); event.stopImmediatePropagation(); } }, true);
    window.addEventListener("blur", () => _inputs.releaseAll());
    if(typeof document !== "undefined" && typeof document.addEventListener === "function") document.addEventListener("visibilitychange", () => { if(document.hidden) _inputs.releaseAll(); });
    try {
        let keyboard = typeof navigator !== "undefined" ? navigator.keyboard : undefined;
        let read = () => keyboard.getLayoutMap().then((map) => { _inputs_layout = map; }).catch(() => {});
        if(keyboard && typeof keyboard.getLayoutMap === "function") { read(); if(typeof keyboard.addEventListener === "function") keyboard.addEventListener("layoutchange", read); }
    } catch(e) {}
}

// What the glyphs look like (keycaps and controls), in every view
if(typeof document !== "undefined" && document.head && typeof document.createElement === "function") {
    let elem = document.createElement("style");
    elem.textContent = `
        .teleplot-js-input { display: inline-flex; align-items: center; justify-content: center; box-sizing: border-box; min-width: 1.6em; height: 1.6em; padding: 0 0.35em;
            font: 600 0.72em/1 var(--teleplot-mono, monospace); color: var(--teleplot-muted); background: var(--teleplot-surface); border: 1px solid var(--teleplot-line);
            border-radius: 0.35em; box-shadow: 0 1px 0 var(--teleplot-line); white-space: nowrap; vertical-align: middle; user-select: none; flex: none; }
        .teleplot-js-input-stick, .teleplot-js-input-face { border-radius: 1em; min-width: 1.75em; }
        .teleplot-js-input-face { min-width: 1.6em; padding: 0; }
        .teleplot-js-input-bumper, .teleplot-js-input-trigger, .teleplot-js-input-menu { border-radius: 0.8em; font-size: 0.64em; }
        .teleplot-js-input-dpad { font-size: 0.6em; }
        .teleplot-js-input-held { background: var(--teleplot-primary); border-color: var(--teleplot-primary); color: #fff; box-shadow: 0 0 0 2px color-mix(in srgb, var(--teleplot-primary) 30%, transparent); }
        .teleplot-js-inputs { display: inline-flex; align-items: center; gap: 0.2em; flex-wrap: wrap; }
        /* Pressed without its hold: crossed, in the error color; the hold to press: amber, pulsing */
        .teleplot-js-input-blocked { color: var(--teleplot-error); border-color: var(--teleplot-error); border-style: dashed; background: color-mix(in srgb, var(--teleplot-error) 12%, var(--teleplot-surface));
            text-decoration: line-through; box-shadow: none; }
        .teleplot-js-input-needed { color: #fff; background: var(--teleplot-warn); border-color: var(--teleplot-warn); animation: teleplot-js-input-pulse 0.7s ease-in-out infinite alternate; }
        @keyframes teleplot-js-input-pulse { from { box-shadow: 0 0 0 0 color-mix(in srgb, var(--teleplot-warn) 60%, transparent); } to { box-shadow: 0 0 0 4px color-mix(in srgb, var(--teleplot-warn) 0%, transparent); } }
        @media (prefers-reduced-motion: reduce) { .teleplot-js-input-needed { animation: none; box-shadow: 0 0 0 2px color-mix(in srgb, var(--teleplot-warn) 45%, transparent); } }
        .teleplot-js-input-needs { color: var(--teleplot-warn); font-weight: 600; font-size: 0.8em; gap: 0.3em; }
        .teleplot-js-inputs-and { font-size: 0.65em; color: var(--teleplot-muted); }
    `;
    document.head.appendChild(elem);
}
