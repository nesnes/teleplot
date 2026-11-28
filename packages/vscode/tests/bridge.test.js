// webview/bridge.js with the real library and the real host core and relay: UDP packets reach the library as from a Teleplot server,
// commands go back to the device, a slow page loses packets and is told, a port that is taken is said
const test = require("../../teleplot-js/tests/helpers/mini-test");
const assert = require("node:assert/strict");
const dgram = require("node:dgram");
const { sleep, until, startSession } = require("./helpers");
const { PacketBuilder } = require("../../teleplot-js/tests/helpers/packet");

const binaryPacket = () => Buffer.from(new PacketBuilder(1).numbers(1, 1_000_000_000n, [[0, 2.5]]).build());

// A device: sends UDP packets to the relay, receives the commands for it
async function device() {
    const socket = dgram.createSocket("udp4");
    const received = [];
    socket.on("message", (m) => received.push(m.toString()));
    await new Promise((done) => socket.bind(0, "127.0.0.1", done));
    return {
        received,
        send: (port, data) => new Promise((done) => socket.send(data, port, "127.0.0.1", done)),
        close: () => socket.close(),
    };
}

// The page connects (what main.js does through host.js), and the connection is open
async function connect(s) {
    s.bridge.host.connect(s.T);
    const conn = s.T.connection.connections[0];
    await until(() => s.core.page, "the relay page");
    await until(() => conn.socket && conn.socket.readyState == 1, "the socket open");
    s.T.__timers.run(); // (the library says connected 30 ms after open)
    return conn;
}

test("bridge: the page connects to the relay of the extension, named VS Code; UDP packets become telemetries", async () => {
    const s = await startSession();
    const d = await device();
    try {
        const conn = await connect(s);
        assert.equal(conn.name, "VS Code");
        assert.equal(conn.relayedBy, "VS Code");
        assert.equal(conn.connected, true);
        assert.equal(conn.writes, true, "the hello of the relay came");
        let ready = false;
        s.core.ready.then(() => { ready = true; });
        await until(() => ready, "the panel told the page is ready");
        await d.send(s.udpPort(), "speed:1.5\nmode:auto|t");
        await d.send(s.udpPort(), binaryPacket());
        await until(() => s.T.datastore.getTelemetry("speed") && s.T.datastore.getTelemetry(0x10001), "the telemetries");
        assert.deepEqual(s.T.datastore.getTelemetry(0x10001).data[20].data[0], [2.5], "binary too");
        assert.deepEqual(s.T.datastore.getTelemetry("speed").data[20].data[0], [1.5]);
        assert.ok(s.T.datastore.getTelemetry("mode"));
        assert.equal(conn.stats.messages >= 1, true);
        // A command goes back to the device that sent the telemetry
        s.T.commands.setEnabled(true);
        await d.send(s.udpPort(), "ATTR|kp|write\nkp:0.4");
        await until(() => s.T.datastore.getTelemetry("kp"), "the setting");
        assert.equal(s.T.commands.write(s.T.datastore.getTelemetry("kp"), 0.5), "");
        await until(() => d.received.length, "the command");
        assert.deepEqual(d.received, ["kp:0.5"]);
    } finally { d.close(); await s.stop(); }
});

test("bridge: binary messages are given to the library as ArrayBuffers of exactly the message", async () => {
    const s = await startSession();
    const d = await device();
    try {
        const conn = await connect(s);
        const seen = [];
        const receive = conn.__receiveBinary.bind(conn);
        conn.__receiveBinary = (buffer) => { seen.push(buffer); receive(buffer); };
        const packet = binaryPacket();
        await d.send(s.udpPort(), packet);
        await until(() => seen.length, "the binary message");
        assert.ok(seen[0] instanceof ArrayBuffer);
        assert.deepEqual([...new Uint8Array(seen[0])], [...packet]);
    } finally { d.close(); await s.stop(); }
});

