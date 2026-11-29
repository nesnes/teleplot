// Teleplot server: receives telemetry as UDP packets and relays it to the pages connected through a WebSocket, sends the commands
// of the pages back to the device that sent the telemetry (UDP), and serves the webapp. The UDP part is relay.js (also used by the
// VS Code extension, packages/vscode). Options and messages exchanged with the page: doc/server.md; commands: doc/telecmd.md
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const express = require('express');
const expressWs = require('express-ws');
const { createRelay, describeListenError } = require('./relay');
const { createSessions, parseRange } = require('./sessions');

const DEFAULTS = {
    port: 8080,           // Web page and WebSocket
    host: "",             // Address they listen on ("" = every network interface)
    udpPort: 47269,       // Telemetry
    udpHost: "",          // Address it is received on ("" = every network interface)
    cmdPort: 47268,       // Commands of the pages are sent there...
    cmdHost: "127.0.0.1", // ...on this machine
    allowOrigin: [],      // Pages of other sites allowed to connect ("*" = any)
    batch: 50,            // Packets are grouped and sent to the pages every "batch" ms (0 = each packet as it arrives)
    maxBuffer: 64,        // MB waiting to be sent to a page above which packets are dropped for it
    www: "",              // Folder of the webapp ("" = www/ next to this file, or ../webapp)
    serve: [],            // Other folders to serve: "folder" (at the root, after the webapp) or "/url=folder"
    readOnly: false,      // Commands of the pages are refused
    // A public server (teleplot.fr, doc/online.md)
    sessions: "",         // "from-to": a UDP port of this range per visitor ("" = one UDP port for every page: udpPort)
    publicHost: "",       // The address the visitors send to (shown by the page), also an origin accepted
    sessionIdle: 360,     // Minutes a session without any page is kept
    sessionFile: "",      // Where the sessions are written when the server stops, read back when it starts
    tlsCert: "",          // HTTPS: certificate (with its chain: Let's Encrypt's fullchain.pem) and key; read again every 12 h
    tlsKey: "",
    httpPort: 0,          // With HTTPS: a plain HTTP port that redirects to it (0 = none)
    acmeWebroot: "",      // With HTTPS: a folder served on the HTTP port at /.well-known/acme-challenge (certbot --webroot)
};

// name on the command line, option, type, value shown in the help, description
const ARGUMENTS = [
    ["--port", "port", "port", "<port>", "Port of the web page and of the WebSocket"],
    ["--host", "host", "text", "<address>", "Address they listen on, ex: 127.0.0.1 for this machine only (default: every network interface)"],
    ["--udp-port", "udpPort", "port", "<port>", "UDP port the telemetry is received on"],
    ["--udp-host", "udpHost", "text", "<address>", "Address the telemetry is received on (default: every network interface)"],
    ["--cmd-port", "cmdPort", "port", "<port>", "UDP port the commands sent from the pages are forwarded to"],
    ["--cmd-host", "cmdHost", "text", "<address>", "Address they are forwarded to: the device that runs them"],
    ["--allow-origin", "allowOrigin", "list", "<origin>", "Also accept the pages of this origin (ex: https://my.site, a host name, null for local files, * for any). Can be repeated. Pages served by this machine are always accepted"],
    ["--batch", "batch", "number", "<ms>", "Packets are grouped and sent to the pages every <ms> (0: each packet as it arrives)"],
    ["--max-buffer", "maxBuffer", "number", "<MB>", "Data waiting for a page that is too slow, above which packets are dropped for it"],
    ["--www", "www", "text", "<folder>", "Folder of the webapp to serve"],
    ["--serve", "serve", "texts", "[/url=]<folder>", "Also serve the files of this folder (pictures, textures, pages...): under /url, or next to the webapp, whose files come first. Can be repeated"],
    ["--read-only", "readOnly", "flag", "", "Refuse the commands of the pages: the devices are only watched"],
    ["--sessions", "sessions", "text", "<from-to>", "A public server: each visitor gets a UDP port of this range (ex: 20000-29999), kept across reloads"],
    ["--public-host", "publicHost", "text", "<name>", "The address the visitors send their data to (ex: teleplot.fr), shown by the page"],
    ["--session-idle", "sessionIdle", "number", "<minutes>", "A session without any page is closed after <minutes>"],
    ["--session-file", "sessionFile", "text", "<file>", "Sessions are written there when the server stops, and read back when it starts"],
    ["--tls-cert", "tlsCert", "text", "<file>", "HTTPS: the certificate and its chain (PEM), read again every 12 hours"],
    ["--tls-key", "tlsKey", "text", "<file>", "HTTPS: its private key (PEM)"],
    ["--http-port", "httpPort", "port", "<port>", "With HTTPS: a plain HTTP port that redirects to it"],
    ["--acme-webroot", "acmeWebroot", "text", "<folder>", "With HTTPS: served on the HTTP port at /.well-known/acme-challenge (certificates renewed by certbot --webroot)"],
];

