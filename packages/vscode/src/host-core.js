// The extension's side of the bridge, without VS Code (so the tests run it with the real bridge, relay and library): the UDP relay
// of the server, serial ports, settings. panel.js adds what needs VS Code (dialogs, files, clipboard). Messages: doc/vscode.md.
const { createRelayPage } = require("./relay-page");
const { createSerialHost } = require("./serial-host");

// options:
//   post(message)            to the webview
//   createRelay(options)     relay.js of the server
//   relay                    its options (udpPort, cmdPort, readOnly...), read when it is created
//   log(line)
//   onPortTaken(udpPort)     the UDP port is used by another program (said once)
//   loadSerialport, choosePort(devices, filters), grants: see serial-host.js
//   storage                  { get(): {key: value}, set(object) } settings of the webapp
//   status(state)            what the page says for the status bar
function createHostCore(options) {
    const post = options.post;
    let relay = null, listening = null, udpPort = 0, page = null, attempts = 0, disposed = false, toldTaken = false;
    let markReady;
    const ready = new Promise((resolve) => { markReady = resolve; });

    const serial = createSerialHost({
        loadSerialport: options.loadSerialport, post, choosePort: options.choosePort, grants: options.grants, platform: options.platform,
    });

    function reply(id, work) {
        Promise.resolve().then(work).then(
            (result) => { if (id) post({ t: "reply", id, result: result === undefined ? null : result }); },
            (error) => { if (id) post({ t: "reply", id, error: { name: (error && error.name) || "Error", message: (error && error.message) || String(error) } }); });
    }

    // The relay: bound when the page first asks, then kept until the panel closes
    async function connectRelay() {
        dropPage();
        const attempt = ++attempts; // (a newer try replaces this one while it waits)
        if (!relay) {
            const created = options.createRelay(Object.assign({}, options.relay(), { log: options.log }));
            relay = created;
            listening = created.listen();
            try { udpPort = await listening; }
            catch (error) {
                if (relay === created) relay = null;
                if (attempt !== attempts || disposed) return;
                const port = options.relay().udpPort;
                const taken = error.code == "EADDRINUSE";
                post({ t: "ws.closed", reason: taken ? `UDP port ${port} is used by another program (a Teleplot server?)` : error.message });
                if (!taken) options.log(error.message);
                else if (!toldTaken) { toldTaken = true; options.onPortTaken(port); }
                return;
            }
        }
        else {
            try { await listening; } catch (e) { return; }
        }
        if (disposed || attempt !== attempts || !relay) return;
        page = createRelayPage(post);
        post({ t: "ws.open" });
        relay.addPage(page);
    }
    function dropPage() {
        if (!page) return;
        if (relay) relay.removePage(page);
        page.close();
        page = null;
    }

    // A message of the webview. Returns false when it is not one of these (panel.js handles it).
    function receive(message) {
        const t = message.t;
        if (t == "ready") markReady();
        else if (t == "ws.connect") connectRelay();
        else if (t == "ws.send") { if (relay && page) relay.receive(page, message.data); }
        else if (t == "ws.ack") { if (page) page.ack(message.seq); }
        else if (t == "ws.close") dropPage();
        else if (t.startsWith("serial.")) reply(message.id, () => serial.handle(message));
        else if (t == "store.set") {
            const stored = Object.assign({}, options.storage.get());
            if (message.value === null) delete stored[message.key];
            else stored[message.key] = String(message.value);
            options.storage.set(stored);
        }
        else if (t == "status") options.status(message);
        else return false;
        return true;
    }

    function dispose() {
        if (disposed) return Promise.resolve();
        disposed = true;
        dropPage();
        serial.dispose();
        const closing = relay ? relay.close() : Promise.resolve();
        relay = null;
        return closing;
    }

    return {
        receive, reply, dispose, ready, serial,
        get page() { return page; },
        get relay() { return relay; },
        get udpPort() { return relay ? udpPort : 0; }, // The UDP port it listens on (0: not yet)
    };
}

module.exports = { createHostCore };