test("bridge: a page that does not acknowledge what it read loses packets, and is told how many", async () => {
    const s = await startSession({ relay: { maxBuffer: 0.0005 } }); // ~500 bytes
    const d = await device();
    try {
        const conn = await connect(s);
        s.bridge.timers.run(); // (the hello is acknowledged)
        // Nothing acknowledged from now on (the bridge's timers do not run): what waits grows past the limit
        for (let i = 0; i < 12; i++) { await d.send(s.udpPort(), "big:" + i + " " + "x".repeat(100) + "|t"); await sleep(15); }
        await until(() => s.told.logs.some((line) => /too slow/.test(line)), "the relay to drop");
        const before = s.T.datastore.getTelemetry("big") ? s.T.datastore.getTelemetry("big").data[23].data[0].length : 0;
        assert.ok(before < 12, String(before));
        s.bridge.timers.run(); // acknowledged
        await sleep(20);
        await d.send(s.udpPort(), "after:1");
        await until(() => s.T.datastore.getTelemetry("after"), "data again");
        assert.ok(conn.stats.dropped > 0, "the page counts what was dropped");
        assert.equal(before + conn.stats.dropped, 12, "every packet is received or counted as dropped");
    } finally { d.close(); await s.stop(); }
});

test("bridge: a UDP port that is taken: the page says why, the extension is told once, and it keeps trying", async () => {
    const holder = dgram.createSocket("udp4");
    await new Promise((done) => holder.bind(0, "127.0.0.1", done));
    const port = holder.address().port;
    const s = await startSession({ relay: { udpPort: port } });
    try {
        s.bridge.host.connect(s.T);
        const conn = s.T.connection.connections[0];
        await until(() => conn.closeReason, "the reason");
        assert.equal(conn.closeReason, `UDP port ${port} is used by another program (a Teleplot server?)`);
        assert.equal(conn.connected, false);
        assert.ok(conn.nextRetryAt > 0, "another try is planned");
        s.T.__timers.run(); // the next try
        await sleep(30);
        assert.deepEqual(s.told.taken, [port], "said once");
        // The port is free again: the next try takes it
        await new Promise((done) => holder.close(done));
        s.T.__timers.run();
        await until(() => s.core.page, "the relay page");
        await until(() => conn.socket.readyState == 1, "open");
        s.T.__timers.run();
        assert.equal(conn.connected, true);
        assert.equal(conn.closeReason, "");
    } finally { try { holder.close(); } catch (e) { /* closed */ } await s.stop(); }
});

test("bridge: the command 'use the running server' reads the server instead of the relay", async () => {
    const s = await startSession();
    try {
        const conn = await connect(s);
        s.bridge.deliver({ t: "command", name: "useServer", address: "127.0.0.1", port: 8080 });
        await until(() => s.T.connection.connections.length == 2, "the server source");
        assert.equal(conn.closed, true, "the relay is not tried any more");
        const server = s.T.connection.connections[1];
        assert.equal(server.name, "127.0.0.1:8080");
        assert.equal(server.socket.url, "ws://127.0.0.1:8080", "a real WebSocket (the fake one of the library tests)");
    } finally { await s.stop(); }
});

test("bridge: reception and commands switched from VS Code; the status bar is told the rate", async () => {
    const s = await startSession();
    const d = await device();
    try {
        await connect(s);
        await d.send(s.udpPort(), "a:1");
        await until(() => s.T.datastore.getTelemetry("a"), "data");
        s.bridge.timers.run(); // (the status interval)
        await until(() => s.told.status.length, "a status");
        assert.deepEqual(s.told.status[0], { t: "status", rate: 1, receiving: true, commands: false });
        s.bridge.deliver({ t: "command", name: "record" });
        s.bridge.deliver({ t: "command", name: "commands" });
        await until(() => !s.T.state.receiving, "reception off");
        assert.equal(s.T.state.commands, true);
    } finally { d.close(); await s.stop(); }
});