const MAX_COMMAND_SIZE = 64 * 1024; // Bytes of a message from a page

// Reads the command line. Returns { options } or { error } or { help: true } or { version: true }
function parseArguments(args) {
    let options = {};
    for (let i = 0; i < args.length; i++) {
        let [name, value] = args[i].split(/=(.*)/s);
        if (name == "--help" || name == "-h") return { help: true };
        if (name == "--version" || name == "-v") return { version: true };
        let argument = ARGUMENTS.find(a => a[0] == name);
        if (!argument) return { error: `Unknown option ${args[i]}` };
        if (argument[2] == "flag") { options[argument[1]] = value === undefined || !["0", "false", "no"].includes(value); continue; }
        if (value === undefined) value = args[++i];
        if (value === undefined) return { error: `${name} needs a value` };
        let [, key, type] = argument;
        if (type == "list") options[key] = (options[key] || []).concat(value.split(",").map(v => v.trim()).filter(v => v != ""));
        else if (type == "text") options[key] = value;
        else if (type == "texts") options[key] = (options[key] || []).concat([value]);
        else {
            let number = Number(value);
            if (value.trim() == "" || !isFinite(number) || number < 0) return { error: `${name} needs a number, not "${value}"` };
            if (type == "port" && (!Number.isInteger(number) || number > 65535)) return { error: `${name} needs a port (0 to 65535), not "${value}"` };
            options[key] = number;
        }
    }
    return { options };
}

function helpText() {
    let lines = ["Teleplot server: relays the telemetry received as UDP packets to the Teleplot web page.", "", "Usage: teleplot [options]", ""];
    for (let [name, key, , value, description] of ARGUMENTS) {
        let byDefault = DEFAULTS[key] === "" || DEFAULTS[key] === false || Array.isArray(DEFAULTS[key]) ? "" : ` (default: ${DEFAULTS[key]})`;
        lines.push(`  ${(name + " " + value).padEnd(26)}${description}${byDefault}`);
    }
    lines.push(`  ${"--help, --version".padEnd(26)}`);
    return lines.join("\n");
}

// Names and addresses of this machine: what a page it serves has in its address
function localNames() {
    let hostname = os.hostname().toLowerCase();
    let names = new Set(["localhost", "127.0.0.1", "::1", hostname]);
    if (!hostname.includes(".")) names.add(hostname + ".local");
    for (let addresses of Object.values(os.networkInterfaces())) {
        for (let address of addresses || []) names.add(address.address.toLowerCase().split("%")[0]);
    }
    return names;
}

// Whether a page of this origin (the Origin header of its WebSocket) may connect. Browsers let any page of any site open a
// WebSocket to this server: without this, a site visited in the same browser could read the telemetry and send commands.
// Pages served by this machine pass (whatever their port: the webapp can be served by something else), the others need to be
// listed. The names are those of the machine, not the Host header, which a hostile site controls.
function isOriginAllowed(origin, allowed = []) {
    if (origin === undefined) return true; // Not a page of a browser (a script, a tool): nothing to protect against
    if (allowed.includes("*") || allowed.includes(origin)) return true;
    let hostname;
    try { hostname = new URL(origin).hostname.toLowerCase().replace(/^\[|\]$/g, ""); }
    catch (e) { return false; } // "null" (a local file, a sandboxed frame), unless it is listed
    return allowed.includes(hostname) || hostname.endsWith(".localhost") || localNames().has(hostname);
}

// "folder" or "/url=folder" (--serve) as { url, folder }
function parseServed(text) {
    let parts = /^(\/[^=]*)=(.+)$/s.exec(text);
    return parts ? { url: parts[1], folder: path.resolve(parts[2]) } : { url: "/", folder: path.resolve(text) };
}

const CERTIFICATE_CHECK_MS = 12 * 3600 * 1000; // Certificates are read again this often (a renewal is taken without a restart)

