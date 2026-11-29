// Sessions of a public Teleplot server (teleplot.fr, doc/online.md): every visitor gets a UDP port of its own from a range, chosen by the
// server, with a relay of its own (relay.js). The page keeps the token of its session: when it comes back (a reload, a lost connection,
// another tab of the same browser) it gets the same port, so a device can keep sending to the same address. A session without any page
// for `idleMinutes` is closed and its port freed. Sessions are written to `file` when the server stops and read back when it starts
// (a deploy or a restart keeps the addresses of the visitors).
const fs = require('fs');
const crypto = require('crypto');
const { createRelay } = require('./relay');

// "20000-29999" -> {from, to}, or null when it is not a range of ports above 1023
function parseRange(text) {
    let match = /^\s*(\d+)\s*-\s*(\d+)\s*$/.exec(String(text || ""));
    if (!match) return null;
    let from = Number(match[1]), to = Number(match[2]);
    return from >= 1024 && to <= 65535 && from <= to ? { from, to } : null;
}

// options: range {from, to}, host (the address shown to the visitors), idleMinutes, file ("" = not kept), relay (options of each relay:
// cmdPort, batch, maxBuffer, readOnly...), log(line), now() (ms, for the tests)
function createSessions(options) {
    const log = options.log || console.log;
    const now = options.now || Date.now;
    const sessions = new Map(); // token -> {token, udpPort, relay, pages: Set, since, alone (ms: since when it has no page, 0 while it has)}
    const byPort = new Map();
    let timer = null, closed = false;

    const newToken = () => crypto.randomBytes(18).toString("base64url");
    const describe = (session) => ({ token: session.token, host: options.host || "", udpPort: session.udpPort });

    // A relay on a free port of the range: tried from a random port on (another program can hold one: the next is tried)
    async function open(token, wanted) {
        let { from, to } = options.range, size = to - from + 1;
        let start = wanted !== undefined ? wanted - from : crypto.randomInt(size);
        for (let i = 0; i < size; i++) {
            let port = from + (start + i) % size;
            if (byPort.has(port)) continue;
            if (wanted !== undefined && i > 0) return null; // (a session read back keeps its port, or is dropped)
            let relay = createRelay(Object.assign({}, options.relay, { udpPort: port, rawCommands: false, log }));
            try { await relay.listen(); }
            catch (error) {
                if (error.code == "EADDRINUSE" || error.code == "EACCES") continue;
                throw error;
            }
            if (closed) { relay.close(); return null; }
            let session = { token, udpPort: port, relay, pages: new Set(), since: now(), alone: now() };
            sessions.set(token, session);
            byPort.set(port, session);
            return session;
        }
        return null;
    }

    // A page connects with the token it kept ("" or unknown: a new session). Resolves with the session, null when every port is taken.
    async function attach(page, token) {
        let session = token && sessions.get(String(token));
        if (!session) {
            session = await open(newToken());
            if (!session) return null;
            log(`Session ${session.udpPort} opened (${sessions.size} open)`);
        }
        if (page.readyState !== undefined && page.readyState > 1) return session; // (it left meanwhile)
        session.pages.add(page);
        session.alone = 0;
        session.relay.addPage(page, { session: describe(session) });
        return session;
    }
    function detach(page) {
        for (let session of sessions.values()) {
            if (!session.pages.delete(page)) continue;
            session.relay.removePage(page);
            if (session.pages.size == 0) session.alone = now();
        }
    }

    function drop(session, why) {
        sessions.delete(session.token);
        byPort.delete(session.udpPort);
        session.relay.close();
        log(`Session ${session.udpPort} closed: ${why} (${sessions.size} open)`);
    }
    // Sessions alone for too long are closed
    function sweep() {
        let limit = options.idleMinutes * 60000, t = now();
        for (let session of Array.from(sessions.values())) {
            if (session.pages.size == 0 && t - session.alone >= limit) drop(session, `no page for ${options.idleMinutes} min`);
        }
    }

    // Reads back the sessions written when the server stopped (their time alone goes on)
    async function load() {
        if (!options.file || !fs.existsSync(options.file)) return 0;
        let saved;
        try { saved = JSON.parse(fs.readFileSync(options.file, "utf8")); }
        catch (e) { log(`Sessions not read back from ${options.file}: ${e.message}`); return 0; }
        let count = 0, t = now();
        for (let entry of Array.isArray(saved.sessions) ? saved.sessions : []) {
            if (typeof entry.token != "string" || !(entry.udpPort >= options.range.from && entry.udpPort <= options.range.to)) continue;
            let alone = typeof entry.alone == "number" && entry.alone > 0 ? entry.alone : t;
            if (t - alone >= options.idleMinutes * 60000) continue;
            let session = await open(entry.token, entry.udpPort);
            if (!session) continue;
            session.alone = alone;
            count++;
        }
        if (count) log(`${count} session${count > 1 ? "s" : ""} read back from ${options.file}`);
        return count;
    }
    function save() {
        if (!options.file) return;
        let t = now();
        let list = Array.from(sessions.values()).map((s) => ({ token: s.token, udpPort: s.udpPort, alone: s.pages.size ? t : s.alone }));
        try { fs.writeFileSync(options.file, JSON.stringify({ saved: new Date(t).toISOString(), sessions: list })); }
        catch (e) { log(`Sessions not written to ${options.file}: ${e.message}`); }
    }

    async function start() {
        await load();
        timer = setInterval(sweep, 60000);
        if (timer.unref) timer.unref();
    }
    async function close() {
        closed = true;
        clearInterval(timer);
        save();
        let closing = Array.from(sessions.values()).map((s) => s.relay.close());
        sessions.clear();
        byPort.clear();
        await Promise.all(closing);
    }

    return { start, attach, detach, close, sweep, save, sessions, relayOf: (page) => { for (let s of sessions.values()) if (s.pages.has(page)) return s.relay; return null; } };
}

module.exports = { createSessions, parseRange };
