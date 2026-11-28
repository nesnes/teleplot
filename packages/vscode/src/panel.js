// The Teleplot panel: one webview with the webapp (doc/vscode.md). What the page cannot do in a webview is done here: the UDP relay of
// the server, serial ports and settings (host-core.js), files, dialogs and the clipboard (VS Code). Messages with the webview:
// doc/vscode.md "Bridge messages" (webview/bridge.js).
const vscode = require("vscode");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { buildHtml } = require("./html");
const { createHostCore } = require("./host-core");

const VIEW_TYPE = "teleplot";
const STORAGE_KEY = "teleplot.storage";     // Settings of the webapp (what it keeps in localStorage in a browser)
const GRANTS_KEY = "teleplot.serialGrants"; // Serial ports the user chose (Web Serial's permissions)
const BAUD_RATES = [115200, 9600, 19200, 38400, 57600, 74880, 230400, 250000, 460800, 500000, 921600, 1000000, 2000000];
// A baud rate typed in: a whole number of bits per second, else null (as the Sources panel of the page)
function baudRateOf(text) {
    const rate = Number(String(text).trim());
    return Number.isInteger(rate) && rate >= 1 && rate <= 100000000 ? rate : null;
}
const FILE_FILTERS = { "Teleplot files": ["teleplot", "txt", "csv", "zip"], "All files": ["*"] };

// The webapp and the relay: copied into the extension by build.sh, else (running from the repository) the folders next to it
function resolveParts(extensionPath) {
    const first = (...candidates) => candidates.find((candidate) => fs.existsSync(candidate));
    return {
        webapp: first(path.join(extensionPath, "webapp"), path.join(extensionPath, "..", "webapp")),
        relay: first(path.join(extensionPath, "server", "relay.js"), path.join(extensionPath, "..", "server", "relay.js")),
        webview: path.join(extensionPath, "webview"),
    };
}

class TeleplotPanel {
    // context: the extension's; panel: a WebviewPanel (new, or restored by VS Code); hooks: { status(state), log(line), disposed() }
    constructor(context, panel, hooks) {
        this.context = context;
        this.panel = panel;
        this.hooks = hooks;
        this.parts = resolveParts(context.extensionPath);
        this.disposed = false;
        const config = () => vscode.workspace.getConfiguration("teleplot");
        this.core = createHostCore({
            post: (message) => this.post(message),
            createRelay: (options) => require(this.parts.relay).createRelay(options),
            relay: () => ({ udpPort: config().get("udpPort", 47269), cmdPort: config().get("commandPort", 47268), readOnly: config().get("readOnly", false) }),
            log: hooks.log,
            onPortTaken: (port) => this.offerServer(port),
            loadSerialport: () => require("serialport"),
            choosePort: (devices) => this.choosePort(devices),
            grants: {
                get: () => context.globalState.get(GRANTS_KEY, []),
                set: (keys) => context.globalState.update(GRANTS_KEY, keys.slice(-100)),
            },
            storage: {
                get: () => context.globalState.get(STORAGE_KEY, {}),
                set: (stored) => context.globalState.update(STORAGE_KEY, stored),
            },
            status: hooks.status,
        });

        const webview = panel.webview;
        webview.options = {
            enableScripts: true,
            localResourceRoots: [vscode.Uri.file(this.parts.webapp), vscode.Uri.file(this.parts.webview)],
        };
        panel.iconPath = vscode.Uri.file(path.join(context.extensionPath, "images", "logo-color.png"));
        webview.html = this.html(config());
        this.subscriptions = [
            webview.onDidReceiveMessage((message) => this.receive(message)),
            panel.onDidDispose(() => this.dispose()),
        ];
    }

    html(config) {
        const webview = this.panel.webview;
        const index = fs.readFileSync(path.join(this.parts.webapp, "index.html"), "utf8");
        return buildHtml(index, {
            webappUri: webview.asWebviewUri(vscode.Uri.file(this.parts.webapp)).toString(),
            bridgeUri: webview.asWebviewUri(vscode.Uri.file(path.join(this.parts.webview, "bridge.js"))).toString(),
            cspSource: webview.cspSource,
            connect: ["ws:", "wss:"], // (Teleplot servers added in the Sources panel, and the one used when the UDP port is taken)
            boot: {
                storage: this.context.globalState.get(STORAGE_KEY, {}),
                serial: this.core.serial.available,
                serialUnavailable: this.core.serial.unavailable,
                udpPort: config.get("udpPort", 47269),
                test: !!process.env.TELEPLOT_TEST,
            },
        });
    }

    post(message) {
        if (!this.disposed) this.panel.webview.postMessage(message);
    }

    receive(message) {
        if (!message || typeof message.t != "string") return;
        if (this.core.receive(message)) return;
        const t = message.t;
        if (t == "file.save") this.saveFile(message);
        else if (t == "file.choose") this.core.reply(message.id, () => this.chooseFiles(message.multiple));
        else if (t == "clipboard") vscode.env.clipboard.writeText(String(message.text));
        else if (t == "probe" && this.__probe) this.__probe(message);
    }

