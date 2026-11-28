// Serial ports: src/serial-host.js with a fake serialport, through the real bridge (navigator.serial) and the library's serial
// connection (022): choosing a port, reading, writing, a device unplugged and plugged again, grants, a VSIX without serialport
const test = require("../../teleplot-js/tests/helpers/mini-test");
const assert = require("node:assert/strict");
const { sleep, until, fakeSerialport, startSession } = require("./helpers");

const ARDUINO = { path: "/dev/ttyACM0", manufacturer: "Arduino (www.arduino.cc)", vendorId: "2341", productId: "0043", serialNumber: "7573530303035" };
const UART = { path: "/dev/ttyS0" };

test("serial: a port chosen in VS Code is read and written by the library's serial connection", async () => {
    const serial = fakeSerialport();
    serial.plug(ARDUINO);
    serial.plug(UART);
    let offered;
    const s = await startSession({ serialport: serial, choose: (devices) => { offered = devices; return devices[0]; } });
    try {
        assert.equal(s.T.connection.serialSupported(), true, "navigator.serial is there");
        assert.equal(s.bridge.host.serialUnavailable, "");
        const conn = await s.T.connection.requestSerialPort(57600);
        assert.deepEqual(offered.map((d) => [d.label, d.detail]), [["/dev/ttyACM0", "Arduino (www.arduino.cc) · USB 2341:0043 · serial number 7573530303035"], ["/dev/ttyS0", ""]]);
        await until(() => conn.connected, "open");
        assert.equal(conn.name, "Arduino 2341:0043");
        assert.equal(conn.port.path, "/dev/ttyACM0");
        assert.equal(serial.devices.get("/dev/ttyACM0").port.settings.baudRate, 57600);
        assert.equal(s.grants.value.length, 1, "the choice is remembered");
        serial.feed("/dev/ttyACM0", "booting\r\n>temp:24.5\n>te");
        serial.feed("/dev/ttyACM0", "mp:25\n");
        await until(() => s.T.datastore.getTelemetry("temp") && s.T.datastore.getTelemetry("temp").data[20].data[0].length == 2, "the values");
        assert.deepEqual(s.T.datastore.getTelemetry("temp").data[20].data[0], [24.5, 25]);
        assert.deepEqual(conn.console.lines.map((l) => l.text), ["booting", ">temp:24.5", ">temp:25"]);
        assert.equal(await conn.send("hello"), true);
        assert.deepEqual(serial.written("/dev/ttyACM0"), ["hello\n"]);
        // Reset from the console: the control lines of the port, set by the extension
        assert.equal(conn.canReset(), true);
        const resetting = conn.reset();
        for (let i = 0; i < 6 && !serial.devices.get("/dev/ttyACM0").signals?.[2]; i++) { await sleep(20); s.T.__timers.run(); }
        assert.equal(await resetting, true);
        assert.deepEqual(serial.devices.get("/dev/ttyACM0").signals, [{ dtr: false, rts: true }, { dtr: false, rts: false }, { dtr: true, rts: true }]);
        // Another speed: closed and opened again
        await conn.setBaudRate(9600);
        await until(() => conn.connected, "open again");
        assert.equal(serial.devices.get("/dev/ttyACM0").port.settings.baudRate, 9600);
        await conn.disconnect();
        assert.equal(serial.devices.get("/dev/ttyACM0").port, null, "closed in the extension");
    } finally { await s.stop(); }
});

test("serial: unplugged, the connection waits; plugged again (a new port, another path), it reads it again by itself", async () => {
    const serial = fakeSerialport();
    serial.plug(ARDUINO);
    const s = await startSession({ serialport: serial });
    try {
        const conn = await s.T.connection.requestSerialPort(115200);
        await until(() => conn.connected, "open");
        const id = conn.id;
        serial.unplug("/dev/ttyACM0");
        await until(() => !conn.connected, "lost");
        assert.match(conn.error, /lost/);
        await s.core.serial.refresh(); // (what the poll does every second)
        await until(() => conn.gone, "gone");
        serial.plug(Object.assign({}, ARDUINO, { path: "/dev/ttyACM1" }));
        await s.core.serial.refresh();
        await until(() => conn.connected, "read again", 5000);
        assert.equal(conn.id, id, "the same connection");
        assert.equal(conn.port.path, "/dev/ttyACM1");
        serial.feed("/dev/ttyACM1", ">x:1\n");
        await until(() => s.T.datastore.getTelemetry("x"), "data again");
        await conn.disconnect();
    } finally { await s.stop(); }
});