// Starts the server. Resolves once it listens with { port, udpPort, www, served, sessions, httpPort, close() }, rejects with an Error to
// show when it cannot. options: see DEFAULTS, and log (function called with each line to print).
function startServer(userOptions = {}) {
    const options = { ...DEFAULTS, ...userOptions };
    const log = options.log || console.log;
    const range = options.sessions ? parseRange(options.sessions) : null;
    if (options.sessions && !range) return Promise.reject(new Error(`--sessions needs a range of UDP ports above 1023, like 20000-29999, not "${options.sessions}"`));
    const tls = !!(options.tlsCert || options.tlsKey);
    let credentials;
    if (tls) {
        try { credentials = { cert: fs.readFileSync(options.tlsCert), key: fs.readFileSync(options.tlsKey) }; }
        catch (e) { return Promise.reject(new Error(`HTTPS needs --tls-cert and --tls-key that can be read: ${e.message}`)); }
    }
    // The pages of the public address are pages of this server
    const allowOrigin = options.publicHost ? options.allowOrigin.concat([options.publicHost]) : options.allowOrigin;
    // UDP, batches and commands (relay.js): one relay for every page, or one per session (sessions.js); this file gives them their
    // pages, the WebSockets
    const relay = range ? null : createRelay({ ...options, log });
    const sessions = range ? createSessions({
        range, host: options.publicHost, idleMinutes: options.sessionIdle, file: options.sessionFile, log,
        relay: { cmdPort: options.cmdPort, cmdHost: options.cmdHost, batch: options.batch, maxBuffer: options.maxBuffer, readOnly: options.readOnly },
    }) : null;

    // ---- Web page and WebSocket
    const app = express();
    const web = tls ? https.createServer(credentials, app) : http.createServer(app);
    const refused = new Set(); // Origins that were refused
    const sockets = expressWs(app, web, { wsOptions: {
        maxPayload: MAX_COMMAND_SIZE,
        verifyClient: (info, answer) => {
            if (isOriginAllowed(info.origin, allowOrigin)) return answer(true);
            // Said once per origin: a refused page tries again every 2 seconds
            if (!refused.has(info.origin) && refused.size < 100) log(`Refused a page of ${info.origin == "null" ? "a local file or a sandboxed frame (origin null)" : info.origin}: it is not served by this machine. To accept it: --allow-origin ${info.origin}`);
            if (refused.size < 100) refused.add(info.origin);
            answer(false, 403, "Origin not allowed");
        },
    } });
    const pages = sockets.getWss().clients;
    sockets.getWss().on('error', () => {}); // (errors of the web server are repeated there: they are handled on the web server)

    let www = options.www || [path.join(__dirname, "www"), path.join(__dirname, "..", "webapp")].find(folder => fs.existsSync(folder));
    if (www && fs.existsSync(www)) app.use(express.static(www));
    else {
        log(options.www ? `The folder ${options.www} does not exist: no web page is served, data is only relayed.` : "No webapp found next to the server: no web page is served, data is only relayed.");
        www = undefined;
    }
    // Other folders, after the webapp: at the same address, a file of the webapp comes first
    const served = [];
    for (let entry of options.serve.map(parseServed)) {
        if (!fs.existsSync(entry.folder)) { log(`The folder ${entry.folder} does not exist: it is not served.`); continue; }
        app.use(entry.url, express.static(entry.folder));
        served.push(entry);
    }

    app.ws('/', (page, request) => {
        let pageRelay = relay; // (a session's relay once it is known)
        // Without a listener, an invalid frame from one page stops the whole server
        page.on('error', (error) => {
            log(`A page was disconnected: ${error.message}`);
            if (sessions) sessions.detach(page); else relay.removePage(page);
            page.terminate();
        });
        page.on('message', (text) => { if (pageRelay) pageRelay.receive(page, text); });
        if (!sessions) {
            relay.addPage(page);
            page.on('close', () => relay.removePage(page));
            return;
        }
        // A public server: the session the page kept (?session=token), else a new one
        page.on('close', () => sessions.detach(page));
        sessions.attach(page, request.query.session).then((session) => {
            if (session) { pageRelay = session.relay; return; }
            log("No UDP port is free in the range of the sessions: a page was refused.");
            page.send(JSON.stringify({ hello: { readOnly: true, senders: {}, session: { error: "Every UDP port of this server is taken: try again later." } } }));
            page.close(1013, "No free UDP port");
        }, (error) => { log(`A session could not be opened: ${error.message}`); page.close(1011, "Session not opened"); });
    });

    // ---- HTTPS: a plain HTTP port that redirects, serves the challenges of the certificate's renewal; certificates read again
    let redirect = null, certificateTimer = null;
    if (tls && options.httpPort) {
        const plain = express();
        if (options.acmeWebroot) plain.use("/.well-known/acme-challenge", express.static(path.join(options.acmeWebroot, ".well-known", "acme-challenge")));
        plain.use((request, response) => {
            const host = (request.headers.host || options.publicHost || "").replace(/:\d+$/, "");
            const port = web.address() && web.address().port != 443 ? ":" + web.address().port : "";
            response.redirect(301, `https://${host}${port}${request.originalUrl}`);
        });
        redirect = http.createServer(plain);
    }
    if (tls) {
        certificateTimer = setInterval(() => {
            try {
                const next = { cert: fs.readFileSync(options.tlsCert), key: fs.readFileSync(options.tlsKey) };
                if (next.cert.equals(credentials.cert) && next.key.equals(credentials.key)) return;
                web.setSecureContext(next);
                credentials = next;
                log("HTTPS certificate read again (renewed)");
            }
            catch (e) { log(`HTTPS certificate not read again: ${e.message}`); }
        }, CERTIFICATE_CHECK_MS);
        if (certificateTimer.unref) certificateTimer.unref();
    }

    // ---- Start: every port, or nothing
    return new Promise((resolve, reject) => {
        let udpPort = null, waiting = 2 + (redirect ? 1 : 0), started = false, stopped = false;

        function close() {
            stopped = true;
            clearInterval(certificateTimer);
            for (let page of pages) page.terminate();
            const shut = (server) => new Promise(done => { if (server && server.listening) server.close(done); else done(); });
            return Promise.all([shut(web), shut(redirect), relay ? relay.close() : sessions.close()]);
        }
        function failed(message) {
            if (stopped) return;
            close();
            reject(new Error(message));
        }
        function listening() {
            if (stopped) return close(); // another port failed meanwhile: this one must not stay open
            if (--waiting > 0) return;
            started = true;
            resolve({ port: web.address().port, udpPort, www, served, sessions, httpPort: redirect ? redirect.address().port : null, close });
        }
        const onError = (server, what, port, argument) => server.on('error', (error) => {
            // An error before every port is open means the server cannot start; after, it is only reported
            if (started) return log(`Error (${what}): ${error.message}`);
            failed(describeListenError(error, what, port, argument));
        });

        if (relay) relay.listen().then((port) => { udpPort = port; listening(); }, (error) => failed(error.message));
        else sessions.start().then(listening, (error) => failed(error.message));
        web.listen(options.port, options.host || undefined, listening);
        onError(web, tls ? "web page and WebSocket, HTTPS" : "web page and WebSocket", options.port, "--port");
        if (redirect) {
            redirect.listen(options.httpPort, options.host || undefined, listening);
            onError(redirect, "HTTP redirection", options.httpPort, "--http-port");
        }
    });
}

