// What the bridge gives the webapp besides data (host.js): files to save and to open, settings kept by the extension, the clipboard,
// the theme of VS Code; and the page of the webview (src/html.js)
const test = require("../../teleplot-js/tests/helpers/mini-test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { sleep, until, startSession, loadBridge } = require("./helpers");
const { buildHtml } = require("../src/html");
const { createRelayPage } = require("../src/relay-page");

test("host: a file the webapp saves is posted whole (its parts joined); files chosen in VS Code come back as File objects", async () => {
    const chosen = [{ name: "run.teleplot.txt", type: "", data: new TextEncoder().encode("a:1\n") }];
    const s = await startSession({ onUnhandled: (message, bridge) => { if (message.t == "file.choose") bridge.deliver({ t: "reply", id: message.id, result: chosen }); } });
    try {
        s.bridge.host.saveFile(["a:1\n", new Uint8Array([98, 58, 50, 10])], "run.teleplot.txt", "text/plain");
        await until(() => s.unhandled.some((m) => m.t == "file.save"), "the save");
        const saved = s.unhandled.find((m) => m.t == "file.save");
        assert.equal(saved.name, "run.teleplot.txt");
        assert.equal(new TextDecoder().decode(saved.data), "a:1\nb:2\n");
        const files = await s.bridge.host.chooseFiles({ multiple: true });
        assert.equal(files.length, 1);
        assert.ok(files[0] instanceof File);
        assert.equal(files[0].name, "run.teleplot.txt");
        assert.equal(await files[0].text(), "a:1\n");
        assert.equal(s.unhandled.find((m) => m.t == "file.choose").multiple, true);
    } finally { await s.stop(); }
});

test("host: files VS Code opens before the webapp is ready wait for it, then go where a drop goes", async () => {
    const s = await startSession();
    try {
        s.bridge.deliver({ t: "file.open", files: [{ name: "a.teleplot", type: "", data: new Uint8Array([1, 2]) }] });
        await sleep(10);
        const given = [];
        s.bridge.host.openFiles = (files) => given.push(...files); // (what main.js does once mounted)
        assert.equal(given.length, 1);
        assert.equal(given[0].name, "a.teleplot");
        assert.equal(given[0].size, 2);
        s.bridge.deliver({ t: "file.open", files: [{ name: "b.teleplot.csv", type: "", data: new Uint8Array([3]) }] });
        await until(() => given.length == 2, "the next one");
    } finally { await s.stop(); }
});

test("host: settings come with the page and are kept by the extension; copy goes to the clipboard of VS Code", async () => {
    const s = await startSession({ storage: { "teleplot.dataSettings": '{"window":0}' } });
    try {
        const storage = s.bridge.host.storage();
        assert.equal(storage.getItem("teleplot.dataSettings"), '{"window":0}');
        assert.equal(storage.getItem("nothing"), null);
        storage.setItem("teleplot.helpTab", "reference");
        assert.equal(storage.getItem("teleplot.helpTab"), "reference");
        await until(() => s.stored.value["teleplot.helpTab"] == "reference", "kept");
        assert.equal(s.stored.value["teleplot.dataSettings"], '{"window":0}', "the others stay");
        storage.removeItem("teleplot.helpTab");
        await until(() => !("teleplot.helpTab" in s.stored.value), "forgotten");
        s.bridge.host.copyText("ATTR|kp|write");
        await until(() => s.unhandled.some((m) => m.t == "clipboard"), "the copy");
        assert.equal(s.unhandled.find((m) => m.t == "clipboard").text, "ATTR|kp|write");
    } finally { await s.stop(); }
});

test("host: the theme is the one of VS Code, and follows it", () => {
    const dark = loadBridge({}, { theme: "vscode-dark", navigator: {} });
    assert.equal(dark.document.documentElement.dataset.theme, "dark");
    assert.equal(dark.host.ownsTheme, true);
    assert.equal(dark.host.name, "VS Code");
    dark.setTheme("vscode-light");
    assert.equal(dark.document.documentElement.dataset.theme, "light");
    dark.setTheme("vscode-high-contrast");
    assert.equal(dark.document.documentElement.dataset.theme, "dark");
    dark.setTheme("vscode-high-contrast-light");
    assert.equal(dark.document.documentElement.dataset.theme, "light");
    assert.deepEqual(dark.state, { teleplot: 2 }, "a state: the panel comes back after a reload");
});

test("html: the webapp's page with its base, a policy, the boot values and the bridge first; every script has the nonce", () => {
    const index = fs.readFileSync(path.join(__dirname, "..", "..", "webapp", "index.html"), "utf8");
    const html = buildHtml(index, {
        webappUri: "https://file+.vscode-resource.vscode-cdn.net/ext/webapp", bridgeUri: "https://file+.vscode-resource.vscode-cdn.net/ext/webview/bridge.js",
        cspSource: "https://*.vscode-cdn.net", connect: ["ws:", "wss:"], boot: { storage: { x: "</script><script>alert(1)" }, serial: true },
    });
    assert.match(html, /<base href="https:\/\/file\+\.vscode-resource\.vscode-cdn\.net\/ext\/webapp\/">/);
    const nonce = /'nonce-([A-Za-z0-9]+)'/.exec(html)[1];
    const scripts = html.match(/<script\b[^>]*>/g);
    assert.ok(scripts.length >= 20, String(scripts.length));
    for (const tag of scripts) assert.ok(tag.includes(`nonce="${nonce}"`), tag);
    const order = scripts.map((tag) => (/src="([^"]*)"/.exec(tag) || [, "(inline)"])[1]);
    assert.deepEqual(order.slice(0, 4), ["(inline)", "https://file+.vscode-resource.vscode-cdn.net/ext/webview/bridge.js", "libs/teleplot-js.js", "host.js"], "boot, bridge, library, host");
    const csp = /Content-Security-Policy" content="([^"]*)"/.exec(html)[1];
    for (const part of ["default-src 'none'", "'unsafe-eval'", "worker-src blob:", "img-src https://*.vscode-cdn.net data: blob:", "connect-src https://*.vscode-cdn.net data: blob: ws: wss:"]) assert.ok(csp.includes(part), part);
    assert.equal(html.includes("</script><script>alert(1)"), false, "boot values cannot end the script");
    assert.ok(html.includes("\\u003c/script>\\u003cscript>alert(1)"));
});

test("relay page: what waits is what was posted and not acknowledged", () => {
    const posted = [];
    const page = createRelayPage((m) => posted.push(m));
    page.send("hello", { binary: false });
    const pool = Buffer.alloc(100);
    page.send(pool.subarray(10, 14), { binary: true });
    assert.equal(page.bufferedAmount, 5 + 4);
    assert.deepEqual(posted.map((m) => [m.t, m.seq]), [["ws.text", 1], ["ws.binary", 2]]);
    assert.equal(posted[1].data.buffer.byteLength, 4, "a copy, not the pool");
    page.ack(1);
    assert.equal(page.bufferedAmount, 4);
    page.ack(2);
    assert.equal(page.bufferedAmount, 0);
    page.close();
    page.send("late", { binary: false });
    assert.equal(posted.length, 2);
});
