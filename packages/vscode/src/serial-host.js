// Serial ports for the webview: VS Code's webviews have no Web Serial, so the extension opens the ports (serialport) and the bridge
// (webview/bridge.js) gives the page a navigator.serial made of them. The library's serial connection (022-connectionSerial.js: console,
// baud rate, a device plugged again, commands) then works as in Chrome. See doc/vscode.md "Serial ports".
//
// Like Web Serial:
// - a port is an appearance of a device: unplugged, its handle is gone for good; plugged again, it is a new handle (the library
//   adopts it by its USB ids);
// - the page only sees the ports the user chose (a grant per device: USB ids and serial number, or the path without USB ids),
//   remembered by the extension; "connect" events are only told for them.
//
// Released for an upload (doc/vscode.md "Flashing a board"): a program that flashes a board needs its port, and fails when Teleplot
// reads it too ("port busy", or both read and the upload is "not in sync"). release(reason) closes every open port and tells the page
// why (serial.lost, name "AbortError": the library shows the message and does not take the device for gone); while any reason holds,
// no port is opened (the page is not told ports that appear). When the last reason ends, every port chosen before is announced again
// (serial.connect): the library reads again the ones it was reading, on the same connections. A manual release (the user's button:
// another program will flash) also ends when the user asks to read again, or when the device it closed comes back after it went away
// (the board was reset by the upload).
const POLL_MS = 1000; // Ports are listed this often while the page listens to them come and go

