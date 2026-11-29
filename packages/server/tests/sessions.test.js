// A public server (doc/online.md): a UDP port per visitor, kept by its token, closed when alone too long, read back after a restart;
// HTTPS with its plain HTTP port. Real servers on free ports, real UDP packets and WebSocket pages.
const test = require('../../teleplot-js/tests/helpers/mini-test');
const assert = require('node:assert/strict');
const dgram = require('node:dgram');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');
const WebSocket = require('ws');
const { startServer, parseArguments } = require('../main.js');
const { parseRange } = require('../sessions.js');

const sleep = (ms) => new Promise(done => setTimeout(done, ms));
async function until(condition, what, timeout = 3000) {
    for (const start = Date.now(); !condition();) {
        if (Date.now() - start > timeout) assert.fail('timeout waiting for ' + what);
        await sleep(5);
    }
}

// A range of free UDP ports (consecutive ones, checked)
async function freeRange(size) {
    for (let attempt = 0; attempt < 50; attempt++) {
        const from = 40000 + Math.floor(Math.random() * 20000);
        const sockets = [];
        let ok = true;
        for (let port = from; port < from + size && ok; port++) {
            const s = dgram.createSocket('udp4');
            ok = await new Promise(done => { s.once('error', () => done(false)); s.bind(port, () => done(true)); });
            sockets.push(s);
        }
        await Promise.all(sockets.map(s => new Promise(done => { try { s.close(done); } catch (e) { done(); } })));
        if (ok) return `${from}-${from + size - 1}`;
    }
    throw new Error('no free range');
}

async function start(options = {}) {
    const printed = [];
    const server = await startServer({ port: 0, host: '127.0.0.1', batch: 10, www: __dirname, publicHost: 'teleplot.test', log: (line) => printed.push(line), ...options });
    const sockets = [];
    return {
        server, printed,
        // A page; its hello in .hello, its messages in .received
        page: async (token, extra = {}) => {
            const url = `${extra.secure ? 'wss' : 'ws'}://127.0.0.1:${server.port}/` + (token !== undefined ? `?session=${encodeURIComponent(token)}` : '');
            const page = new WebSocket(url, { rejectUnauthorized: false, headers: extra.headers || {} });
            page.received = [];
            page.on('message', (data) => {
                const message = typeof data == 'string' ? JSON.parse(data) : (data[0] == 0x7b ? JSON.parse(data.toString()) : data);
                if (message.hello) page.hello = message.hello; else page.received.push(message);
            });
            sockets.push(page);
            await new Promise((done, failed) => { page.on('open', done); page.on('error', failed); });
            await until(() => page.hello, 'the hello');
            return page;
        },
        send: async (port, text) => {
            const s = dgram.createSocket('udp4');
            sockets.push(s);
            await new Promise(done => s.send(text, port, '127.0.0.1', done));
        },
        stop: async () => {
            for (const s of sockets) { try { s.terminate ? s.terminate() : s.close(); } catch (e) { /* closed */ } }
            await server.close();
        },
    };
}
const texts = (page) => page.received.flatMap((m) => (m.packets || []).map((p) => p[1]));

test('sessions: the range and the options are read', () => {
    assert.deepEqual(parseRange('20000-29999'), { from: 20000, to: 29999 });
    for (const bad of ['', '80-90', '30000-20000', '20000', '20000-70000', 'a-b']) assert.equal(parseRange(bad), null, bad);
    assert.deepEqual(parseArguments(['--sessions', '20000-29999', '--public-host', 'teleplot.fr', '--session-idle', '360', '--session-file', '/var/lib/teleplot/sessions.json',
        '--tls-cert', 'c.pem', '--tls-key', 'k.pem', '--http-port', '80', '--acme-webroot', '/var/www/acme']).options,
        { sessions: '20000-29999', publicHost: 'teleplot.fr', sessionIdle: 360, sessionFile: '/var/lib/teleplot/sessions.json', tlsCert: 'c.pem', tlsKey: 'k.pem', httpPort: 80, acmeWebroot: '/var/www/acme' });
});

test('sessions: each visitor gets a port of the range, told in the hello; its data reaches only it', async () => {
    const range = await freeRange(4);
    const [from, to] = range.split('-').map(Number);
    const t = await start({ sessions: range });
    try {
        assert.equal(t.server.udpPort, null, 'no shared UDP port');
        const a = await t.page(''), b = await t.page();
        for (const page of [a, b]) {
            assert.equal(page.hello.session.host, 'teleplot.test');
            assert.ok(page.hello.session.udpPort >= from && page.hello.session.udpPort <= to);
            assert.match(page.hello.session.token, /^[A-Za-z0-9_-]{20,}$/);
        }
        assert.notEqual(a.hello.session.udpPort, b.hello.session.udpPort);
        await t.send(a.hello.session.udpPort, 'for_a:1');
        await t.send(b.hello.session.udpPort, 'for_b:2');
        await until(() => texts(a).length && texts(b).length, 'the data');
        assert.deepEqual([texts(a), texts(b)], [['for_a:1'], ['for_b:2']]);
        // A raw command of a V1 page is not forwarded by a public server
        a.send(JSON.stringify({ cmd: 'reboot' }));
        await until(() => t.printed.some((line) => /raw command/.test(line)), 'the refusal');
    } finally { await t.stop(); }
});