test("serial: the page only sees the ports chosen before; others appearing are not told", async () => {
    const serial = fakeSerialport();
    serial.plug(ARDUINO);
    serial.plug(UART);
    const s = await startSession({ serialport: serial, grants: ["path:/dev/ttyS0"] });
    try {
        const granted = await s.T.connection.getGrantedSerialPorts();
        assert.deepEqual(granted.map((g) => g.name), ["/dev/ttyS0"], "a port without USB ids is named by its path");
        // Watching: a port not chosen appears, nothing is said
        await s.T.connection.addConnectionSerial(granted[0].port, 115200);
        await sleep(20);
        const told = s.bridge.posted.length;
        serial.plug({ path: "/dev/ttyUSB9", vendorId: "1a86", productId: "7523" });
        await s.core.serial.refresh();
        await sleep(20);
        assert.equal(s.bridge.posted.slice(told).some((m) => m.t == "serial.connect"), false);
    } finally { await s.stop(); }
});

test("serial: a port that cannot be opened says why; the dialog closed without a choice is no error", async () => {
    const serial = fakeSerialport();
    serial.plug(ARDUINO);
    const s = await startSession({ serialport: serial, choose: () => undefined });
    try {
        assert.equal(await s.T.connection.requestSerialPort(115200), undefined, "nothing chosen");
        // The port is taken by another program
        serial.devices.get("/dev/ttyACM0").port = { busy: true };
        const ports = await navigator.serial.getPorts();
        assert.equal(ports.length, 0, "not chosen yet");
        s.grants.value = [s.core.serial.devices.get("/dev/ttyACM0").key];
        const [port] = await navigator.serial.getPorts();
        const conn = s.T.connection.addConnectionSerial(port, 115200);
        await until(() => conn.error, "the error");
        assert.match(conn.error, /Cannot lock port/);
        assert.equal(conn.gone, false, "not lost: the device is there");
    } finally { await s.stop(); }
});

test("serial: macOS ports are opened by their /dev/cu. name", async () => {
    const serial = fakeSerialport();
    serial.plug({ path: "/dev/tty.usbserial-1410", vendorId: "0403", productId: "6001" });
    const s = await startSession({ serialport: serial, platform: "darwin" });
    try {
        const list = await s.core.serial.refresh();
        assert.deepEqual(list.map((d) => d.path), ["/dev/cu.usbserial-1410"]);
    } finally { await s.stop(); }
});

test("serial: without serialport (no binary for this system), the page says why and has no navigator.serial", async () => {
    const s = await startSession({ noSerial: true });
    try {
        assert.equal(s.core.serial.available, false);
        assert.equal(s.T.connection.serialSupported(), false);
        assert.match(s.bridge.host.serialUnavailable, /cannot be opened on this system .*Cannot find module 'serialport'/);
    } finally { await s.stop(); }
});

