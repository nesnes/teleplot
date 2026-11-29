// Relay of the Teleplot server: receives telemetry as UDP packets and gives it to pages in batches, sends the commands of the pages back
// to the device that sent the telemetry (UDP). It knows nothing of the web: main.js gives it its WebSocket pages, the VS Code extension
// (packages/vscode) its webview. Messages exchanged with the page: doc/server.md; commands: doc/telecmd.md
//
// A page is any object with:
//   send(data, { binary })  data: a text (JSON), or a Buffer when binary
//   readyState              1 when it can receive
//   bufferedAmount          bytes sent to it and not read yet (a page above maxBuffer loses packets instead)
const dgram = require('dgram');
const { performance } = require('perf_hooks');

const RELAY_DEFAULTS = {
    udpPort: 47269,       // Telemetry
    udpHost: "",          // Address it is received on ("" = every network interface)
    cmdPort: 47268,       // Commands of the pages are sent there...
    cmdHost: "127.0.0.1", // ...on this machine
    batch: 50,            // Packets are grouped and sent to the pages every "batch" ms (0 = each packet as it arrives)
    maxBuffer: 64,        // MB waiting to be sent to a page above which packets are dropped for it
    readOnly: false,      // Commands of the pages are refused
    rawCommands: true,    // The raw {cmd} messages of the pages are sent to cmdHost:cmdPort (false: a public server, doc/online.md)
};

// Commands that Teleplot V1 pages send to the server itself (its serial ports, which this server does not have): not for the device
const SERVER_COMMANDS = new Set(["listSerialPorts", "connectSerialPort", "disconnectSerialPort", "sendToSerial"]);

const BINARY_MARKER = 0x10; // First byte of a packet of the binary protocol (doc/binaryProtocol.md). Text cannot start with it.
// Several binary packets in one message are framed like a binary data file (doc/files.md): this header, then each packet after its length (uint32)
const FILE_MAGIC = Buffer.from([0x54, 0x50, 0x4C, 0x54, 0x0A, 0x01, 0x00, 0x00]);

const WARNING_INTERVAL = 5000; // ms between two warnings about the same thing

function describeListenError(error, what, port, argument) {
    if (error.code == "EADDRINUSE") return `Port ${port} (${what}) is already in use: is another Teleplot server running? Choose another one with ${argument}.`;
    if (error.code == "EACCES") return `Not allowed to use port ${port} (${what}). Choose another one with ${argument}.`;
    return `Cannot use port ${port} (${what}): ${error.message}`;
}