// options:
//   loadSerialport()        the serialport module (throws when it is not there: a VSIX without it)
//   post(message)           to the webview
//   choosePort(devices, filters)  asks the user: resolves with one of devices, or undefined
//   grants                  { get(): [keys], set([keys]) } where the choices are remembered
//   platform                process.platform
function createSerialHost(options) {
    const post = options.post;
    const platform = options.platform || process.platform;
    let serialport = null, unavailable = "";
    try { serialport = options.loadSerialport(); }
    catch (e) { unavailable = "Serial ports cannot be opened on this system (" + platform + "-" + process.arch + "): the extension has no serial driver for it (" + e.message.split("\n")[0] + ")."; }

    const devices = new Map(); // path -> device { handle, path, key, info, label, detail, port (open SerialPort) }
    const byHandle = new Map();
    let nextHandle = 1, timer = null, disposed = false;
    const releases = new Map(); // reason id -> { text, manual }
    const releasedKeys = new Set(), goneKeys = new Set(); // Devices a manual release closed / those of them that went away since

    function keyOf(info, entry) {
        return info.usbVendorId !== undefined ? `usb:${info.usbVendorId}:${info.usbProductId}:${entry.serialNumber || ""}` : `path:${entry.path}`;
    }
    const hex = (n) => n.toString(16).padStart(4, "0");
    // What the webview knows of a port
    function describe(device) {
        return { handle: device.handle, path: device.path, info: device.info };
    }
    const granted = (device) => options.grants.get().includes(device.key);

    // Lists the ports; tells the webview what appeared and went away (granted ones only, as Web Serial)
    async function refresh(tell = true) {
        let list = await serialport.SerialPort.list();
        // macOS lists /dev/tty.* (waits for the carrier when opened): the /dev/cu.* of the same device is what a program opens
        if (platform == "darwin") list = list.map((entry) => ({ ...entry, path: entry.path.replace(/^\/dev\/tty\./, "/dev/cu.") }));
        let seen = new Set(), cameBack = false;
        for (let entry of list) {
            seen.add(entry.path);
            if (devices.has(entry.path)) continue;
            let info = {};
            let vendor = parseInt(entry.vendorId, 16), product = parseInt(entry.productId, 16);
            if (Number.isFinite(vendor) && Number.isFinite(product)) info = { usbVendorId: vendor, usbProductId: product };
            let device = {
                handle: "p" + nextHandle++, path: entry.path, info, key: keyOf(info, entry), port: null,
                label: entry.path,
                detail: [entry.manufacturer, info.usbVendorId !== undefined ? `USB ${hex(info.usbVendorId)}:${hex(info.usbProductId)}` : "", entry.serialNumber ? "serial number " + entry.serialNumber : ""].filter(Boolean).join(" · "),
            };
            devices.set(device.path, device);
            byHandle.set(device.handle, device);
            if (goneKeys.has(device.key)) cameBack = true;
            if (tell && granted(device) && !releases.size) post({ t: "serial.connect", port: describe(device) });
        }
        for (let [path, device] of devices) {
            if (seen.has(path)) continue;
            devices.delete(path);
            byHandle.delete(device.handle);
            if (device.port) lost(device, "The device has been lost.");
            if (releasedKeys.has(device.key)) goneKeys.add(device.key);
            if (tell && granted(device)) post({ t: "serial.disconnect", handle: device.handle });
        }
        // A device a manual release closed went away and came back: the upload is over (it reset the board)
        if (cameBack) endManual();
        return Array.from(devices.values());
    }

    function lost(device, message, name = "NetworkError") {
        if (!device.port) return;
        device.port = null;
        post({ t: "serial.lost", handle: device.handle, message, name });
    }

    // ---- Releases for an upload
    // Closes every open port for this reason (id), and opens none until every reason ended. Returns the paths it closed.
    function release(id, text, manual = false) {
        releases.set(id, { text, manual });
        let closed = [];
        for (let device of devices.values()) {
            if (!device.port) continue;
            let port = device.port;
            lost(device, text, "AbortError");
            port.close(() => {});
            if (manual) releasedKeys.add(device.key);
            closed.push(device.path);
        }
        return closed;
    }
    // Ends a reason; when none is left, the ports chosen before are announced again (the page reads again those it was reading)
    function resume(id) {
        if (!releases.delete(id)) return Promise.resolve();
        return announceIfFree();
    }
    function endManual() {
        let ended = false;
        for (let [id, reason] of releases) if (reason.manual) { releases.delete(id); ended = true; }
        return ended ? announceIfFree() : Promise.resolve();
    }
    async function announceIfFree() {
        if (releases.size || disposed || !serialport) return;
        releasedKeys.clear();
        goneKeys.clear();
        let list = await refresh(false);
        if (releases.size) return; // (released again meanwhile)
        for (let device of list) if (granted(device)) post({ t: "serial.connect", port: describe(device) });
    }
    // Why ports cannot be opened now ("" = they can)
    function releasedFor() {
        let first = Array.from(releases.values())[0];
        return first ? first.text : "";
    }

    const failure = (name, message) => { let e = new Error(message); e.name = name; return e; };

    async function open(handle, settings = {}) {
        // The user asks to read a port again (Reconnect): that ends a manual release (the other ports read again too), not an upload
        // that runs
        if (releases.size) {
            let ended = false;
            for (let [id, reason] of releases) if (reason.manual) { releases.delete(id); ended = true; }
            if (releases.size) throw failure("AbortError", releasedFor());
            if (ended) await announceIfFree();
        }
        await refresh();
        let device = byHandle.get(handle);
        if (!device) throw failure("NetworkError", "The device has been lost.");
        if (device.port) throw failure("InvalidStateError", "The port is already open.");
        let port = new serialport.SerialPort({
            path: device.path, autoOpen: false,
            baudRate: Number(settings.baudRate) || 115200,
            dataBits: settings.dataBits || 8, stopBits: settings.stopBits || 1, parity: settings.parity || "none",
            rtscts: settings.flowControl == "hardware",
        });
        await new Promise((done, failed) => port.open((error) => error ? failed(error) : done()));
        if (byHandle.get(handle) !== device) { port.close(() => {}); throw failure("NetworkError", "The device has been lost."); }
        device.port = port;
        port.on("data", (chunk) => {
            if (device.port !== port) return;
            let bytes = new Uint8Array(chunk.byteLength);
            bytes.set(chunk);
            post({ t: "serial.data", handle, data: bytes });
        });
        // Closed without being asked: unplugged (serialport says "disconnected"), or a read error
        port.on("close", (error) => { if (device.port === port) lost(device, (error && error.message) || "The device has been lost."); });
        port.on("error", (error) => { if (device.port === port) lost(device, error.message); });
        return true;
    }

    function close(handle) {
        let device = byHandle.get(handle);
        let port = device && device.port;
        if (!port) return Promise.resolve(true);
        device.port = null;
        return new Promise((done) => port.close(() => done(true)));
    }

    function write(handle, data) {
        let device = byHandle.get(handle);
        if (!device || !device.port) return Promise.reject(failure("NetworkError", "The port is not open."));
        let port = device.port;
        return new Promise((done, failed) => {
            port.write(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
            port.drain((error) => error ? failed(failure("NetworkError", error.message)) : done(true));
        });
    }

    // Sets the control lines of an open port ({dtr, rts}: true, false, or undefined to leave one as it is)
    function signals(handle, values = {}) {
        let device = byHandle.get(handle);
        if (!device || !device.port) return Promise.reject(failure("InvalidStateError", "The port is not open."));
        let set = {};
        if (typeof values.dtr === "boolean") set.dtr = values.dtr;
        if (typeof values.rts === "boolean") set.rts = values.rts;
        let port = device.port;
        return new Promise((done, failed) => port.set(set, (error) => error ? failed(failure("NetworkError", error.message)) : done(true)));
    }

    // Lets the user choose a port (filters: [{usbVendorId, usbProductId}], as Web Serial). Granted from then on.
    async function request(filters = []) {
        let list = await refresh();
        if (filters.length) list = list.filter((d) => filters.some((f) => (f.usbVendorId === undefined || f.usbVendorId === d.info.usbVendorId) && (f.usbProductId === undefined || f.usbProductId === d.info.usbProductId)));
        let device = await options.choosePort(list, filters);
        if (!device || !byHandle.has(device.handle)) return null;
        let keys = options.grants.get();
        if (!keys.includes(device.key)) options.grants.set(keys.concat([device.key]));
        return describe(device);
    }

    async function grantedPorts() {
        return (await refresh()).filter(granted).map(describe);
    }

    function watch() {
        if (timer || disposed) return;
        refresh().catch(() => {});
        timer = setInterval(() => refresh().catch(() => {}), POLL_MS);
    }

    // A message of the webview: resolves with its answer
    async function handle(message) {
        if (!serialport) throw failure("NotSupportedError", unavailable);
        switch (message.t) {
            case "serial.request": return request(message.filters);
            case "serial.granted": return grantedPorts();
            case "serial.watch": watch(); return true;
            case "serial.open": return open(message.handle, message.options);
            case "serial.close": return close(message.handle);
            case "serial.write": return write(message.handle, message.data);
            case "serial.signals": return signals(message.handle, message.signals);
            case "serial.release": return release("manual", MANUAL_TEXT, true);
        }
        throw failure("NotSupportedError", "Unknown message " + message.t);
    }

    function dispose() {
        disposed = true;
        clearInterval(timer);
        timer = null;
        for (let device of devices.values()) if (device.port) { let port = device.port; device.port = null; port.close(() => {}); }
    }

    return { available: !!serialport, unavailable, handle, refresh, request, release, resume, releasedFor, dispose, devices, releases };
}

const MANUAL_TEXT = "Released for an upload: read again when the device comes back, or with Reconnect";

module.exports = { createSerialHost, POLL_MS, MANUAL_TEXT };