function main() {
    let parsed = parseArguments(process.argv.slice(2));
    if (parsed.help) return console.log(helpText());
    if (parsed.version) return console.log(require('./package.json').version);
    if (parsed.error) {
        console.error(`${parsed.error}\nOptions: --help`);
        process.exit(2);
    }
    startServer(parsed.options).then((server) => {
        let address = parsed.options.publicHost || parsed.options.host || "127.0.0.1";
        if (address == "0.0.0.0" || address == "::") address = "127.0.0.1";
        console.log("Teleplot server started");
        let secure = !!parsed.options.tlsCert;
        let url = `${secure ? "https" : "http"}://${address.includes(":") ? `[${address}]` : address}${server.port == (secure ? 443 : 80) ? "" : ":" + server.port}`;
        // Stopped by the system (systemd, a deploy): the sessions are written so that the next start reads them back
        for (let signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => server.close().then(() => process.exit(0)));
        if (server.sessions) {
            console.log(`Open your browser at ${url}: each visitor gets a UDP port of ${parsed.options.sessions}`);
            return;
        }
        if (server.www) console.log(`Open your browser at ${url}`);
        for (let entry of server.served) console.log(`Serving ${entry.folder} at ${url}${entry.url}`);
        console.log(`Send telemetry with a "key:value" UDP packet to 127.0.0.1:${server.udpPort}`);
        console.log(`Example:`);
        console.log(`\t BASH: echo "myData:1234" | nc -u -w0 127.0.0.1 ${server.udpPort}`);
    }, (error) => {
        console.error(error.message);
        process.exit(1);
    });
}

module.exports = { startServer, parseArguments, parseServed, isOriginAllowed, helpText, DEFAULTS };
if (require.main === module) main();
