// The webview side of the VS Code extension (doc/vscode.md). Loaded before the library and the webapp, it gives them what a browser
// tab would have and a webview does not, made of messages to the extension:
// - the connection to the relay of the extension, shaped like the WebSocket of a Teleplot server (021: options.socket)
// - navigator.serial, made of the ports the extension opens (022 works as with Web Serial)
// - window.teleplotHost for the webapp (host.js): saving and choosing files, settings kept by the extension, clipboard, theme
// Messages: doc/vscode.md "Bridge messages". Everything here also runs in the tests of packages/vscode with a fake window.
(function () {
    "use strict";
    const vscode = acquireVsCodeApi();
    const boot = window.teleplotBoot || {};
    const post = (message) => vscode.postMessage(message);
    vscode.setState({ teleplot: 2 }); // (a panel with a state comes back after a reload of the window: extension.js, its serializer)

    // ---- Requests answered by the extension: {t, id, ...} -> {t: "reply", id, result} or {t: "reply", id, error: {name, message}}
    const pending = new Map();
    let nextId = 1;
    function request(type, fields = {}) {
        const id = nextId++;
        return new Promise((resolve, reject) => {
            pending.set(id, { resolve, reject });
            post(Object.assign({ t: type, id }, fields));
        });
    }
    function failure(error) {
        const name = (error && error.name) || "Error", message = (error && error.message) || "Failed";
        try { return new DOMException(message, name); } catch (e) { return Object.assign(new Error(message), { name }); }
    }
    const bytesOf = (data) => data instanceof Uint8Array ? data : new Uint8Array(data);

    // ---- The relay, as a WebSocket: the library's ConnectionTeleplotServer is given this (one at a time: the latest try)
    let socket = null;
    let lastSeq = 0;
    class RelaySocket {
        constructor(url) {
            this.url = url;
            this.readyState = 0;
            this.binaryType = "blob";
            this.onopen = this.onmessage = this.onclose = this.onerror = null;
            if (socket && socket !== this) socket.__end("");
            socket = this;
            post({ t: "ws.connect" });
        }
        send(text) { if (this.readyState == 1) post({ t: "ws.send", data: String(text) }); }
        close() {
            if (this.readyState >= 2) return;
            post({ t: "ws.close" });
            this.__end("");
        }
        __end(reason) {
            if (this.readyState == 3) return;
            this.readyState = 3;
            if (socket === this) socket = null;
            if (this.onclose) this.onclose({ code: 1000, reason, wasClean: true });
        }
    }
    function onRelay(message) {
        if (!socket) return;
        if (message.t == "ws.open") {
            socket.readyState = 1;
            if (socket.onopen) socket.onopen({});
            return;
        }
        if (message.t == "ws.closed") return socket.__end(message.reason || "");
        if (socket.readyState != 1) return;
        if (message.t == "ws.text") socket.onmessage && socket.onmessage({ data: message.data });
        else if (message.t == "ws.binary") {
            const bytes = bytesOf(message.data);
            // The library wants an ArrayBuffer of exactly the message
            const buffer = bytes.byteOffset == 0 && bytes.byteLength == bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer;
            socket.onmessage && socket.onmessage({ data: buffer });
        }
        lastSeq = message.seq;
        scheduleAck();
    }
    // Read messages are acknowledged together, a few times per second at most: the extension sees what waits (relay-page.js)
    let ackTimer = 0;
    function scheduleAck() {
        if (ackTimer) return;
        ackTimer = setTimeout(() => { ackTimer = 0; post({ t: "ws.ack", seq: lastSeq }); }, 20);
    }

    // ---- navigator.serial: ports opened by the extension
    const ports = new Map(); // handle -> SerialPort of this page
    const listeners = { connect: [], disconnect: [] };
    let watching = false;
    class BridgePort {
        constructor(described) {
            this.handle = described.handle;
            this.path = described.path; // (not in Web Serial: the library names a port without USB ids by it)
            this.__info = described.info || {};
            this.readable = null;
            this.writable = null;
            this.__controller = null;
            this.__lost = false;
        }
        getInfo() { return Object.assign({}, this.__info); }
        async open(options = {}) {
            if (this.__lost) throw failure({ name: "NetworkError", message: "The device has been lost." });
            if (this.readable) throw failure({ name: "InvalidStateError", message: "The port is already open." });
            await request("serial.open", { handle: this.handle, options: { baudRate: options.baudRate, dataBits: options.dataBits, stopBits: options.stopBits, parity: options.parity, flowControl: options.flowControl } });
            const port = this;
            this.readable = new ReadableStream({
                start(controller) { port.__controller = controller; },
                cancel() { port.__controller = null; },
            });
            this.writable = new WritableStream({
                write(chunk) { return request("serial.write", { handle: port.handle, data: bytesOf(chunk) }).catch((e) => { throw failure(e); }); },
            });
        }
        async close() {
            const controller = this.__controller;
            this.__controller = null;
            this.readable = null;
            this.writable = null;
            if (controller) { try { controller.close(); } catch (e) { /* (cancelled or errored already) */ } }
            await request("serial.close", { handle: this.handle });
        }
        async forget() { await this.close(); }
        // The control lines (DTR, RTS): a reset of the board from the console
        async setSignals(signals = {}) {
            await request("serial.signals", { handle: this.handle, signals: { dtr: signals.dataTerminalReady, rts: signals.requestToSend } }).catch((e) => { throw failure(e); });
        }
        __data(bytes) { if (this.__controller) this.__controller.enqueue(bytesOf(bytes)); }
        // The port closed by itself: lost (NetworkError), or released for an upload (AbortError: the library shows the message)
        __lose(message, name) {
            const controller = this.__controller;
            this.__controller = null;
            if (controller) controller.error(failure({ name: name || "NetworkError", message: message || "The device has been lost." }));
        }
    }
    const portOf = (described) => {
        let port = ports.get(described.handle);
        if (!port) { port = new BridgePort(described); ports.set(described.handle, port); }
        return port;
    };
    const fire = (type, port) => { for (const listener of listeners[type].slice()) { try { listener({ type, target: port }); } catch (e) { console.error(e); } } };
    const serial = {
        async getPorts() { return (await request("serial.granted").catch(() => [])).map(portOf); },
        async requestPort(options = {}) {
            const described = await request("serial.request", { filters: options.filters || [] }).catch((e) => { throw failure(e); });
            if (!described) throw failure({ name: "NotFoundError", message: "No port selected by the user." });
            return portOf(described);
        },
        addEventListener(type, listener) {
            if (!listeners[type] || listeners[type].includes(listener)) return;
            listeners[type].push(listener);
            if (!watching) { watching = true; post({ t: "serial.watch", id: 0 }); } // (no answer needed)
        },
        removeEventListener(type, listener) {
            if (listeners[type]) listeners[type] = listeners[type].filter((l) => l !== listener);
        },
    };
    function onSerial(message) {
        if (message.t == "serial.data") { const port = ports.get(message.handle); if (port) port.__data(message.data); }
        else if (message.t == "serial.lost") { const port = ports.get(message.handle); if (port) port.__lose(message.message, message.name); }
        else if (message.t == "serial.connect") fire("connect", portOf(message.port));
        else if (message.t == "serial.disconnect") {
            const port = ports.get(message.handle);
            if (!port) return;
            port.__lost = true;
            ports.delete(message.handle);
            fire("disconnect", port);
        }
    }
    // The page's own navigator.serial, if the browser of VS Code has one, could not be used: replaced, or hidden when the
    // extension cannot open ports
    try { Object.defineProperty(navigator, "serial", { value: boot.serial ? serial : undefined, configurable: true }); }
    catch (e) { console.warn("Teleplot: navigator.serial could not be set", e); }

    // ---- Files
    async function bytesOfParts(parts, type) { return new Uint8Array(await new Blob(parts, { type }).arrayBuffer()); }
    const toFile = (file) => new File([bytesOf(file.data)], file.name, { type: file.type || "" });
    let openFiles = []; // Files the extension asked to open before the webapp was ready
    function giveFiles(files) {
        if (typeof window.teleplotHost.openFiles == "function") window.teleplotHost.openFiles(files);
        else openFiles.push(...files);
    }

    // ---- Settings kept by the extension (globalState): all of them came with the page, writes go back
    const stored = Object.assign({}, boot.storage);
    const storage = {
        getItem(key) { return Object.prototype.hasOwnProperty.call(stored, key) ? stored[key] : null; },
        setItem(key, value) { stored[key] = String(value); post({ t: "store.set", key: String(key), value: String(value) }); },
        removeItem(key) { delete stored[key]; post({ t: "store.set", key: String(key), value: null }); },
    };

    // ---- Theme: the one of VS Code (classes of <body>), followed when it changes
    function followTheme() {
        const body = document.body;
        if (!body) return;
        const apply = () => {
            const light = body.classList.contains("vscode-light") || body.classList.contains("vscode-high-contrast-light");
            document.documentElement.dataset.theme = light ? "light" : "dark";
        };
        apply();
        new MutationObserver(apply).observe(body, { attributes: true, attributeFilter: ["class"] });
    }
    if (document.body) followTheme(); else document.addEventListener("DOMContentLoaded", followTheme);

    // ---- What the webapp gets (host.js)
    let TP = null, relay = null;
    window.teleplotHost = {
        name: "VS Code",
        ownsTheme: true,
        serialUnavailable: boot.serial ? "" : (boot.serialUnavailable || "Serial ports cannot be opened here."),
        connect(tp) {
            TP = tp;
            relay = tp.connection.addConnectionTeleplotServer("vscode", boot.udpPort || 47269, {
                socket: (url) => new RelaySocket(url), name: "VS Code", relayedBy: "VS Code",
            });
            relay.udp.port = boot.udpPort || 47269;
            post({ t: "ready" });
        },
        saveFile(parts, name, type) {
            bytesOfParts(parts, type).then((data) => post({ t: "file.save", name, type: type || "", data }), (e) => console.error("Teleplot: the file could not be made", e));
        },
        chooseFiles(options = {}) {
            return request("file.choose", { multiple: !!options.multiple }).then((files) => (files || []).map(toFile));
        },
        storage() { return storage; },
        copyText(text) { post({ t: "clipboard", text: String(text) }); },
        // Closes the serial ports for an upload by another program (the Sources panel's button): read again when the device comes back
        // or on Reconnect (doc/vscode.md "Flashing a board")
        releaseSerial: boot.serial ? () => post({ t: "serial.release", id: 0 }) : null,
        openFiles: null, // set by the webapp (main.js) once it is ready
    };
    // The webapp sets openFiles when it is mounted: files that came before are given then
    let givenOpen = null;
    Object.defineProperty(window.teleplotHost, "openFiles", {
        get() { return givenOpen; },
        set(fn) {
            givenOpen = fn;
            if (typeof fn == "function" && openFiles.length) { const files = openFiles; openFiles = []; fn(files); }
        },
    });

    // ---- What the extension asks (commands of VS Code)
    async function onCommand(message) {
        if (!TP) return;
        switch (message.name) {
            case "record": TP.setReceiving(!TP.state.receiving, "user"); break;
            case "commands": TP.commands.setEnabled(!TP.state.commands); break;
            case "serial": { // a port chosen by the command "Read a serial port", at its baud rate
                TP.connection.addConnectionSerial(portOf(message.port), message.baudRate || 115200);
                break;
            }
            case "useServer": { // the UDP port is taken by a Teleplot server: read that server instead
                if (relay) relay.disconnect();
                if (!TP.connection.connections.some((c) => c.type == "teleplot-server" && c.address == message.address && c.port == message.port)) {
                    TP.connection.addConnectionTeleplotServer(message.address, message.port);
                }
                break;
            }
        }
    }

    // ---- Status for the status bar of VS Code: packets and lines per second, reception
    let lastCount = 0;
    setInterval(() => {
        if (!TP) return;
        let count = 0;
        for (const conn of TP.connection.connections) count += (conn.stats && conn.stats.messages) || 0;
        post({ t: "status", rate: Math.max(0, count - lastCount), receiving: !!TP.state.receiving, commands: !!TP.state.commands });
        lastCount = count;
    }, 1000);

    window.addEventListener("message", (event) => {
        const message = event.data;
        if (!message || typeof message.t != "string") return;
        if (message.t == "reply") {
            const waiting = pending.get(message.id);
            if (!waiting) return;
            pending.delete(message.id);
            if (message.error) waiting.reject(message.error);
            else waiting.resolve(message.result);
        }
        else if (message.t.startsWith("ws.")) onRelay(message);
        else if (message.t.startsWith("serial.")) onSerial(message);
        else if (message.t == "file.open") giveFiles((message.files || []).map(toFile));
        else if (message.t == "command") onCommand(message);
        else if (message.t == "probe" && boot.test) Promise.resolve().then(() => probe(message.what)).then((result) => post({ t: "probe", id: message.id, result }), (e) => post({ t: "probe", id: message.id, result: "failed: " + e }));
    });

    // For the tests of the extension only (boot.test): what the page holds, and what went wrong in it
    const errors = [];
    if (boot.test) {
        window.addEventListener("error", (event) => errors.push("error: " + (event.message || (event.target && (event.target.src || event.target.href)) || "?")), true);
        window.addEventListener("unhandledrejection", (event) => errors.push("rejection: " + (event.reason && (event.reason.stack || event.reason.message) || event.reason)));
        document.addEventListener("securitypolicyviolation", (event) => errors.push("csp: " + event.violatedDirective + " " + event.blockedURI));
        const consoleError = console.error;
        console.error = (...args) => { errors.push("console: " + args.map(String).join(" ")); consoleError.apply(console, args); };
    }
    function probe(what) {
        if (what == "errors") return errors.slice();
        if (!TP) return null;
        if (what == "telemetries") return Object.values(TP.datastore.telemetries).map((t) => t.getName()).sort();
        if (what == "connections") return TP.connection.connections.map((c) => ({ type: c.type, name: c.name, connected: !!c.connected, closeReason: c.closeReason || "" }));
        if (what == "theme") return document.documentElement.dataset.theme || "";
        if (what == "stats") return TP.connection.connections.map((c) => Object.assign({ receiving: TP.state.receiving }, c.stats));
        if (what == "sample") { // the robot sample, as its button on the welcome screen
            const root = document.querySelector("#app").__vue_app__._container._vnode.component.proxy;
            startSampleData(root.TP, root.ctx);
            return true;
        }
        if (what == "depth") { // the values of the first picture of a telemetry named e2e_depth, decoded as the views do
            const entry = TP.datastore.getTelemetry("e2e_depth").data[TP.protocol.SECTION_TYPE_TELEM_DATA_IMAGE];
            return TP.pictures.decodeAsync(entry, 0).then((decoded) => Array.from(decoded.values));
        }
        if (what == "save") { // what the Export panel does with an export: exportDownload (panel-export.js)
            exportDownload(TP.files.exportText({}).parts, "e2e.teleplot.txt", "text/plain");
            return true;
        }
        if (what == "choose") return window.teleplotHost.chooseFiles({ multiple: true }).then((files) => Promise.all(files.map(async (f) => f.name + ":" + (await f.text()))));
        if (what == "closePanels") { // (before a picture of the window)
            const root = document.querySelector("#app").__vue_app__._container._vnode.component.proxy;
            Object.assign(root.ctx, { exportOpen: false, helpOpen: false, sidePanel: "" });
            return true;
        }
        if (what == "views") return Array.from(document.querySelectorAll("canvas")).filter((c) => c.width > 0).length;
        if (what == "panels") { const app = document.querySelector("#app"); return app ? app.innerText.slice(0, 2000) : ""; }
        return null;
    }
})();
