# Sources

Where the data comes from, and whether it is arriving. Connections are a library feature ([`packages/teleplot-js`](../packages/teleplot-js/), `src/02x`); the Sources panel of the webapp ([`packages/webapp/components/panel-sources.js`](../packages/webapp/components/panel-sources.js)) displays them.

## Kinds of sources

| Source | How | Library |
|---|---|---|
| Teleplot server | UDP packets (port 47269) received by [`packages/server`](../packages/server/) and relayed to the page through a WebSocket (see [`doc/server.md`](server.md)). Text and binary protocols. | `TELEPLOT.connection.addConnectionTeleplotServer(address, port)` |
| Serial port | Opened by the browser itself with the Web Serial API: no server. Chrome, Edge and Opera on a computer. Text protocol. | `TELEPLOT.connection.requestSerialPort(baudRate)`, `addConnectionSerial(port, baudRate)` |
| Local connection | A source that lives in the page: the robot sample, the pretend device of the Help panel, demos and tests. Text and binary. | `TELEPLOT.connection.addConnectionLocal(name, onWrite)` |
| File | Not a connection: a data file is read once by the Export and import panel ([`files.md`](files.md)). | `TELEPLOT.files.importData(data)` |

Every connection is in `TELEPLOT.connection.connections` and has `type`, `name`, `connected`, and:

- `stats` (not reactive): `messages` received (packets and lines: the server sends packets in batches, each packet counts), `problems` (packets and lines that could not be read), `dropped` (packets a Teleplot server did not send because this page was too slow to receive them), `bytes` received, `lastMessage` (when the last one came). `bytes` is what the page received: the content of the packets and lines. Network, serial and batch framing are not in it, so it is lower than what travels on the wire.
- the telemetries and clients it created know it: `telemetry.sourceId`, `client.sourceId` are the `id` of the connection that sent them last (`undefined` for what the application created itself or a file brought: a file never changes it). A device read again through another connection (a serial port removed and added again, another server) takes its telemetries along: their commands go to where the device is now. `TELEPLOT.datastore.withSource(id, fn)` is how a connection tells so while it parses.
- `TELEPLOT.connection.removeConnection(connection)` closes it and forgets it; its telemetries stay.

Text samples that have no timestamp are dated when the server received their packet ([`doc/server.md`](server.md) "Messages"), not when the page got the batch they came in.

## Times since boot

A board has no date, only a clock that counts from its boot (`millis()`, `micros()`): the times it writes (`>speed:52341.207:0.5`) would read as the start of 1970. The protocol does not change; the page dates such times itself. The option is per device of a source and **on by default**: a serial port, each sender of a Teleplot server (the sender index the server gives), a local connection. Library: `connection.bootClock(endpoint)` (endpoint: the sender index, `undefined` for a serial port or a local connection) gives a `BootClock` ([`src/020-connection.js`](../packages/teleplot-js/src/020-connection.js)) with `enabled`, `setEnabled(on)`, `offReason`, `dated` (samples dated so far). The clock of the device whose message is being parsed is set by `Connection.receive`, and the text parser asks it for each time written in a line (`_parseDataText_time`: numbers, texts, logs, xy / xyz, thresholds, clouds, 2D / 3D lines, pictures).

- A time below 1e11 ms (March 1973) is dated: offset = the smallest "arrival - device time" seen for that device, let go up by 100 ppm for drift (`Connection.lowestOffset`, which also dates the packets of the server: `__serverClockOffset`); stored time = device time + offset. Arrival is when the line was read (serial), or when the server received its packet, on the clock of the page (server). Samples that arrive late (out of order between telemetries: a picture dated at its exposure; a burst after an outage) only give bigger differences, which the minimum ignores.
- **Reboot**, never counted nor limited (debugging over serial resets a board many times a minute): a telemetry whose time goes back below its own previous time (any amount), or a time more than 10 s before the latest time of the device. The offset is measured again from that sample. (The first lines after a reset can be misdated when the board restarts with a telemetry whose new times are still above its old ones and within 10 s of the latest: the next telemetry that goes back corrects it.)
- **Several clocks** on one source (a gateway forwarding several boards): a time more than 10 s ahead of what the clock of the device can have reached (its latest time + the page time elapsed since it arrived). Measured again the first time; the second time the option turns itself off for that device, times are kept as sent, and the Sources panel says why. Turning it on again starts from zero (jumps forgotten).
- Times of 1973 or later from the same device are kept as sent; samples without a time are dated on arrival, as before. Files are never shifted (an import has no clock). Turning the option off or on applies to what comes next: what is stored stays.
- Binary packets are not concerned (the binary clients send dates).

