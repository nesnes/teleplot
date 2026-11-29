# VS Code extension (V2)

Teleplot V1 was mostly used through its VS Code extension (`vscode/` of the tag [`v1-final`](https://github.com/nesnes/teleplot/tree/v1-final/vscode)). V2 is the same extension on
the Marketplace, built around what already exists: the webapp, the library and the relay of the server. Decided with the user
2026-11-28 (serial ports through `serialport`, same Marketplace listing), built the same day: [`packages/vscode`](../packages/vscode/README.md).

## What it is

- **Same listing:** id `alexnesnes.teleplot`, version 2.0.0: V1 users get V2 as an update. What stays: the command `teleplot.start`
  ("Teleplot: Start teleplot session", so keybindings still work), the status bar item, UDP port 47269 and the V1 text protocol. What
  changes: the page is the V2 webapp; V1's serial port list and baud selector are the Sources panel.
- **Folder:** [`packages/vscode/`](../packages/vscode/), plain JavaScript like the rest of V2 (no TypeScript, no bundler).
- **Three parts:**
  1. The *extension host* (Node, in VS Code): receives UDP with the relay of the server, opens serial ports with `serialport`, saves
     and opens files.
  2. The *webview*: [`packages/webapp`](../packages/webapp/) as it is (copied into the VSIX by `build.sh`; the folder next to it when
     run from the repository), plus the bridge (`webview/bridge.js`), loaded before the library.
  3. The *bridge*: messages between the two, wrapped so that the library sees objects it already knows: the WebSocket of a Teleplot
     server and Web Serial ports. The connection code (dating, senders, commands, serial console, a device plugged again) is not
     written again.

```
device --UDP 47269--> extension host (relay.js) --messages--> webview (webapp + teleplot-js)
device <-UDP--------  commands (telecmd)        <------------
device --USB serial-> extension host (serialport) --messages--> webview (ConnectionSerial)
```

| File | |
| --- | --- |
| `extension.js` | Commands, status bar, the one panel, its restoration after a reload, the custom editors |
| `src/panel.js` | The panel: its page, what needs VS Code (dialogs, files, clipboard, the notice of a taken port) |
| `src/host-core.js` | The extension's side of the bridge without VS Code (relay, serial ports, settings): run by the tests with the real bridge |
| `src/relay-page.js` | The webview as a page of the relay |
| `src/serial-host.js` | Serial ports for the webview, released for uploads |
| `src/uploads.js` | Which tasks and commands flash a board; VS Code in the background |
| `src/html.js` | The page of the webview: the webapp's `index.html` with its base, a policy and the bridge |
| `webview/bridge.js` | The webview's side: the socket, `navigator.serial`, `window.teleplotHost` |

## Extension host

### Telemetry over UDP: the relay of the server

The UDP part of [`packages/server/main.js`](../packages/server/main.js) is
[`packages/server/relay.js`](../packages/server/relay.js) (`createRelay(options)`: `listen()`, `close()`, `addPage(page)`,
`removePage(page)`, `receive(page, text)`): the UDP socket, senders, batches of 50 ms (`{time, packets, binary, senders, dropped}` and
one binary message, see [server.md](server.md)), commands back to the senders and raw `{cmd}` to 47268. A page is any object with
`send(data, {binary})`, `readyState` and `bufferedAmount`; `main.js` gives it its WebSockets, the extension its webview
(`src/relay-page.js`).

The webview acknowledges what it read (`ws.ack` with the number of the last message, at most every 20 ms): `bufferedAmount` is
what was posted and not acknowledged, so a webview that cannot keep up loses packets and is told (`dropped`), as a slow browser page.

The UDP socket is bound when the page first connects (after the command, the status bar, a file opened), not when VS Code starts,
and closed with the panel (as V1).

**Port already taken** (a Teleplot server, V1 or V2, or another program): the page shows why (`UDP port 47269 is used by another
program (a Teleplot server?)`, the close reason of its connection, `conn.closeReason`) and keeps trying every 2 s, so it takes the
port once it is free. The extension says it once per panel in a notification: **Use the running server** disconnects the relay
source and reads that server's WebSocket (`ws://127.0.0.1:8080` through `vscode.env.asExternalUri`, so a remote window reaches the
server of the remote machine); **Choose another port** opens the setting.

### Serial ports: `serialport`

- Dependency: `serialport` (13, with `@serialport/bindings-cpp`), only in the extension. Its prebuilt Node-API binaries for every
  system come in the package (Windows x64 / arm64 / ia32, macOS, Linux x64 / arm / arm64, glibc and musl), so **one VSIX serves every
  system** (2.9 MB): no `electron-rebuild` (what made V1 painful), no per-platform package. On a system it has no binary for, the
  Sources panel says why (`teleplotHost.serialUnavailable`) and the page has no `navigator.serial`.
- The webview gets a `navigator.serial` from the bridge with what the library uses:
  - `getPorts()`: ports chosen before (grants kept in `globalState`: USB ids and serial number, or the path of a port without USB
    ids; like Chrome's permissions, they survive a restart).
  - `requestPort({filters})`: a Quick Pick of the ports (path, manufacturer, USB ids, serial number), filtered like Web Serial.
  - `connect` / `disconnect` events (`event.target` = the port): once the page listens, the ports are listed every second and the
    webview is told what appeared or went away among the ports chosen, so a device plugged again is adopted as in Chrome (see
    [sources.md](sources.md)).
  - each port: `getInfo()` (`usbVendorId`, `usbProductId`), `path` (not in Web Serial: the library names a port without USB ids
    by it), `open({baudRate, ...})`, `close()`, `readable` / `writable` streams of `Uint8Array`. A port is one appearance of a
    device (a handle): unplugged, it is gone for good (`open` fails with `NetworkError`), plugged again it is a new port. Bytes are
    not cut into lines by the extension: `ConnectionSerial` does it.
- On macOS a port is opened by its `/dev/cu.*` name (`serialport` lists `/dev/tty.*`, which waits for the carrier).
- So [`022-connectionSerial.js`](../packages/teleplot-js/src/022-connectionSerial.js), its console, baud rate, reconnection and
  commands work unchanged. The command **Read a serial port** asks the port, then the speed (115200 first, or "Other…": any whole number of bits per second).

### Flashing a board

The complaint about V1: a board could not be flashed (PlatformIO, the Arduino IDE) while Teleplot read its port, and the port had to be
disconnected by hand before the upload and connected again after. A flasher needs the port alone: on Windows it fails ("port busy"),
on macOS and Linux both programs read it and the upload fails ("not in sync"). Decided with the user 2026-11-28: VS Code's own uploads
release the ports by themselves, and two ways for other programs (a button, and VS Code in the background).

- **Released** (`src/serial-host.js` `release(id, text)`): every open port is closed and the page told why (`serial.lost` with the
  name `AbortError`: the connection shows the text, e.g. `Released for the upload "Upload": read again when it ends`, as its error
  and is not taken for lost: not `gone`, not `closed`). While any reason holds, no port is opened: Reconnect is refused with that text,
  and ports that appear (a board in its bootloader: an ESP32-S3 has the same USB ids) are not told to the page.
- **Read again** (`resume(id)`): when the last reason ends, every port chosen before is announced again (`serial.connect`), and the
  library reads again those its connections were reading (the same connection, console and telemetries: `serialPortAppeared`, as for a
  device plugged again); a port the user disconnected stays closed. A board that came back under another path is adopted by its USB ids.
- **Uploads of VS Code** (`src/uploads.js`, setting `teleplot.serial.releaseForUploads`, on by default): a task (`tasks.onDidStartTask`
  / `onDidEndTask`) or a command of the terminal (shell integration: `window.onDidStartTerminalShellExecution` /
  `onDidEndTerminalShellExecution`, VS Code 1.93) whose name, definition or command line matches `teleplot.serial.uploadPattern`
  (default: `upload`, `uploadfs`, `flash`, `program`, `burn`, `avrdude`, `esptool`, `espflash`, `bossac`, `dfu-util`, `picotool`,
  `stm32flash`, `teensy_loader_cli`, `uf2conv`, `nrfjprog` as words), and PlatformIO's Test (it uploads), releases the ports while it
  runs; they are read again 300 ms after it ends (the board resets), whether it succeeded or not. PlatformIO does the same for its own
  monitor (`autoCloseSerialMonitor`: its Upload is a `PlatformIO` task running `platformio run --target upload`). The status bar says
  which ports were released, for 4 s.
- **Another program** (Arduino IDE 2, STM32CubeProgrammer...), which VS Code cannot see:
  - **Release for upload**: a button on a serial source of the Sources panel (`teleplotHost.releaseSerial`, message `serial.release`)
    and the command **Teleplot: Release serial ports for an upload**. The ports are read again when a device it closed goes away and
    comes back (the upload reset the board), or with Reconnect (which ends it for every port). An Uno does not go away: Reconnect.
  - **In the background** (setting `teleplot.serial.releaseInBackground`, off by default): ports released while VS Code is not the
    active window, read again when it is: switch to the Arduino IDE, upload, come back, without a click. Off by default because a
    Teleplot watched while another window is used would stop reading (a native dialog of VS Code also takes the focus).
- Checked: the flows with a fake `serialport` through the real bridge and library (`tests/serial.test.js`: an upload with a board that
  comes back under another path, an Uno, a port the user closed, the button, the button during an upload), the rules
  (`tests/uploads.test.js`: PlatformIO tasks as its extension makes them, ESP-IDF, tasks.json, terminal, not builds or monitors), and
  in VS Code (`tests/e2e`): a real task named Upload and a command of the terminal release and resume. Not checked with a real board
  and a real flasher yet.

### Files

A webview cannot download nor show a file dialog of its own:

- **Save:** what the webapp saves (`teleplotHost.saveFile(parts, name, type)`: exports, dashboards, zips) is joined into one
  `Uint8Array` in the webview and posted; the extension asks with `showSaveDialog` (in the workspace folder, filtered on the
  extension of the name), writes it with `workspace.fs` and says where.
- **Open:** `showOpenDialog`, the bytes posted back as `File` objects (`teleplotHost.chooseFiles`), which go where a drop goes:
  the Export and import panel. Bytes read by `workspace.fs` are copied before they are posted (a Node `Buffer` is a view of a
  bigger pool, which a message does not carry as it is: the page got an empty file).
- **From the Explorer:** custom editors `teleplot.file` (`*.teleplot`, the default) and `teleplot.textFile` (`*.teleplot.txt`,
  "Open With..."), and **Open a file in Teleplot** in the context menu of `.teleplot`, `.teleplot.txt`, `.csv` and `.zip`: the file
  goes to the Teleplot panel (opened if needed, `teleplotHost.openFiles`), the editor VS Code opened closes. The file joins the data
  already there, as a drop would; the Export and import panel shows its receipt.

## Webview

- **Loading** (`src/html.js`): `index.html` gets a `<base href>` = the webapp folder as a webview URI (its relative links,
  `media/pawn.stl`... work without rewriting each one, as V1 did), a Content Security Policy, `window.teleplotBoot` (settings kept,
  whether serial ports can be opened, the UDP port) and the bridge, before everything else; every script gets the nonce.
- **Content Security Policy:** `default-src 'none'`; scripts of the extension with the nonce, and `'unsafe-eval'` (Vue compiles its
  templates in the page); `style-src` with `'unsafe-inline'` (Vue sets styles); fonts, pictures and media of the extension plus
  `data:` / `blob:`; `connect-src` of the extension, `data:`, `blob:`, `ws:` and `wss:` (servers added in the Sources panel);
  `worker-src blob:` (the depth map decoder is a Worker made from a blob: without it, 16-bit PNG depth maps are decoded in the page,
  slower; the end-to-end test checks it is allowed).
- **Theme:** VS Code's classes on `body` (`vscode-light`, `vscode-dark`, `vscode-high-contrast`, `vscode-high-contrast-light`) set
  `data-theme`, followed when they change (`teleplotHost.ownsTheme`: the page does not follow the system's preference). Teleplot
  keeps its own colors otherwise.
- **Kept while hidden:** `retainContextWhenHidden` (data keeps coming when the tab is behind another). One panel at a time (each
  webview would hold its own copy of the data): a second `teleplot.start` reveals it. After a reload of the window the panel comes
  back empty (`registerWebviewPanelSerializer`; the bridge sets a state so that it does).
- **What the webapp needs from where it runs** is [`packages/webapp/host.js`](../packages/webapp/host.js) (`teleplotHost`, browser
  behavior by default; the bridge sets `window.teleplotHost` before it):

| Need | Browser | VS Code |
| --- | --- | --- |
| `name` | "" | "VS Code" (Sources panel: "VS Code · /dev/ttyACM0 · 115200 baud") |
| `connect(TP)` | `defaultServer()`: the server the page came from | `addConnectionTeleplotServer("vscode", 47269, {socket, name: "VS Code", relayedBy: "VS Code"})` |
| `saveFile(parts, name, type)` | a link with `download` | `showSaveDialog` in the extension |
| `chooseFiles({multiple})` | the page's `<input type="file">` (`chooseFiles(input, onFiles)`) | `showOpenDialog` |
| `openFiles(files)` | set by `main.js`: files to the Export and import panel | called for files of the Explorer |
| `storage()` | `localStorage` | the extension's `globalState` (a webview's `localStorage` is not kept) |
| `copyText(text)` | `copyText()` of `main.js` | `vscode.env.clipboard` |
| `ownsTheme` | false: the system's preference | true: VS Code's theme |
| `serialUnavailable` | "" | why serial ports cannot be opened, when they cannot |
| `releaseSerial()` | null (no button) | the Release for upload button of the Sources panel (see "Flashing a board") |

- **Keyboard:** the webapp's shortcuts work while the webview has focus; VS Code's own (Ctrl / Cmd + ...) keep theirs.

## Library

- `TELEPLOT.connection.addConnectionTeleplotServer(address, port, {socket, name, relayedBy})`: `socket(url)` returns an object
  shaped like a WebSocket (`send`, `close`, `binaryType`, `readyState`, `onopen` / `onmessage` / `onclose` / `onerror`), called for
  each try; `name` replaces `address:port`; `relayedBy` is shown by the Sources panel ("UDP port 47269, relayed by VS Code", badge
  UDP). `conn.closeReason`: the `reason` of the last close event (shown instead of "Cannot be reached").
- `ConnectionSerial.portName(port)`: a port without USB ids is named by its `path` when the host gives one.

## Bridge messages

All messages are objects `{t: type, ...}`; bytes are `Uint8Array` (cloned by VS Code, no base64). Requests of the webview carry an
`id`, answered `{t: "reply", id, result}` or `{t: "reply", id, error: {name, message}}`.

| From | `t` | Content |
| --- | --- | --- |
| webview | `ready` | the webapp made its first connection: commands and files of VS Code can be posted |
| webview | `ws.connect` / `ws.close` | the library opens / closes its socket |
| extension | `ws.open` / `ws.closed` | the relay's page is open / could not be (`reason`) |
| extension | `ws.text` / `ws.binary` | a message of the relay (`data`), numbered (`seq`) |
| webview | `ws.ack` | read up to `seq` |
| webview | `ws.send` | a text of the page for the relay (commands) |
| webview | `serial.request` / `serial.granted` / `serial.watch` | choose a port (`filters`) / ports chosen before / start telling ports that come and go |
| webview | `serial.open` / `serial.close` / `serial.write` | `{handle, options}` / `{handle}` / `{handle, data}` |
| webview | `serial.release` | the Release for upload button |
| webview | `serial.signals` | `{handle, signals: {dtr, rts}}`: the control lines (the console's reset) |
| extension | `serial.data` / `serial.lost` | bytes read / the port closed by itself (`message`, `name`: `NetworkError` lost, `AbortError` released) |
| extension | `serial.connect` / `serial.disconnect` | a port chosen before appeared (`port`) / went away (`handle`) |
| webview | `file.save` | `{name, type, data}` |
| webview | `file.choose` | the open dialog (`multiple`), answered with `[{name, type, data}]` |
| extension | `file.open` | files to open (`files`) |
| webview | `store.set` | `{key, value}` (`value` null: removed); every value came with the page |
| webview | `clipboard` | `{text}` |
| webview | `status` | every second: `{rate, receiving, commands}` for the status bar |
| extension | `command` | `name`: `record`, `commands`, `serial` (`port`, `baudRate`), `useServer` (`address`, `port`) |
| both | `probe` | the end-to-end tests only (`boot.test`): what the page holds, errors, the robot sample |

## VS Code itself

- **Commands:** `teleplot.start` (kept), `teleplot.openFile` (a dialog, or the files of the Explorer's context menu),
  `teleplot.connectSerial` ("Read a serial port"), `teleplot.releaseSerial` ("Release serial ports for an upload"), `teleplot.record` (reception on / off) and `teleplot.commands` (CMD on / off),
  the last three in the Command Palette while Teleplot runs (`teleplot.running`).
- **Settings:** `teleplot.udpPort` (47269), `teleplot.commandPort` (47268, raw commands of V1 pages), `teleplot.readOnly`,
  `teleplot.serial.releaseForUploads` (true), `teleplot.serial.uploadPattern` ("": the default), `teleplot.serial.releaseInBackground`
  (false): see "Flashing a board".
- **Status bar:** "Teleplot" as in V1; while running, the rate (`Teleplot 8/s`: packets and lines per second) or "Teleplot: not
  receiving"; click = show the panel.
- **Activation:** `onStartupFinished` only creates the status bar item (no socket, no webview); the rest on command, custom editor or
  restored panel.
- **Remote windows (SSH, WSL, containers):** the extension runs on the remote machine (`extensionKind: workspace`). UDP is received
  there, which is what a program running there needs; serial ports are those of the remote machine (the Quick Pick says so). A USB
  device plugged into the local computer of a remote window is not reachable in this version.

## Build, tests, release

- `packages/vscode/build.sh [git ref]`: builds the library, copies the webapp (without its tests and tools), `relay.js` and the
  license, `npm ci --omit=dev`, then `npx @vscode/vsce@4.1.1 package` (no development dependency kept): `teleplot-2.0.0.vsix`.
  The README's picture is taken from GitHub at that ref (`--baseImagesUrl`).
  The version of the extension follows the tag: a ref `v2.x.y[-suffix]` is written into `package.json` for the packaging (and put
  back after): `v2.0.1` gives `2.0.1`, the version published on the Marketplace (which takes no suffix: betas are never published
  there, not even as pre-releases, decided 2026-11-29), `v2.0.0-beta.27` gives a VSIX `2.0.0-beta.27` for the GitHub release
  (VS Code installs it from the file). A branch keeps the version of `package.json`.
- `packages/vscode/test.sh` (same runner as the other packages, needs `npm ci` and the library built): the real bridge in a fake
  webview with the real library, host core and relay (`tests/helpers.js`): UDP packets, binary messages, commands back to the device,
  a page that does not acknowledge, a taken port, the switch to a running server, serial ports with a fake `serialport` (reading,
  writing, speed, a device unplugged and plugged again under another path, grants, errors, macOS names, no binary), files, settings,
  clipboard, theme, the page and its policy.
- `node tests/e2e/run.js [--vsix teleplot-2.0.0.vsix]`: starts the VS Code of this machine with the extension (this folder, or the
  VSIX unzipped) in a profile of its own and runs `tests/e2e/suite.js` in it (no dependency: `--extensionTestsPath`): the panel,
  UDP text and binary, a 16-bit PNG depth map (the Worker), serialport's binary loaded by VS Code's Electron, save and open dialogs,
  the theme, a file from the Explorer, the robot sample with no error or refusal in the page, a task and a terminal command that
  flash releasing the serial ports, the port freed. Needs a display: run
  by hand before a release. `TELEPLOT_TEST_SCREENSHOT=file.png` (macOS, with the right to record the screen) takes a picture of
  that window: `packages/vscode/images/vscode.png`.
- CI ([`.github/workflows/teleplot-v2.yml`](../.github/workflows/teleplot-v2.yml)): job `vscode` runs `test.sh` and loads
  serialport's binary on Linux, macOS and Windows, builds the VSIX on Linux; a `v2*` tag adds it to the GitHub release and, for a tag
  without a suffix, publishes it on the Marketplace when the repository has the secret `VSCE_PAT` (a token of the publisher
  `alexnesnes`).
- [`packages/vscode/README.md`](../packages/vscode/README.md) is the Marketplace page; `CHANGELOG.md` its changes.

## Not in this version

- A local (UI-side) part for serial ports of the local computer in a remote window.
- The output of a task or a debug session as a source (text protocol lines on stdout).
- Dashboards remembered per workspace.
- A panel in the side bar or the bottom panel, or several Teleplot panels.
- Files dropped on the panel were not checked in VS Code (it usually keeps a drop over an editor for itself unless Shift is held):
  the dialog, the Explorer's context menu and "Open With..." are the ways in.

---

[All documentation](README.md) · [Teleplot](../README.md)
