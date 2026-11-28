// Runs inside VS Code (tests/e2e/run.js starts it): the real extension, its real webview and the webapp in it
const vscode = require("vscode");
const assert = require("assert");
const dgram = require("dgram");
const path = require("path");

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function until(check, what, timeout = 20000) {
    const start = Date.now();
    for (;;) {
        let value;
        try { value = await check(); } catch (e) { value = undefined; }
        if (value) return value;
        if (Date.now() - start > timeout) throw new Error("timeout waiting for " + what);
        await sleep(200);
    }
}

async function run() {
    const results = [];
    const step = async (name, fn) => {
        try { await fn(); results.push("ok   " + name); }
        catch (e) { results.push("FAIL " + name + ": " + (e && e.stack || e)); }
    };
    const extension = vscode.extensions.getExtension("alexnesnes.teleplot");
    const api = await extension.activate();
    const udpPort = vscode.workspace.getConfiguration("teleplot").get("udpPort");

    await step("the command opens the panel, the webapp runs in it and connects to the relay", async () => {
        await vscode.commands.executeCommand("teleplot.start");
        const connections = await until(async () => {
            const list = await api.probe("connections");
            return list && list.length && list[0].connected ? list : null;
        }, "the connection");
        assert.deepStrictEqual(connections[0], { type: "teleplot-server", name: "VS Code", connected: true, closeReason: "" });
        const text = await api.probe("panels");
        assert.ok(/robot sample|Open a file/i.test(text), "the welcome screen: " + text.slice(0, 300));
    });

    await step("UDP packets sent to the configured port become telemetries", async () => {
        const socket = dgram.createSocket("udp4");
        for (let i = 0; i < 5; i++) {
            await new Promise((done) => socket.send(`e2e_speed:${i}\ne2e_state:run|t`, udpPort, "127.0.0.1", done));
            await sleep(50);
        }
        socket.close();
        const names = await until(async () => {
            const list = await api.probe("telemetries");
            return list && list.includes("e2e_speed") ? list : null;
        }, "the telemetries");
        assert.ok(names.includes("e2e_state"), names.join(","));
        // Binary: a packet of the binary protocol (client 7, telemetry 1 named e2e_binary, one number)
        const { PacketBuilder } = require(path.join(process.env.TELEPLOT_TEST_PACKAGES, "teleplot-js", "tests", "helpers", "packet"));
        const packet = Buffer.from(new PacketBuilder(7).attrs(1, [[0, "e2e_binary"]]).numbers(1, 1000000000n, [[0, 2.5]]).build());
        const binary = dgram.createSocket("udp4");
        await new Promise((done) => binary.send(packet, udpPort, "127.0.0.1", done));
        binary.close();
        await until(async () => (await api.probe("telemetries") || []).includes("e2e_binary"), "the binary telemetry", 5000);
    });

    await step("a depth map in a 16-bit PNG is decoded (a Worker made from a blob: allowed by the page's policy)", async () => {
        // 3 x 1 pixels: 0, 1000, 65535 (big-endian in PNG), filter byte 0
        const zlib = require("zlib");
        const crc = (buffer) => { let c = ~0; for (const byte of buffer) { c ^= byte; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; } return ~c >>> 0; };
        const chunk = (type, data) => { const out = Buffer.alloc(12 + data.length); out.writeUInt32BE(data.length, 0); out.write(type, 4); data.copy(out, 8); out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length); return out; };
        const header = Buffer.alloc(13); header.writeUInt32BE(3, 0); header.writeUInt32BE(1, 4); header[8] = 16; header[9] = 0;
        const rows = Buffer.from([0, 0, 0, 0x03, 0xe8, 0xff, 0xff]);
        const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", zlib.deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
        const socket = dgram.createSocket("udp4");
        await new Promise((done) => socket.send("PNG|e2e_depth:" + png.toString("base64"), udpPort, "127.0.0.1", done));
        socket.close();
        await until(async () => (await api.probe("telemetries") || []).includes("e2e_depth"), "the depth map");
        const values = await api.probe("depth");
        assert.deepStrictEqual(values, [0, 1000, 65535]);
        assert.deepStrictEqual(await api.probe("errors"), []);
    });

    await step("serial ports: the native binary of serialport loads in VS Code, and the ports of this machine are listed", async () => {
        const serial = api.panel().core.serial;
        assert.strictEqual(serial.unavailable, "");
        assert.strictEqual(serial.available, true);
        const ports = await serial.refresh(false);
        assert.ok(Array.isArray(ports));
        console.log("E2E serial ports: " + ports.map((p) => p.path).join(", "));
    });

    await step("a file the page saves is written where the save dialog says; the open dialog gives the page its files", async () => {
        const folder = vscode.workspace.workspaceFolders[0].uri;
        const target = vscode.Uri.joinPath(folder, "saved.teleplot.txt");
        const showSaveDialog = vscode.window.showSaveDialog, showOpenDialog = vscode.window.showOpenDialog;
        let asked;
        vscode.window.showSaveDialog = async (options) => { asked = options; return target; };
        vscode.window.showOpenDialog = async () => [target];
        try {
            await api.probe("save");
            const text = await until(async () => Buffer.from(await vscode.workspace.fs.readFile(target)).toString(), "the file", 10000)
                .catch(async (e) => { throw new Error(e.message + "; errors in the page: " + JSON.stringify(await api.probe("errors"))); });
            assert.ok(/e2e_speed/.test(text), text.slice(0, 200));
            assert.strictEqual(path.basename(asked.defaultUri.fsPath), "e2e.teleplot.txt");
            const chosen = await api.probe("choose");
            assert.strictEqual(chosen.length, 1);
            assert.ok(chosen[0].startsWith("saved.teleplot.txt:") && /e2e_speed/.test(chosen[0]));
        }
        finally { vscode.window.showSaveDialog = showSaveDialog; vscode.window.showOpenDialog = showOpenDialog; }
    });

    await step("a task that uploads releases the serial ports while it runs, and they are read again after (doc/vscode.md \"Flashing a board\")", async () => {
        const serial = api.panel().core.serial;
        const task = new vscode.Task({ type: "shell" }, vscode.TaskScope.Workspace, "Upload", "e2e", new vscode.ShellExecution("sleep 1.5"));
        const ended = new Promise((done) => { const d = vscode.tasks.onDidEndTask((e) => { if (e.execution.task.name == "Upload") { d.dispose(); done(); } }); });
        await vscode.tasks.executeTask(task);
        await until(() => serial.releases.size == 1, "the release", 5000);
        assert.match(serial.releasedFor(), /^Released for the upload "Upload"/);
        await ended;
        await until(() => serial.releases.size == 0, "read again", 3000);
        const build = new vscode.Task({ type: "shell" }, vscode.TaskScope.Workspace, "Build", "e2e", new vscode.ShellExecution("sleep 0.5"));
        await vscode.tasks.executeTask(build);
        await sleep(300);
        assert.strictEqual(serial.releases.size, 0, "a build does not");
    });

    await step("a command of the terminal that flashes releases them too (shell integration)", async () => {
        const serial = api.panel().core.serial;
        const terminal = vscode.window.createTerminal({ name: "e2e", shellPath: "/bin/zsh" });
        terminal.show();
        const integration = await until(() => terminal.shellIntegration, "the shell integration", 15000).catch(() => null);
        if (!integration) { console.log("E2E: no shell integration in this terminal: the terminal step is not checked"); terminal.dispose(); return; }
        integration.executeCommand("sleep 1.5 # esptool.py write_flash");
        await until(() => serial.releases.size == 1, "the release", 5000);
        assert.match(serial.releasedFor(), /\(terminal\)/);
        await until(() => serial.releases.size == 0, "read again", 5000);
        terminal.dispose();
    });

    await step("the theme of VS Code is the page's", async () => {
        const theme = await api.probe("theme");
        const kind = vscode.window.activeColorTheme.kind;
        const expected = kind == vscode.ColorThemeKind.Light || kind == vscode.ColorThemeKind.HighContrastLight ? "light" : "dark";
        assert.strictEqual(theme, expected);
    });

    await step("a .teleplot.txt file opened with Teleplot goes to the Export and import panel of the page", async () => {
        const file = vscode.Uri.file(path.join(vscode.workspace.workspaceFolders[0].uri.fsPath, "run.teleplot.txt"));
        await vscode.workspace.fs.writeFile(file, Buffer.from("e2e_file:1:5\ne2e_file:2:6\n"));
        await vscode.commands.executeCommand("vscode.openWith", file, "teleplot.textFile");
        const text = await until(async () => {
            const shown = await api.probe("panels");
            return shown && shown.includes("run.teleplot.txt") ? shown : null;
        }, "the receipt of the file");
        assert.ok(/Export and import/.test(text));
    });

    await step("the robot sample runs: its dashboard (charts, 3D, camera, depth map) draws, nothing is refused or fails in the page", async () => {
        await api.probe("sample");
        const names = await until(async () => {
            const list = await api.probe("telemetries");
            return list && list.some((n) => n.startsWith("robot.depth")) ? list : null;
        }, "the telemetries of the sample");
        assert.ok(names.some((n) => n.startsWith("robot.camera")), names.join(","));
        await sleep(4000);
        const canvases = await api.probe("views");
        assert.ok(canvases >= 8, "canvases drawn: " + canvases);
        const errors = await api.probe("errors");
        assert.deepStrictEqual(errors, []);
        // TELEPLOT_TEST_SCREENSHOT=file.png: a picture of this window only (macOS, needs the right to record the screen)
        if (process.env.TELEPLOT_TEST_SCREENSHOT) {
            await vscode.commands.executeCommand("workbench.action.closeSidebar");
            await vscode.commands.executeCommand("workbench.action.closePanel");
            await vscode.commands.executeCommand("workbench.action.closeAuxiliaryBar");
            await api.probe("closePanels");
            await sleep(4000);
            const { execFileSync } = require("child_process");
            const id = execFileSync("swift", [path.join(__dirname, "window-id.swift"), "Extension Development Host"]).toString().trim();
            execFileSync("screencapture", ["-x", "-o", "-l" + id, process.env.TELEPLOT_TEST_SCREENSHOT]);
        }
    });

    await step("closing the panel frees the UDP port", async () => {
        api.panel().panel.dispose();
        await sleep(300);
        const socket = dgram.createSocket("udp4");
        await new Promise((done, failed) => { socket.once("error", failed); socket.bind(udpPort, done); });
        socket.close();
    });

    console.log("\n" + results.join("\n") + "\n");
    require("fs").writeFileSync(process.env.TELEPLOT_TEST_RESULTS, results.join("\n") + "\n");
    if (results.some((r) => r.startsWith("FAIL"))) throw new Error("e2e failed");
}

module.exports = { run };
