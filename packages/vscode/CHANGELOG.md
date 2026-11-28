# Changelog

## 2.0.0

Teleplot V2 (packages/ of the repository) in VS Code:

- The V2 application: dashboards you arrange, charts that keep up with fast data, gauges, timelines, logs, state machines and
  behavior trees, maps, 3D scenes, cameras and depth maps, a Help panel with every message, commands to devices.
- UDP on port 47269 as before, and the same text protocol: what programs sent to 1.x still works.
- Serial ports read by the extension: chosen in VS Code, read again when the device is plugged back, a console per port.
- Flashing without disconnecting: the serial ports are released while VS Code uploads (PlatformIO, ESP-IDF, tasks, terminal
  commands) and read again after; a Release for upload button for other programs, and an option to release them while VS Code is in
  the background.
- Files: export and import (VS Code's save and open dialogs), `.teleplot` files open from the Explorer.
- The theme of VS Code, the rate in the status bar, settings for the ports.

## 1.1.4

The last version of Teleplot 1.