// A relay, not listening yet. options: see RELAY_DEFAULTS, and log (function called with each line to print).
// Returns { listen(), close(), addPage(page, extraHello), removePage(page), receive(page, text), pages, warn(key, text) }:
//   listen() resolves with the UDP port once it is bound, rejects with an Error whose message can be shown (and .code: "EADDRINUSE"...)
//   receive(page, text) is a message of a page (a command)
function createRelay(userOptions = {}) {
    const options = { ...RELAY_DEFAULTS, ...userOptions };
    const log = options.log || console.log;
    const maxBufferBytes = options.maxBuffer * 1024 * 1024;
    const pages = new Set();

    // The same warning is not repeated for a while (a page or a device can cause one per message)
    const lastWarnings = {};
    function warn(key, text) {
        let now = Date.now();
        if (now - (lastWarnings[key] || -Infinity) < WARNING_INTERVAL) return;
        lastWarnings[key] = now;
        log(text);
    }

    // ---- Pages
    // extra: more fields of the hello ({session} on a public server)
    function addPage(page, extra = {}) {
        page.dropped = 0; // Packets not sent to this page since it was last told (it was too slow)
        pages.add(page);
        // Tell the page it can send commands back, and who sent what (it will be told of new senders as they come)
        page.send(JSON.stringify({ hello: Object.assign({ readOnly: options.readOnly, senders: senderTable() }, extra) }), { binary: false });
    }
    function removePage(page) { pages.delete(page); }

    function receive(page, text) {
        let message;
        try { message = JSON.parse(text); }
        catch (e) { return warn("command json", "Ignored a message from a page: it is not JSON."); }
        if (message === null || typeof message != "object") return warn("command format", "Ignored a message from a page: not a command.");
        // A command for the device that sent a telemetry (doc/telecmd.md): to the address its packets came from
        if (typeof message.write == "string" || typeof message.writeBinary == "string") {
            if (options.readOnly) return warn("read only", "Refused a command of a page: the server is read-only (--read-only).");
            let to = senders.list[message.to];
            if (to === undefined) return warn("command sender", "Ignored a command of a page: it is for a device this server does not know.");
            let data = typeof message.write == "string" ? Buffer.from(message.write) : Buffer.from(message.writeBinary, "base64");
            return udp.send(data, to.port, to.address, (error) => {
                if (error) warn("command send", `A command could not be sent to ${to.address}:${to.port}: ${error.message}`);
            });
        }
        if (typeof message.cmd != "string" || message.cmd == "") return warn("command format", 'Ignored a message from a page: no "cmd" text in it.');
        if (SERVER_COMMANDS.has(message.cmd)) return;
        if (!options.rawCommands) return warn("raw command", "Refused a raw command of a page: this server does not forward them (commands of settings and buttons go back to the device).");
        if (options.readOnly) return warn("read only", "Refused a command of a page: the server is read-only (--read-only).");
        udp.send(message.cmd, options.cmdPort, options.cmdHost, (error) => {
            if (error) warn("command send", `A command could not be sent to ${options.cmdHost}:${options.cmdPort}: ${error.message}`);
        });
    }

    // ---- Telemetry: UDP packets, relayed to the pages
    const udp = dgram.createSocket('udp4');
    // A clock that only counts (ms), so that a change of the date of the machine does not move the samples
    const clock = () => Math.round(performance.now() * 1000) / 1000;
    let textPackets = [];   // [time it was received, text, sender]
    let binaryPackets = []; // Buffers
    let binarySenders = []; // Sender of each of them
    let someDropped = false; // A page has not been told yet about packets dropped for it
    // Who sent packets: an index per address and port, given with each packet. Commands of the pages go back there.
    const senders = { byKey: new Map(), list: [], announced: 0 };
    const MAX_SENDERS = 1000;
    function senderOf(info) {
        let key = `${info.address}:${info.port}`;
        let index = senders.byKey.get(key);
        if (index === undefined) {
            if (senders.list.length >= MAX_SENDERS) { senders.byKey.clear(); senders.list = []; senders.announced = 0; } // (a flood of senders: start again)
            index = senders.list.length;
            senders.list.push({ address: info.address, port: info.port, key });
            senders.byKey.set(key, index);
        }
        return index;
    }
    function senderTable(from = 0) {
        let table = {};
        for (let i = from; i < senders.list.length; i++) table[i] = senders.list[i].key;
        return table;
    }

    udp.on('message', (packet, info) => {
        if (packet.length == 0 || pages.size == 0) return;
        let sender = senderOf(info);
        // Only the marker is looked at: a packet of a version of the protocol this server does not know is still relayed, and
        // the page says what it cannot read
        if (packet[0] == BINARY_MARKER) { binaryPackets.push(packet); binarySenders.push(sender); }
        else textPackets.push([clock(), packet.toString(), sender]);
        if (!(options.batch > 0)) flush();
    });

    // Sends what was received since the last time, as one text message and one binary message
    function flush() {
        let count = textPackets.length + binaryPackets.length;
        if (count == 0 && !someDropped) return;
        // Text: each packet with the time it was received, and the time of this message on the same clock. Timestamps the device
        // did not give are the time of reception: the page works it out from these two, which a batch alone would not tell
        // New senders, and the senders of the binary packets of the binary message that follows (in its order)
        let newSenders = senders.announced < senders.list.length ? `,"senders":${JSON.stringify(senderTable(senders.announced))}` : "";
        senders.announced = senders.list.length;
        let textStart = `{"time":${clock()}${newSenders}${binarySenders.length ? `,"binary":${JSON.stringify(binarySenders)}` : ""},"packets":${JSON.stringify(textPackets)}`;
        let binary;
        if (binaryPackets.length == 1) binary = binaryPackets[0];
        else if (binaryPackets.length > 1) {
            let parts = [FILE_MAGIC];
            for (let packet of binaryPackets) {
                let length = Buffer.alloc(4);
                length.writeUInt32LE(packet.length);
                parts.push(length, packet);
            }
            binary = Buffer.concat(parts);
        }
        let hasText = textPackets.length > 0 || binarySenders.length > 0 || newSenders !== "";
        textPackets = [];
        binaryPackets = [];
        binarySenders = [];
        someDropped = false;

        for (let page of pages) {
            if (page.readyState != 1) continue; // (1 = open)
            // A page that does not read fast enough would make the data wait here without limit: it loses packets instead, and is told
            if (page.bufferedAmount > maxBufferBytes) {
                if (page.dropped == 0) warn("slow page", `A page is too slow to receive the data (more than ${options.maxBuffer} MB waiting): packets are dropped for it.`);
                page.dropped += count;
                someDropped = true;
                continue;
            }
            if (hasText || page.dropped) page.send(textStart + (page.dropped ? `,"dropped":${page.dropped}}` : "}"), { binary: false });
            page.dropped = 0;
            if (binary) page.send(binary, { binary: true });
        }
    }

    // ---- Start and stop
    let timer, bound = false, closed = false;
    function listen() {
        return new Promise((resolve, reject) => {
            udp.once('error', (error) => {
                if (bound || closed) return;
                closed = true;
                try { udp.close(); } catch (e) { /* (not open) */ }
                let failure = new Error(describeListenError(error, "telemetry, UDP", options.udpPort, "--udp-port"));
                failure.code = error.code;
                reject(failure);
            });
            udp.bind(options.udpPort, options.udpHost || undefined, () => {
                if (closed) return;
                bound = true;
                // An error once bound is only reported
                udp.on('error', (error) => log(`Error (telemetry, UDP): ${error.message}`));
                if (options.batch > 0) timer = setInterval(flush, options.batch);
                resolve(udp.address().port);
            });
        });
    }
    function close() {
        clearInterval(timer);
        pages.clear();
        if (closed) return Promise.resolve();
        closed = true;
        return new Promise(done => { try { udp.close(done); } catch (e) { done(); } });
    }

    return { listen, close, addPage, removePage, receive, pages, warn, options };
}

module.exports = { createRelay, describeListenError, RELAY_DEFAULTS, BINARY_MARKER, FILE_MAGIC };
