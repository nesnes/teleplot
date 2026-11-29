// Where the page runs: a browser tab (served by a Teleplot server, or opened as a file), or a host that embeds it and does some things
// its own way. A host (the VS Code extension: packages/vscode, doc/vscode.md) sets window.teleplotHost before this file with what it
// replaces; what it leaves out is done as in a browser:
//   name           "" in a browser, else the name of the host ("VS Code"), shown where the page says who reads the ports
//   ownsTheme      the host sets data-theme on <html> itself: the page does not follow the preference of the system
//   connect(TP)    creates the first connection (a browser: the server the page came from, see defaultServer in main.js)
//   saveFile(parts, name, type)  saves a file made of Blob parts (a browser: a download)
//   chooseFiles({multiple})      a dialog to choose files: resolves with File objects ([] or null: none). A browser: the
//                  <input type="file"> of the page
//   storage()      where small settings are kept, with the calls of localStorage (getItem, setItem). A browser: localStorage
//   copyText(text) copies a text (a browser: copyText in main.js)
//   serialUnavailable  why serial ports cannot be opened, when the host says (the Sources panel shows it)
//   target         where devices send their UDP packets {host, port, online}: on a public server (teleplot.fr, doc/online.md) the address
//                  of the session of this page, set by main.js (made reactive there); else this machine, port 47269
//   releaseSerial()    closes the serial ports for an upload by another program, until the device comes back or Reconnect (VS Code);
//                  null: the Sources panel has no "Release for upload" button
// and the webapp sets on it, once it is ready:
//   openFiles(files)  opens File objects as a drop on the page would (the Export and import panel says what they hold)
// The host's own object is kept (it can have accessors): what it does not have is added to it.
const teleplotHost = window.teleplotHost || {};
for (const [key, value] of Object.entries({
    name: "",
    ownsTheme: false,
    connect: null,
    saveFile(parts, name, type) {
        const url = URL.createObjectURL(new Blob(parts, { type }));
        const link = document.createElement("a");
        link.href = url;
        link.download = name;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
    chooseFiles: null,
    storage() { return window.localStorage; },
    copyText: null,
    serialUnavailable: "",
    target: { host: "127.0.0.1", port: 47269, online: false },
    releaseSerial: null,
    openFiles: null,
})) if (!(key in teleplotHost)) teleplotHost[key] = value;

// Opens a dialog to choose files: the host's own, or the hidden <input type="file"> given (whose change handler gets the files).
// onFiles is called with an array of File when the host chose them.
function chooseFiles(input, onFiles) {
    if (!teleplotHost.chooseFiles) return input.click();
    Promise.resolve(teleplotHost.chooseFiles({ multiple: !!input.multiple })).then((files) => {
        if (files && files.length) onFiles(Array.from(files));
    }, (error) => console.warn("Teleplot: no file could be chosen", error));
}