test("serial: released for an upload, the port is closed and not opened again until it ends; then it is read again on its connection", async () => {
    const serial = fakeSerialport();
    serial.plug(ARDUINO);
    const s = await startSession({ serialport: serial });
    try {
        const conn = await s.T.connection.requestSerialPort(115200);
        await until(() => conn.connected, "open");
        const id = conn.id;
        assert.deepEqual(s.core.serial.release("upload1", "Released for the upload \"Upload\": read again when it ends"), ["/dev/ttyACM0"]);
        await until(() => !conn.connected, "released");
        assert.equal(serial.devices.get("/dev/ttyACM0").port, null, "the port is free for the flasher");
        assert.equal(conn.error, "Released for the upload \"Upload\": read again when it ends");
        assert.equal(conn.gone, false, "not taken for lost");
        assert.equal(conn.closed, false, "still meant to be read");
        // Reconnect while the upload runs: refused, the port stays free
        assert.equal(await conn.reconnect(), false);
        assert.match(conn.error, /Released for the upload/);
        assert.equal(serial.devices.get("/dev/ttyACM0").port, null);
        // The board is reset by the flasher: it goes away and comes back (an ESP32-S3: same ids, another path); not opened meanwhile
        serial.unplug("/dev/ttyACM0");
        await s.core.serial.refresh();
        serial.plug(Object.assign({}, ARDUINO, { path: "/dev/ttyACM1" }));
        await s.core.serial.refresh();
        await sleep(30);
        assert.equal(serial.devices.get("/dev/ttyACM1").port, null, "nothing opens a port while the upload runs");
        // The upload ends: read again, on the same connection
        await s.core.serial.resume("upload1");
        await until(() => conn.connected, "read again", 5000);
        assert.equal(conn.id, id);
        assert.equal(conn.port.path, "/dev/ttyACM1");
        serial.feed("/dev/ttyACM1", ">after:1\n");
        await until(() => s.T.datastore.getTelemetry("after"), "data again");
        await conn.disconnect();
    } finally { await s.stop(); }
});

test("serial: a port that stays (an Uno) is read again when the upload ends; one the user closed is not", async () => {
    const serial = fakeSerialport();
    serial.plug(ARDUINO);
    serial.plug(Object.assign({}, ARDUINO, { path: "/dev/ttyACM5", serialNumber: "other" }));
    const s = await startSession({ serialport: serial, choose: (list) => list.find((d) => d.path == chosen) });
    let chosen = "/dev/ttyACM0";
    try {
        const conn = await s.T.connection.requestSerialPort(115200);
        chosen = "/dev/ttyACM5";
        const closedByUser = await s.T.connection.requestSerialPort(115200);
        await until(() => conn.connected && closedByUser.connected, "open");
        await closedByUser.disconnect();
        s.core.serial.release("upload1", "Released for the upload");
        await until(() => !conn.connected, "released");
        await s.core.serial.resume("upload1");
        await until(() => conn.connected, "read again", 5000);
        await sleep(30);
        assert.equal(closedByUser.connected, false, "closed by the user: stays closed");
        await conn.disconnect();
    } finally { await s.stop(); }
});

test("serial: the Release button (another program flashes): read again on Reconnect, or when the device comes back", async () => {
    const serial = fakeSerialport();
    serial.plug(ARDUINO);
    const s = await startSession({ serialport: serial });
    try {
        const conn = await s.T.connection.requestSerialPort(115200);
        await until(() => conn.connected, "open");
        assert.equal(typeof s.bridge.host.releaseSerial, "function");
        s.bridge.host.releaseSerial();
        await until(() => !conn.connected, "released");
        assert.match(conn.error, /^Released for an upload: read again when the device comes back, or with Reconnect$/);
        assert.equal(await conn.reconnect(), true, "Reconnect ends it");
        assert.equal(s.core.serial.releases.size, 0);
        // Again, and this time the upload resets the board: it comes back by itself
        s.bridge.host.releaseSerial();
        await until(() => !conn.connected, "released again");
        serial.unplug("/dev/ttyACM0");
        await s.core.serial.refresh();
        serial.plug(ARDUINO);
        await s.core.serial.refresh();
        await until(() => conn.connected, "read again", 5000);
        assert.equal(s.core.serial.releases.size, 0);
        await conn.disconnect();
    } finally { await s.stop(); }
});

test("serial: a manual release does not end while an upload of VS Code also runs", async () => {
    const serial = fakeSerialport();
    serial.plug(ARDUINO);
    const s = await startSession({ serialport: serial });
    try {
        const conn = await s.T.connection.requestSerialPort(115200);
        await until(() => conn.connected, "open");
        s.core.serial.release("manual", "Released for an upload", true);
        s.core.serial.release("upload1", "Released for the upload \"Upload\"");
        await until(() => !conn.connected, "released");
        assert.equal(await conn.reconnect(), false, "the upload still runs");
        assert.match(conn.error, /"Upload"/);
        await s.core.serial.resume("upload1");
        await until(() => conn.connected, "read again", 5000);
        await conn.disconnect();
    } finally { await s.stop(); }
});
