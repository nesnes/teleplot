// Teleplot V2 for VS Code (doc/vscode.md): the webapp in a webview, UDP and serial ports through the extension.
// Started by the command "Teleplot: Start teleplot session" (teleplot.start, as in V1) or the status bar; nothing is bound before.
const vscode = require("vscode");
const { TeleplotPanel, VIEW_TYPE, FILE_FILTERS } = require("./src/panel");
const { createUploadWatcher } = require("./src/uploads");
const { MANUAL_TEXT } = require("./src/serial-host");

let panel = null; // One panel at a time: each webview would hold its own copy of the data
let statusBar = null;
let output = null;

function log(line) {
    if (!output) output = vscode.window.createOutputChannel("Teleplot");
    output.appendLine(line);
}

function formatRate(rate) {
    if (rate >= 10000) return Math.round(rate / 1000) + "k/s";
    if (rate >= 1000) return (rate / 1000).toFixed(1) + "k/s";
    return rate + "/s";
}

function showStatus(state) {
    if (!statusBar) return;
    if (!state) {
        statusBar.text = "$(graph-line) Teleplot";
        statusBar.tooltip = "Start Teleplot";
        return;
    }
    statusBar.text = state.receiving ? `$(graph-line) Teleplot ${formatRate(state.rate)}` : "$(circle-slash) Teleplot: not receiving";
    statusBar.tooltip = (state.receiving ? `${state.rate} packets and lines per second` : "Reception is off: what devices send is not kept") +
        (state.commands ? "\nCommands to devices: on" : "") + "\nShow Teleplot";
}

function attach(context, webviewPanel) {
    panel = new TeleplotPanel(context, webviewPanel, {
        status: showStatus,
        log,
        disposed: () => {
            panel = null;
            showStatus(null);
            vscode.commands.executeCommand("setContext", "teleplot.running", false);
        },
    });
    vscode.commands.executeCommand("setContext", "teleplot.running", true);
    return panel;
}

// The panel, created when there is none (in the column of the active editor, as V1)
function show(context) {
    if (panel) { panel.reveal(); return panel; }
    const column = vscode.window.activeTextEditor ? vscode.window.activeTextEditor.viewColumn : undefined;
    const webviewPanel = vscode.window.createWebviewPanel(VIEW_TYPE, "Teleplot", column || vscode.ViewColumn.One, {
        enableScripts: true,
        retainContextWhenHidden: true, // (data keeps coming while the tab is behind another)
    });
    return attach(context, webviewPanel);
}

// .teleplot and .teleplot.txt files opened from the Explorer: imported in the Teleplot panel; the editor VS Code opened for them closes
class FileEditor {
    constructor(context) { this.context = context; }
    openCustomDocument(uri) { return { uri, dispose() {} }; }
    resolveCustomEditor(document, webviewPanel) {
        webviewPanel.webview.html = "<!DOCTYPE html><html><body style='font-family: sans-serif; padding: 1rem'>Opened in the Teleplot panel.</body></html>";
        show(this.context).openUris([document.uri]).catch((error) => vscode.window.showErrorMessage("Teleplot: " + error.message));
        setTimeout(() => webviewPanel.dispose(), 0);
    }
}

function activate(context) {
    statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
    statusBar.command = "teleplot.start";
    showStatus(null);
    statusBar.show();
    context.subscriptions.push(statusBar);

    const command = (name, run) => context.subscriptions.push(vscode.commands.registerCommand(name, run));
    command("teleplot.start", () => { show(context); });
    command("teleplot.openFile", async (uri, uris) => {
        let chosen = Array.isArray(uris) && uris.length ? uris : (uri instanceof vscode.Uri ? [uri] : null);
        if (!chosen) {
            chosen = await vscode.window.showOpenDialog({ canSelectMany: true, title: "Teleplot: open a file", filters: FILE_FILTERS });
            if (!chosen) return;
        }
        await show(context).openUris(chosen);
    });
    command("teleplot.connectSerial", () => show(context).addSerial());
    command("teleplot.releaseSerial", () => {
        if (!panel) return;
        const closed = panel.core.serial.release("manual", MANUAL_TEXT, true);
        vscode.window.setStatusBarMessage(closed.length ? `Teleplot: ${closed.join(", ")} released for an upload` : "Teleplot: no serial port is open", 4000);
    });
    command("teleplot.record", () => panel && panel.command("record"));
    command("teleplot.commands", () => panel && panel.command("commands"));

    // Uploads that need the serial ports: tasks, commands of the terminal, VS Code in the background (doc/vscode.md "Flashing a board")
    const config = () => vscode.workspace.getConfiguration("teleplot.serial");
    const uploads = createUploadWatcher({
        release: (id, text) => panel ? panel.core.serial.release(id, text) : [],
        resume: (id) => panel && panel.core.serial.resume(id),
        pattern: () => config().get("uploadPattern", ""),
        enabled: () => config().get("releaseForUploads", true),
        background: () => config().get("releaseInBackground", false),
        said: (text) => vscode.window.setStatusBarMessage(text, 4000),
    });
    context.subscriptions.push(
        vscode.tasks.onDidStartTask((event) => uploads.taskStarted(event.execution, event.execution.task)),
        vscode.tasks.onDidEndTask((event) => uploads.taskEnded(event.execution)),
        vscode.window.onDidChangeWindowState((state) => uploads.focusChanged(state.focused)),
    );
    if (vscode.window.onDidStartTerminalShellExecution) { // (VS Code 1.93: commands of the terminal, with its shell integration)
        context.subscriptions.push(
            vscode.window.onDidStartTerminalShellExecution((event) => uploads.commandStarted(event.execution, event.execution.commandLine && event.execution.commandLine.value)),
            vscode.window.onDidEndTerminalShellExecution((event) => uploads.commandEnded(event.execution)),
        );
    }

    // After a reload of the window: the panel comes back (empty: the data was in the page)
    context.subscriptions.push(vscode.window.registerWebviewPanelSerializer(VIEW_TYPE, {
        async deserializeWebviewPanel(webviewPanel) {
            if (panel) { webviewPanel.dispose(); panel.reveal(); return; }
            attach(context, webviewPanel);
        },
    }));
    for (const viewType of ["teleplot.file", "teleplot.textFile"]) {
        context.subscriptions.push(vscode.window.registerCustomEditorProvider(viewType, new FileEditor(context), { supportsMultipleEditorsPerDocument: true }));
    }

    // What the tests of the extension reach (tests/e2e): only when they run it
    if (process.env.TELEPLOT_TEST) return { panel: () => panel, show: () => show(context), probe, uploads };
}

// Asks the page what it holds (bridge.js answers only in the tests)
function probe(what) {
    return new Promise((resolve, reject) => {
        if (!panel) return reject(new Error("no panel"));
        const id = Math.random().toString(36).slice(2);
        const timer = setTimeout(() => reject(new Error("no answer to the probe " + what)), 5000);
        panel.__probe = (message) => { if (message.id == id) { clearTimeout(timer); resolve(message.result); } };
        panel.post({ t: "probe", id, what });
    });
}

function deactivate() {
    if (panel) panel.dispose();
}

module.exports = { activate, deactivate };