    // Said once per panel: the UDP port is taken, most likely by a Teleplot server; its page can be read instead
    async offerServer(udpPort) {
        const use = "Use the running server", settings = "Choose another port";
        const choice = await vscode.window.showWarningMessage(`Teleplot: UDP port ${udpPort} is already used by another program, maybe a Teleplot server. Teleplot keeps trying it.`, use, settings);
        if (choice == settings) vscode.commands.executeCommand("workbench.action.openSettings", "teleplot.udpPort");
        if (choice != use) return;
        // (in a remote window the server runs on the remote machine: VS Code forwards its port)
        const external = await vscode.env.asExternalUri(vscode.Uri.parse("http://127.0.0.1:8080"));
        const match = /^(.*?)(?::(\d+))?$/.exec(external.authority);
        this.post({ t: "command", name: "useServer", address: match[1], port: Number(match[2]) || (external.scheme == "https" ? 443 : 80) });
    }

    // ---- Serial ports
    async choosePort(devices) {
        const remote = vscode.env.remoteName ? " In a remote window, the ports are those of the remote machine." : "";
        if (!devices.length) {
            vscode.window.showInformationMessage("Teleplot: no serial port was found. Is the device plugged in?" + remote);
            return undefined;
        }
        const chosen = await vscode.window.showQuickPick(devices.map((device) => ({ label: device.label, description: device.detail, device })), {
            title: "Teleplot: read a serial port", placeHolder: "The port of the device." + remote,
        });
        return chosen && chosen.device;
    }
    // The command "Read a serial port": a port, then its speed
    async addSerial() {
        const serial = this.core.serial;
        if (!serial.available) { vscode.window.showWarningMessage("Teleplot: " + serial.unavailable); return; }
        const port = await serial.request([]);
        if (!port) return;
        const items = BAUD_RATES.map((rate) => ({ label: String(rate), description: rate == 115200 ? "the most common" : "" })).concat([{ label: "Other…", description: "any speed the board uses", other: true }]);
        const baud = await vscode.window.showQuickPick(items, { title: "Teleplot: speed of " + port.path, placeHolder: "Baud rate" });
        if (!baud) return;
        let rate = Number(baud.label);
        if (baud.other) {
            const typed = await vscode.window.showInputBox({
                title: "Teleplot: speed of " + port.path, prompt: "Baud rate (bits per second)", value: "115200",
                validateInput: (text) => baudRateOf(text) ? null : "A whole number of bits per second, ex: 250000",
            });
            if (!typed) return;
            rate = baudRateOf(typed);
        }
        await this.core.ready;
        this.post({ t: "command", name: "serial", port, baudRate: rate });
    }

    // ---- Files
    async saveFile(message) {
        const name = String(message.name || "teleplot");
        const folder = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0];
        const ext = /\.(teleplot\.txt|teleplot\.csv|teleplot|zip|csv|txt)$/.exec(name);
        const uri = await vscode.window.showSaveDialog({
            defaultUri: folder ? vscode.Uri.joinPath(folder.uri, name) : vscode.Uri.file(path.join(os.homedir(), name)),
            filters: ext ? { [ext[1]]: [ext[1].replace(/^.*\./, "")], "All files": ["*"] } : undefined,
            title: "Teleplot: save " + name,
        });
        if (!uri) return;
        try {
            await vscode.workspace.fs.writeFile(uri, message.data);
            vscode.window.showInformationMessage("Teleplot: saved " + (uri.scheme == "file" ? uri.fsPath : uri.toString()));
        }
        catch (error) { vscode.window.showErrorMessage("Teleplot: could not write " + uri.toString() + ": " + error.message); }
    }
    async chooseFiles(multiple) {
        const uris = await vscode.window.showOpenDialog({ canSelectMany: !!multiple, title: "Teleplot: open a file", filters: FILE_FILTERS });
        return uris ? this.readFiles(uris) : [];
    }
    async readFiles(uris) {
        const files = [];
        // (a copy: what readFile gives can be a view of a bigger buffer, which a message to the webview does not carry as it is)
        for (const uri of uris) files.push({ name: path.posix.basename(uri.path), type: "", data: new Uint8Array(await vscode.workspace.fs.readFile(uri)) });
        return files;
    }
    // Opens files of VS Code (the Explorer, a custom editor) in the page: the Export and import panel says what they hold
    async openUris(uris) {
        const files = await this.readFiles(uris);
        await this.core.ready;
        this.post({ t: "file.open", files });
    }

    // ---- Commands of VS Code
    async command(name) {
        await this.core.ready;
        this.post({ t: "command", name });
    }

    reveal() { this.panel.reveal(); }

    dispose() {
        if (this.disposed) return;
        this.disposed = true;
        this.core.dispose();
        for (const subscription of this.subscriptions) subscription.dispose();
        this.hooks.disposed();
    }
}

module.exports = { TeleplotPanel, VIEW_TYPE, FILE_FILTERS, resolveParts };