A server that cannot be reached, or that closes, is tried again every 2 seconds (`nextRetryAt`); `retry()` tries now, `disconnect()` stops for good. `everConnected` tells "lost" from "never reached".

The parsers report what they could not read: `TELEPLOT.parseDataText()` returns the number of such lines (a line that is not empty and holds no `name:value`, or that made the parser fail), `TELEPLOT.parseDataBinary()` returns `false` for an invalid packet.

## Serial ports (Web Serial)

In VS Code the extension opens the ports (`serialport`) and gives the page a `navigator.serial` made of them: everything below works
the same, the port is chosen in a Quick Pick of VS Code, and a port without USB ids is named by its path; the ports are released while a
board is flashed and read again after. See [vscode.md](vscode.md) "Serial ports" and "Flashing a board".

- **Choosing a port** is the browser's job: `requestSerialPort()` opens its dialog and must be called from a click. The page never sees the list of ports. Ports allowed before are given by `getGrantedSerialPorts()` and can be opened without a dialog.
- **Names**: browsers only tell the USB ids of a port. A few common chips are recognised (`CP210x 10c4:ea60`, `CH340 1a86:7523`...), the others are `USB serial vvvv:pppp`.
- **Lines**: what the port sends is read line by line (cut on its bytes, so a character split between two reads is decoded whole; a stream without line feeds is cut every 64 KB). As in Teleplot V1, a line starting with `>` is telemetry (the text protocol after the `>`: `>temp:24.5`, `>pos:1:2|xy`, `>3D|box:S:cube`...), any other line is a log line, stored in the text telemetry `<port name>_text_logs`. Since 2026-11-28 (decided with the user) the `>` must be followed by a name, and the line must hold a `:` or a `|` (`TELEPLOT.protocol.isSerialTelemetry`): `>>> ` (the prompt of a REPL), `> ready` and `>help` are log lines. Every line a V1 program or a Teleplot client writes still is telemetry.
- **Colors**: the color codes of terminals (ANSI escape sequences: ESP-IDF colors its logs) are read by `TELEPLOT.ansi` ([`src/024-ansi.js`](../packages/teleplot-js/src/024-ansi.js): 8 / 16 / 256 / true colors, bold; the colors carry from a line to the next as in a terminal; cursor and title sequences are dropped). The console keeps them; what is stored (the log telemetry, the text given to the parser) has none.
- **Console**: every line received or sent is also kept in `connection.console.lines` (the last `maxConsoleLines`, 2000): `{n, t, text, spans, bytes, sent, telemetry, problem, mark}`. `n` only grows, `spans` are its colors (`[{text, fg, bold}]`, null without), `bytes` what was read (null for what was sent), `problem` marks a telemetry line that could not be understood, `mark` a line the page adds (`"reset"`). `console.pending` is the line not finished yet (`{text, spans, bytes, t}`: a prompt that waits for its answer, shown before its end comes), `console.revision` changes with both. `clearConsole()` empties it (the data is not touched).
- **Sending**: `connection.send(text, lineEnding)`; `sendBytes(bytes, label)` writes bytes as they are (keys, Ctrl+C), shown as a sent line only with a label (`"^C"`): the board echoes what it receives.
- **Reset**: `reset()` (when `canReset()`: the port can set its control lines, Web Serial's `setSignals`, which the VS Code extension has too) sets RTS with DTR off for 100 ms, then both off, then both on: the sequence of the IDEs, which resets an ESP32 (RTS on its EN) and an Arduino (DTR through its capacitor). Boards with a native USB port usually ignore it. A `reset` mark goes in the console.
- **Speed**: `connection.baudRate`, `setBaudRate()` (the port is opened again).
- **Lost port**: when the device is unplugged, `connected` goes false and `error` says why; the connection stays in the list. For the browser, a device plugged again is a **new** `SerialPort` (the old one can never be opened again; boards with a native USB port, such as a Leonardo, an ESP32-S3 or an RP2040, also do this when they reset). The connection marks its port `gone` and hands the new one to the same connection (`adopt(port)`), so its console, settings and telemetries, and the commands of those telemetries, stay as they were:
    - when the browser tells that a port with the same USB ids appeared (`navigator.serial` `connect`, only for a port the user allowed: `TELEPLOT.connection.serialPortAppeared(port)`), it is opened at once, tried again every 0.5 s a few times while the system gets it ready. Not for a connection closed on purpose (`disconnect()`).
    - `reconnect()` (the Reconnect button, from a click): opens the port; when it is gone, takes a port with the same USB ids the user already allowed, else opens the browser's dialog filtered on those ids.
    - a port with the same USB ids given to `addConnectionSerial` (picked again in "Add a source") goes to the connection that lost its port instead of making a new one.
  Two devices with the same USB ids (two identical boards) cannot be told apart: a port plugged back goes to the first connection waiting for that kind of device. `connect()` waits for the read loop of a lost port to close it before opening it again. Reloading the page closes every port: the browser remembers the permission, not the open port.
- While reception is off (the record switch of the top menu, see [time.md](time.md)), lines still show in the console but are not stored (like any incoming data). Holding the display does not stop anything: data keeps being stored.

The older server-side serial input ([`src/032-dataInputSerial.js`](../packages/teleplot-js/src/032-dataInputSerial.js), commands sent to the server) is still in the library, but the V2 server does not implement it (it ignores those commands) and the webapp does not use it.

## The Sources panel

- **Summary**: the total rate (samples per second, as in the top menu) and its last minute, the bytes received per second (also on each card: how much `stats.bytes` grew over the last second), the number of telemetries, the age of the last data, and what is wrong (sources down, lines or packets not understood). Its state is Receiving, Idle, Paused or No data yet (with a link to the Help panel).
- **A card per source**, colored by its state (green: connected, amber: silent for more than 5 s, red: down, grey: disconnected on purpose), with its own rate. Click a card for its details.
    - *Server*: what it receives, the clients seen on it, its telemetries, its problems, the packets the server dropped for this page, a "Times since boot" switch per sender (with its address); Retry now, Remove.
    - *Serial port*: baud rate (a list of the usual ones, and "Other…": a field for any speed, a whole number of bits per second, Enter or a click elsewhere applies it, Esc cancels; the port is opened again at that speed), Disconnect / Reconnect (see "Lost port": a device plugged back is read again by itself, the card says so while it waits), Remove, the "Times since boot" switch, and its console (see "The console").
    - *Robot sample*: start and stop.
- **Times since boot**: the switch says whether it is in use (how many samples were dated). When it turned itself off (several clocks), the card says why in red, even folded; the switch turns it on again.
- **Add a source**: a Teleplot server (address and port), or a serial port (baud rate, "Other…" included, then the browser's dialog; ports used before are offered directly). In a browser without Web Serial the serial tile explains it.
- How long data is kept (`TP.state.dataTimeout`), the memory limit and clearing the data are not in this panel: they are in the data menu of the top bar ([`top-menu.md`](top-menu.md) "Data menu").

## The console

The console of a serial port ([`components/serial-console.js`](../packages/webapp/components/serial-console.js)), decided with the user on
2026-11-28 over mock-ups (where it lives, what it shows, typing to the board, which lines are telemetry, its tools), the same in a browser
and in VS Code:

- **Where**: in the card of the port, 16rem tall by default, its height dragged by the grip under it (kept for every port; double click:
  back to the default). ⧉ opens it in a window of its own (a window of the telemetry cards: moved by its title, resized by its corner;
  a sheet on a phone); the card then says so, with "Back here". Closing the window brings it back too.
- **What it shows**: the lines as the board sent them, with their colors; control characters as `·`. A line not finished yet (a prompt)
  is at the bottom, with a yellow mark on its left and a cursor, until its end comes. **Runs of telemetry lines are folded in place**:
  one dimmed row "⋯ 30 telemetry lines" where they came; a click opens that run (as it grows too), the menu's "Telemetry lines" opens
  every one. A telemetry line that could not be understood is always shown, in red ("— not understood"); it does not end its run.
  What the page sent is in blue after "←", a reset is a "⟲ reset" mark. The newest 600 rows are drawn.
- **Talking to the board**: a field (Enter sends, with the line ending chosen: `
`, `
`, `` or none), ↑ ↓ through what was sent
  (the last 50, per port, kept), and ^C / ^D (bytes 3 and 4). **⌨ Keys** turns the field into the keys mode: every key goes to the board
  as typed, as a terminal sends it (Enter ``, Backspace DEL, Tab, arrows and Home / End / Delete as escape sequences, Ctrl+letter its
  control code; characters through the field's input, so dead keys and input methods work; a paste goes whole, its line feeds as
  ``); Esc gives the keyboard back to the page. The keys mode and the line ending are remembered per port (by its name): a
  MicroPython board opens in keys mode, an Arduino in line mode.
- **Tools**: 🔍 search (matches highlighted, Enter / Shift+Enter or ↑ ↓ between them, ≡ only the matching lines; Ctrl+F in the console),
  ⟲ reset of the board (when the port can), ⧉ window, and ⋯: Follow the newest line (scrolling up stops it, "paused ↓" brings it back),
  Wrap long lines, Bytes (each line in hex under it), Timestamps, Telemetry lines, Save to a file (the console as it came, with the time
  of each line: `Espressif 303a-1001 2026-11-28 13-50.txt`), Clear (the data is kept). A toggle that is on shows as a chip next to ⋯
  ("wrap ✕"): nothing is on without showing.
- Kept with the host's storage ([`webapp/host.js`](../packages/webapp/host.js): `localStorage` in a browser, VS Code's own storage):
  `teleplot.serialConsole` = `{height, ports: {name: {keys, ending, history}}}`. The other settings (follow, wrap...) are per
  connection, shared by the card and the window, not kept.
- Tested without DOM: [`webapp/tests/serial-console.test.js`](../packages/webapp/tests/serial-console.test.js) (rows, folds, search,
  colors, keys).

Rates, ages and consoles are not reactive (they change on every message): the panel refreshes four times per second. The rate history is sampled once per second from the start of the application (`startSourcesMonitor`), so the panel has it even when opened later.

Commands ([`telecmd.md`](telecmd.md)): a card lists what each device of its source accepts, the last result of each, and the round trip of a setting (from sending to the device's echo). Connections can write back (`connection.write`, `canWrite`, `whyNotWritable`): the server connection through the server to the sender of the telemetry, a serial port as lines written to it, and `TELEPLOT.connection.addConnectionLocal(name, onWrite)`, a source that lives in the page (the robot sample, demos, tests: `sendText` / `sendBinary` feed the parsers as a device would, `onWrite` gets what the page writes).

Not there yet: an automated test of the panel itself (the library side is covered by [`tests/connection.test.js`](../packages/teleplot-js/tests/connection.test.js), [`tests/connectionSerial.test.js`](../packages/teleplot-js/tests/connectionSerial.test.js) and [`tests/bootClock.test.js`](../packages/teleplot-js/tests/bootClock.test.js), with a fake serial port).

---

[All documentation](README.md) · [Teleplot](../README.md)
