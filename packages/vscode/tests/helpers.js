// What the tests of the extension share: a fake serialport module, and the real webview/bridge.js run in a fake webview, wired to the
// real host core (src/host-core.js) and relay (packages/server/relay.js) through messages that are cloned and delivered later, as
// postMessage does. The library is the real one (packages/teleplot-js/tests/helpers/load.js).
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { makeTimers } = require("../../teleplot-js/tests/helpers/stubs");
const { loadTeleplot } = require("../../teleplot-js/tests/helpers/load");
const { createHostCore } = require("../src/host-core");
const { createRelay } = require("../../server/relay");

const BRIDGE = fs.readFileSync(path.join(__dirname, "..", "webview", "bridge.js"), "utf8");

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function until(condition, what, timeout = 3000) {
    for (const start = Date.now(); !condition();) {
        if (Date.now() - start > timeout) assert.fail("timeout waiting for " + what);
        await sleep(5);
    }
}

// serialport as the extension uses it: SerialPort.list(), new SerialPort({path, ...}) with open / write / drain / close and events.
// The test plugs and unplugs devices, feeds what they send and reads what was written.
function fakeSerialport() {
    const devices = new Map(); // path -> { entry, port (open), written: [] }
    class SerialPort {
        constructor(settings) { this.settings = settings; this.handlers = {}; this.isOpen = false; }
        static async list() { return Array.from(devices.values()).map((d) => Object.assign({}, d.entry)); }
        on(event, handler) { (this.handlers[event] = this.handlers[event] || []).push(handler); return this; }
        emit(event, ...args) { for (const handler of this.handlers[event] || []) handler(...args); }
        open(done) {
            const device = devices.get(this.settings.path);
            if (!device) return setImmediate(() => done(Object.assign(new Error("Error: No such file or directory, cannot open " + this.settings.path), { code: "ENOENT" })));
            if (device.port) return setImmediate(() => done(new Error("Error Resource temporarily unavailable Cannot lock port")));
            device.port = this;
            this.isOpen = true;
            setImmediate(() => done(null));
        }
        write(buffer) { devices.get(this.settings.path).written.push(Buffer.from(buffer).toString()); return true; }
        drain(done) { setImmediate(() => done(null)); }
        set(signals, done) { (devices.get(this.settings.path).signals = devices.get(this.settings.path).signals || []).push(signals); setImmediate(() => done(null)); }
        close(done) {
            const device = devices.get(this.settings.path);
            if (device && device.port === this) device.port = null;
            this.isOpen = false;
            setImmediate(() => { if (done) done(null); this.emit("close", null); });
        }
    }
    return {
        module: { SerialPort },
        devices,
        plug(entry) { devices.set(entry.path, { entry, port: null, written: [] }); },
        unplug(path) {
            const device = devices.get(path);
            devices.delete(path);
            if (device && device.port) { const port = device.port; port.isOpen = false; port.emit("close", Object.assign(new Error("Port is disconnected"), { disconnected: true })); }
        },
        feed(path, text) { const port = devices.get(path).port; port.emit("data", Buffer.from(text)); },
        written(path) { return devices.get(path).written; },
    };
}

// A fake webview running the real bridge. Returns { window, host (window.teleplotHost), timers (of the bridge), posted (what the
// bridge posted), deliver(message) (to the bridge), onPost }
function loadBridge(boot = {}, options = {}) {
    const listeners = [];
    const bodyClasses = new Set(options.theme ? [options.theme] : ["vscode-dark"]);
    const observers = [];
    const document = {
        documentElement: { dataset: {} },
        body: { classList: { contains: (name) => bodyClasses.has(name) } },
        addEventListener() {},
    };
    const window = {
        teleplotBoot: boot,
        addEventListener(type, listener) { if (type == "message") listeners.push(listener); },
    };
    const timers = makeTimers();
    const posted = [];
    const fake = { window, document, timers, posted, onPost: null, state: undefined };
    const api = {
        postMessage(message) {
            const copy = structuredClone(message);
            posted.push(copy);
            if (fake.onPost) setImmediate(() => fake.onPost(copy));
        },
        setState(state) { fake.state = state; },
        getState() { return fake.state; },
    };
    class MutationObserver {
        constructor(callback) { this.callback = callback; observers.push(this); }
        observe() {}
    }
    fake.setTheme = (name) => { bodyClasses.clear(); bodyClasses.add(name); for (const o of observers) o.callback([]); };
    fake.deliver = (message) => {
        const copy = structuredClone(message);
        setImmediate(() => { for (const listener of listeners) listener({ data: copy }); });
    };
    new Function("window", "document", "navigator", "acquireVsCodeApi", "MutationObserver", "setTimeout", "setInterval", "clearTimeout", "clearInterval", BRIDGE)(
        window, document, options.navigator || globalThis.navigator, () => api, MutationObserver, timers.setTimeout, timers.setInterval, timers.clearTimeout, timers.clearInterval);
    fake.host = window.teleplotHost;
    return fake;
}

// The library, the bridge and the host core wired together. options: relay (options of the relay), serialport (fake), storage
// (initial settings), choose (picks a port among devices), grants (initial)
async function startSession(options = {}) {
    const serial = options.serialport || fakeSerialport();
    const stored = { value: Object.assign({}, options.storage) };
    const grants = { value: (options.grants || []).slice() };
    const told = { taken: [], status: [], logs: [] };
    let bridge;
    const core = createHostCore({
        post: (message) => bridge.deliver(message),
        createRelay,
        relay: () => Object.assign({ udpPort: 0, udpHost: "127.0.0.1", cmdPort: 9, batch: 10 }, options.relay),
        log: (line) => told.logs.push(line),
        onPortTaken: (port) => told.taken.push(port),
        loadSerialport: options.noSerial ? () => { throw new Error("Cannot find module 'serialport'"); } : () => serial.module,
        choosePort: async (devices) => (options.choose || ((list) => list[0]))(devices),
        grants: { get: () => grants.value, set: (keys) => { grants.value = keys; } },
        storage: { get: () => stored.value, set: (value) => { stored.value = value; } },
        status: (state) => told.status.push(state),
        platform: options.platform || "linux",
    });
    const unhandled = [];
    bridge = loadBridge(Object.assign({ storage: stored.value, serial: core.serial.available, serialUnavailable: core.serial.unavailable, udpPort: 47269, test: true }, options.boot), options);
    bridge.onPost = (message) => { if (!core.receive(message)) unhandled.push(message); if (options.onUnhandled) options.onUnhandled(message, bridge); };
    const T = loadTeleplot();
    return {
        T, core, bridge, serial, stored, grants, told, unhandled,
        // The UDP port the relay listens on, once it does
        udpPort: () => core.udpPort,
        stop: async () => {
            await core.dispose();
            try { delete globalThis.navigator.serial; } catch (e) { /* (not set) */ }
        },
    };
}

module.exports = { sleep, until, fakeSerialport, loadBridge, startSession };
