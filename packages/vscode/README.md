# Teleplot for VS Code

A ridiculously simple tool to plot telemetry data from a running program, right in VS Code: curves, gauges, states and logs, timelines,
state machines and behavior trees, maps, 3D scenes, cameras and depth maps. Send one line of text over UDP or a serial port, and it
is on screen. Change your program's settings and call its functions from the page.

![Teleplot in VS Code: the robot sample, with a 3D scene, a map, cameras, commands, values, logs, a timeline and a behavior tree](images/vscode.png)

## Start

Click **Teleplot** in the status bar, or run **Teleplot: Start teleplot session** from the Command Palette. No device yet? Click
**Try me** on the welcome screen: a simulated robot, nothing to install. The **Help** panel shows everything Teleplot can display,
with the lines that make it in your language and a Send button to try them.

## Send data

Over UDP, to port `47269` of the machine VS Code runs on:

```bash
echo "myData:4" | nc -u -w0 127.0.0.1 47269
```

From an Arduino, over its serial port: lines that start with `>` are telemetry, the others are shown in the console of the port.

```cpp
Serial.print(">sin:");
Serial.println(sin(millis() / 1000.0));
```

Then **Read a serial port** (Command Palette), or the **Sources** panel: **Add a source**, **Serial port**. Teleplot reads the port
again by itself when the device is plugged back.

### Flashing the board

No more disconnecting by hand. Teleplot lets go of the serial ports while VS Code flashes a board, and reads them again after, on the
same source: PlatformIO **Upload**, ESP-IDF **Flash**, your own tasks, and commands of the terminal (`pio run -t upload`,
`arduino-cli upload`, `idf.py flash`, `esptool.py`...). From another program (the Arduino IDE): **Release for upload** on the port in
the Sources panel (or the command **Teleplot: Release serial ports for an upload**); Teleplot reads again when the board comes back,
or on **Reconnect**. With the setting `teleplot.serial.releaseInBackground`, the ports are released whenever VS Code is in the
background: switch to the Arduino IDE, upload, come back.

Everything a line can say: [the text protocol](https://github.com/nesnes/teleplot/blob/teleplot2/doc/textProtocol.md). Client libraries for
C++, Arduino and Python: [clients](https://github.com/nesnes/teleplot/blob/teleplot2/clients/README.md).

## Files

- Export and import from the page (shortcut X): data in `.teleplot` (binary), `.teleplot.txt` (lines of the text protocol) or CSV,
  dashboards, and zips with the models and textures they use. VS Code asks where to save.
- `.teleplot` files open in Teleplot from the Explorer; `.teleplot.txt`, `.csv` and `.zip` with **Open a file in Teleplot** (right
  click), or **Open With... > Teleplot**.

## Commands

| Command | |
| --- | --- |
| Teleplot: Start teleplot session | Opens Teleplot (or shows it) |
| Teleplot: Open a file in Teleplot | Data files, dashboards, zips |
| Teleplot: Read a serial port | Chooses a port and its speed |
| Teleplot: Release serial ports for an upload | Lets another program flash the board; read again when it comes back, or on Reconnect |
| Teleplot: Reception on / off | Keep or ignore what devices send (R in the page) |
| Teleplot: Commands to devices on / off (CMD) | Lets the page send settings and calls to the devices (C in the page) |

## Settings

| Setting | Default | |
| --- | --- | --- |
| `teleplot.udpPort` | 47269 | UDP port the telemetry is received on |
| `teleplot.commandPort` | 47268 | Port the raw commands of Teleplot V1 pages are sent to, on this machine |
| `teleplot.readOnly` | false | Never send commands to devices over UDP |
| `teleplot.serial.releaseForUploads` | true | Release the serial ports while a task or a terminal command flashes a board |
| `teleplot.serial.uploadPattern` | | The words of a task or a command that flashes (a regular expression; empty: upload, flash, avrdude, esptool...) |
| `teleplot.serial.releaseInBackground` | false | Release the serial ports while VS Code is not the active window |

## Good to know

- One Teleplot panel at a time; data keeps coming while its tab is hidden. Reloading the window empties it.
- When another program already uses UDP port 47269 (a Teleplot server, for instance), Teleplot says so, keeps trying, and offers to
  read that server instead.
- In a remote window (SSH, WSL, containers), Teleplot runs on the remote machine: it receives UDP there, and reads the serial ports
  of that machine, not those of your computer.

## What changed since 1.x

Teleplot 2 is a new application: much faster, with dashboards you arrange, 3D, cameras, timelines, files, commands to devices, and a
Help panel. Everything programs sent to Teleplot 1 still works. The serial port list and baud rate selector moved to the **Sources**
panel. See [the changelog](CHANGELOG.md).

## From the sources

The extension is [`packages/vscode`](https://github.com/nesnes/teleplot/tree/teleplot2/packages/vscode) of the Teleplot repository: the
web application of Teleplot in a webview, with UDP and serial ports through VS Code. How it works:
[doc/vscode.md](https://github.com/nesnes/teleplot/blob/teleplot2/doc/vscode.md).

```bash
npm ci
./test.sh                    # the bridge, the relay and serial ports, with the real library (Node)
node tests/e2e/run.js        # in the VS Code of this machine (a window opens for a few seconds)
./build.sh                   # teleplot-2.0.0.vsix
```

To try it from the repository: open this folder in VS Code and run it (F5, "Run Extension"), or
`code --extensionDevelopmentPath=$PWD`. Build the library first (`packages/teleplot-js/build.sh`).