test('sessions: a page that comes back with its token gets its port again; two pages of one session both get the data', async () => {
    const range = await freeRange(4);
    const t = await start({ sessions: range });
    try {
        const first = await t.page('');
        const { token, udpPort } = first.hello.session;
        first.close();
        await sleep(50);
        const again = await t.page(token), other = await t.page(token);
        assert.equal(again.hello.session.udpPort, udpPort);
        assert.equal(other.hello.session.udpPort, udpPort);
        await t.send(udpPort, 'x:1');
        await until(() => texts(again).length && texts(other).length, 'both pages');
        const unknown = await t.page('not-a-token');
        assert.notEqual(unknown.hello.session.token, 'not-a-token', 'an unknown token: a new session');
    } finally { await t.stop(); }
});

test('sessions: a session without page for too long is closed and its port freed; one with a page is kept', async () => {
    const range = await freeRange(4);
    const t = await start({ sessions: range, sessionIdle: 0.001 }); // (60 ms)
    try {
        const kept = await t.page(''), left = await t.page('');
        const port = left.hello.session.udpPort;
        left.close();
        await sleep(150);
        t.server.sessions.sweep();
        assert.equal(t.server.sessions.sessions.size, 1);
        assert.ok(t.printed.some((line) => new RegExp(`Session ${port} closed: no page`).test(line)));
        const s = dgram.createSocket('udp4');
        await new Promise((done, failed) => { s.once('error', failed); s.bind(port, '127.0.0.1', done); });
        s.close();
        assert.equal(t.server.sessions.sessions.has(kept.hello.session.token), true);
    } finally { await t.stop(); }
});

test('sessions: written when the server stops, read back when it starts: the visitor keeps its address', async () => {
    const range = await freeRange(4);
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'teleplot-sessions-')), 'sessions.json');
    let token, udpPort;
    const first = await start({ sessions: range, sessionFile: file });
    try {
        const page = await first.page('');
        ({ token, udpPort } = page.hello.session);
    } finally { await first.stop(); }
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).sessions.map((s) => [s.token, s.udpPort]), [[token, udpPort]]);
    const second = await start({ sessions: range, sessionFile: file });
    try {
        assert.ok(second.printed.some((line) => /1 session read back/.test(line)));
        const page = await second.page(token);
        assert.equal(page.hello.session.udpPort, udpPort);
        await second.send(udpPort, 'after_restart:1');
        await until(() => texts(page).length, 'the data');
    } finally { await second.stop(); }
});

test('sessions: every port of the range taken: the page is told, and the server keeps going', async () => {
    const range = await freeRange(1);
    const t = await start({ sessions: range });
    try {
        await t.page('');
        const refused = await t.page('');
        assert.match(refused.hello.session.error, /Every UDP port of this server is taken/);
        assert.ok(t.printed.some((line) => /No UDP port is free/.test(line)));
    } finally { await t.stop(); }
    await assert.rejects(startServer({ port: 0, sessions: '80-90', log() {} }), /--sessions needs a range/);
});

test('sessions: the pages of the public address are accepted, other sites are not', async () => {
    const range = await freeRange(2);
    const t = await start({ sessions: range });
    try {
        await t.page('', { headers: { Origin: 'https://teleplot.test' } });
        await assert.rejects(t.page('', { headers: { Origin: 'https://evil.example' } }), /403/);
    } finally { await t.stop(); }
});

test('HTTPS: the page and its WebSocket over TLS, the HTTP port redirects and serves the challenges of a renewal', { skip: hasOpenssl() ? false : 'no openssl' }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teleplot-tls-'));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=localhost', '-days', '1', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem')], { stdio: 'ignore' });
    const webroot = path.join(dir, 'acme');
    fs.mkdirSync(path.join(webroot, '.well-known', 'acme-challenge'), { recursive: true });
    fs.writeFileSync(path.join(webroot, '.well-known', 'acme-challenge', 'abc'), 'the challenge');
    const range = await freeRange(2);
    const t = await start({ sessions: range, tlsCert: path.join(dir, 'cert.pem'), tlsKey: path.join(dir, 'key.pem'), httpPort: 0, acmeWebroot: webroot });
    try {
        assert.equal(t.server.httpPort, null, 'port 0: no redirection asked');
    } finally { await t.stop(); }
    const free = await new Promise((done) => { const s = http.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => done(p)); }); });
    const secure = await start({ sessions: range, tlsCert: path.join(dir, 'cert.pem'), tlsKey: path.join(dir, 'key.pem'), httpPort: free, acmeWebroot: webroot });
    try {
        const page = await secure.page('', { secure: true });
        assert.ok(page.hello.session.udpPort > 0, 'wss works');
        const get = (url) => new Promise((done, failed) => http.get(url, (r) => { let body = ''; r.on('data', (d) => body += d); r.on('end', () => done([r.statusCode, r.headers.location, body])); }).on('error', failed));
        const [status, location] = await get(`http://127.0.0.1:${free}/some/page?x=1`);
        assert.equal(status, 301);
        assert.equal(location, `https://127.0.0.1:${secure.server.port}/some/page?x=1`);
        assert.deepEqual((await get(`http://127.0.0.1:${free}/.well-known/acme-challenge/abc`)).slice(0, 1).concat([(await get(`http://127.0.0.1:${free}/.well-known/acme-challenge/abc`))[2]]), [200, 'the challenge']);
    } finally { await secure.stop(); }
    await assert.rejects(startServer({ port: 0, tlsCert: path.join(dir, 'nope.pem'), tlsKey: path.join(dir, 'key.pem'), log() {} }), /HTTPS needs --tls-cert and --tls-key/);
});

function hasOpenssl() { try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); return true; } catch (e) { return false; } }
