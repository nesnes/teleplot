// End to end: starts VS Code with the extension of this folder (not installed) and runs suite.js in it, in a profile of its own (a
// window opens for a few seconds). No dependency: VS Code runs the file given by --extensionTestsPath itself.
//   node tests/e2e/run.js [--vsix teleplot-2.0.0.vsix] [path to the VS Code executable]
// --vsix: the extension as packaged (unzipped), instead of this folder. Default executable: VS Code of /Applications on macOS, "code"
// elsewhere. TELEPLOT_TEST_SCREENSHOT=file.png: a picture of the window with the robot sample (macOS). Not run by test.sh nor CI (it needs a display): run it before a release.
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const dgram = require("dgram");

const args = process.argv.slice(2);
const vsix = args[0] == "--vsix" ? path.resolve(args.splice(0, 2)[1]) : null;
const executable = args[0] || (process.platform == "darwin" ? "/Applications/Visual Studio Code.app/Contents/MacOS/Code" : "code");

async function freeUdpPort() {
    const socket = dgram.createSocket("udp4");
    await new Promise((done) => socket.bind(0, "127.0.0.1", done));
    const port = socket.address().port;
    await new Promise((done) => socket.close(done));
    return port;
}

(async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "teleplot-e2e-"));
    const user = path.join(root, "user"), workspace = path.join(root, "workspace"), results = path.join(root, "results.txt");
    fs.mkdirSync(path.join(user, "User"), { recursive: true });
    fs.mkdirSync(workspace);
    let extension = path.join(__dirname, "..", "..");
    if (vsix) { // (a VSIX is a zip: its extension/ folder is what VS Code installs)
        const unzipped = path.join(root, "vsix");
        fs.mkdirSync(unzipped);
        require("child_process").execFileSync(process.platform == "win32" ? "tar" : "unzip", process.platform == "win32" ? ["-xf", vsix, "-C", unzipped] : ["-q", vsix, "-d", unzipped]);
        extension = path.join(unzipped, "extension");
        // The suite runs from inside the extension: VS Code gives a file the API of the extension it is in (the dialogs it replaces
        // must be those the extension calls)
        fs.mkdirSync(path.join(extension, "tests", "e2e"), { recursive: true });
        for (const file of ["suite.js", "window-id.swift"]) fs.copyFileSync(path.join(__dirname, file), path.join(extension, "tests", "e2e", file));
    }
    // A free UDP port: a Teleplot (V1 or V2) running on this machine keeps 47269
    const udpPort = await freeUdpPort();
    fs.writeFileSync(path.join(user, "User", "settings.json"), JSON.stringify({ "teleplot.udpPort": udpPort, "security.workspace.trust.enabled": false, "workbench.startupEditor": "none", "window.newWindowDimensions": "maximized", "workbench.secondarySideBar.defaultVisibility": "hidden" }));
    const codeArgs = [
        workspace, "--extensionDevelopmentPath=" + extension, "--extensionTestsPath=" + path.join(extension, "tests", "e2e", "suite.js"),
        "--user-data-dir=" + user, "--extensions-dir=" + path.join(root, "extensions"),
        "--disable-workspace-trust", "--skip-welcome", "--skip-release-notes", "--disable-gpu-sandbox", "--new-window",
    ];
    const env = Object.assign({}, process.env, { TELEPLOT_TEST: "1", TELEPLOT_TEST_RESULTS: results, TELEPLOT_TEST_PACKAGES: path.join(__dirname, "..", "..", "..") });
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(executable, codeArgs, { env, stdio: "inherit" });
    child.on("exit", (code) => {
        if (fs.existsSync(results)) process.stdout.write("\n" + fs.readFileSync(results, "utf8"));
        else console.log("No results: the suite did not run.");
        fs.rmSync(root, { recursive: true, force: true });
        process.exit(code || 0);
    });
})();
