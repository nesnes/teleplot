// relay.js alone: pages that are not WebSockets (what the VS Code extension gives it), real UDP packets
const test = require('../../teleplot-js/tests/helpers/mini-test');
const assert = require('node:assert/strict');
const dgram = require('node:dgram');
const { createRelay, RELAY_DEFAULTS } = require('../relay.js');

const sleep = (ms) => new Promise(done => setTimeout(done, ms));
async function until(condition, what, timeout = 3000) {
    for (const start = Date.now(); !condition();) {
        if (Date.now() - start > timeout) assert.fail('timeout waiting for ' + what);
        await sleep(5);
    }
}

// The text packets a page got, whatever batches they came in (a slow machine can split them)
const packetsOf = (page) => page.texts.flatMap((m) => (m.packets || []).map((p) => p[1]));

// A page as the relay sees it: what it was sent, and how much it says is waiting
function fakePage() {
    const page = { readyState: 1, bufferedAmount: 0, texts: [], binaries: [] };
    page.send = (data, { binary }) => {
        if (binary) { assert.ok(Buffer.isBuffer(data)); page.binaries.push(data); }
        else { assert.equal(typeof data, 'string'); page.texts.push(JSON.parse(data)); }
    };
    return page;
}

async function start(options = {}) {
    const device = dgram.createSocket('udp4');
    const received = []; // what the relay sent back to the device
    device.on('message', (m) => received.push(m.toString()));
    await new Promise(done => device.bind(0, '127.0.0.1', done));
    const printed = [];
    const relay = createRelay({ udpPort: 0, udpHost: '127.0.0.1', cmdPort: device.address().port, batch: 10, log: (line) => printed.push(line), ...options });
    const udpPort = await relay.listen();
    return {
        relay, udpPort, printed, received, devicePort: device.address().port,
        send: (data) => new Promise(done => device.send(data, udpPort, '127.0.0.1', done)),
        stop: async () => { device.close(); await relay.close(); },
    };
}

test('relay: defaults are those of the server', () => {
    assert.deepEqual([RELAY_DEFAULTS.udpPort, RELAY_DEFAULTS.cmdPort, RELAY_DEFAULTS.batch], [47269, 47268, 50]);
});

test('relay: a page that is not a WebSocket gets the hello, the batches, and its commands go back to the device', async () => {
    const t = await start();
    try {
        const page = fakePage();
        t.relay.addPage(page);
        assert.deepEqual(page.texts[0], { hello: { readOnly: false, senders: {} } });
        await t.send('a:1');
        await t.send(Buffer.from([0x10, 1, 0, 0]));
        await until(() => page.binaries.length == 1 && packetsOf(page).length == 1, 'the packets');
        assert.deepEqual(packetsOf(page), ['a:1']);
        assert.deepEqual(page.texts.flatMap((m) => m.binary || []), [0]);
        assert.deepEqual(page.texts.flatMap((m) => Object.values(m.senders || {})), [`127.0.0.1:${t.devicePort}`]);
        t.relay.receive(page, JSON.stringify({ write: 'kp:1', to: 0 }));
        t.relay.receive(page, JSON.stringify({ cmd: 'raw' }));
        await until(() => t.received.length == 2, 'the commands');
        assert.deepEqual(t.received.sort(), ['kp:1', 'raw']);
        // Removed: nothing more for it
        t.relay.removePage(page);
        const before = page.texts.length;
        await t.send('a:2');
        await sleep(40);
        assert.equal(page.texts.length, before);
    } finally { await t.stop(); }
});

test('relay: a page that says too much is waiting loses packets, and is told how many when it reads again', async () => {
    const t = await start({ maxBuffer: 0.001 }); // ~1 KB
    try {
        const page = fakePage(), other = fakePage();
        t.relay.addPage(page);
        t.relay.addPage(other);
        page.bufferedAmount = 5000;
        await t.send('a:1');
        await t.send('a:2');
        await until(() => packetsOf(other).length == 2, 'the other page');
        await sleep(30);
        assert.equal(page.texts.length, 1, 'only the hello');
        assert.ok(t.printed.some(line => /too slow/.test(line)));
        page.bufferedAmount = 0;
        await t.send('a:3');
        await until(() => packetsOf(page).length == 1, 'data again');
        assert.equal(page.texts.reduce((sum, m) => sum + (m.dropped || 0), 0), 2);
        assert.deepEqual(packetsOf(page), ['a:3']);
        // A page not open is skipped, without counting
        const seen = page.texts.length;
        page.readyState = 3;
        await t.send('a:4');
        await until(() => packetsOf(other).includes('a:4'), 'the other page');
        await sleep(20);
        assert.equal(page.texts.length, seen);
    } finally { await t.stop(); }
});

test('relay: a UDP port that is taken is refused with its code, and the message says which', async () => {
    const t = await start();
    try {
        const second = createRelay({ udpPort: t.udpPort, udpHost: '127.0.0.1', log() {} });
        const error = await second.listen().then(() => null, (e) => e);
        assert.ok(error, 'refused');
        assert.equal(error.code, 'EADDRINUSE');
        assert.match(error.message, new RegExp(`Port ${t.udpPort} \\(telemetry, UDP\\) is already in use`));
        await second.close(); // (nothing open: still fine)
    } finally { await t.stop(); }
});
