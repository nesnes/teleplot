// src/uploads.js: which tasks and commands flash a board, and what the watcher asks the serial ports
const test = require("../../teleplot-js/tests/helpers/mini-test");
const assert = require("node:assert/strict");
const { isUploadTask, createUploadWatcher } = require("../src/uploads");
const { sleep } = require("./helpers");

// Tasks as VS Code describes them (PlatformIO: a ProcessExecution of platformio with its arguments)
const pio = (name, args) => ({ name, definition: { type: "PlatformIO", task: name }, execution: { process: "/Users/me/.platformio/penv/bin/platformio", args } });
const shell = (name, commandLine) => ({ name, definition: { type: "shell" }, execution: { commandLine } });

test("uploads: PlatformIO Upload, Upload and Monitor, Test, ESP-IDF, tasks.json flash tasks; not builds, monitors or npm test", () => {
    assert.equal(isUploadTask(pio("Upload", ["run", "--target", "upload", "--environment", "uno"])), true);
    assert.equal(isUploadTask(pio("Upload and Monitor", ["run", "--target", "upload", "--target", "monitor"])), true);
    assert.equal(isUploadTask(pio("Upload Filesystem Image", ["run", "--target", "uploadfs"])), true);
    assert.equal(isUploadTask(pio("Test", ["test", "--environment", "esp32"])), true, "tests run on the board");
    assert.equal(isUploadTask(pio("Build", ["run", "--environment", "uno"])), false);
    assert.equal(isUploadTask(pio("Monitor", ["device", "monitor"])), false);
    assert.equal(isUploadTask(shell("ESP-IDF: Flash", "idf.py -p /dev/ttyUSB0 flash")), true);
    assert.equal(isUploadTask(shell("burn bootloader", "make")), true, "by its name");
    assert.equal(isUploadTask(shell("Write firmware", "esptool.py --chip esp32 write_flash 0x0 fw.bin")), true);
    assert.equal(isUploadTask(shell("pico", "picotool load -x build/app.uf2")), true);
    assert.equal(isUploadTask(shell("npm test", "npm test")), false);
    assert.equal(isUploadTask(shell("build", "cmake --build build --target programs")), false, "a word, not a part of one");
    assert.equal(isUploadTask(shell("custom", "my_loader app.hex"), "my_loader"), true, "the setting's pattern");
    assert.equal(isUploadTask(shell("custom", "my_loader app.hex"), "(unclosed"), false, "a pattern that is not one: the default");
});

test("uploads: released while a task or a command runs, read again a moment after it ends; the background when asked", async () => {
    const calls = [];
    let background = false;
    const watcher = createUploadWatcher({
        release: (id, text) => { calls.push(["release", id, text]); return ["/dev/ttyACM0"]; },
        resume: (id) => calls.push(["resume", id]),
        pattern: () => "", enabled: () => true, background: () => background,
        said: (text) => calls.push(["said", text]), resumeDelay: 10,
    });
    const execution = {};
    watcher.taskStarted(execution, pio("Upload", ["run", "--target", "upload"]));
    watcher.taskStarted({}, pio("Build", ["run"]));
    assert.deepEqual(calls.map((c) => c[0]), ["release", "said"]);
    assert.match(calls[0][2], /^Released for the upload "Upload": read again when it ends$/);
    assert.match(calls[1][1], /\/dev\/ttyACM0 released \(for the upload "Upload"/);
    watcher.taskEnded(execution);
    assert.equal(calls.length, 2, "not at once: the board resets");
    await sleep(30);
    assert.deepEqual(calls[2], ["resume", calls[0][1]]);
    const command = {};
    watcher.commandStarted(command, "pio run -t upload --upload-port /dev/ttyACM0");
    watcher.commandStarted({}, "ls -la");
    assert.match(calls[3][2], /^Released for "pio run -t upload --upload-port \/dev\/ttyACM0" \(terminal\)/);
    watcher.commandEnded(command);
    await sleep(30);
    assert.equal(calls.filter((c) => c[0] == "resume").length, 2);
    calls.length = 0;
    watcher.focusChanged(false);
    assert.deepEqual(calls, [], "the background only when asked");
    background = true;
    watcher.focusChanged(false);
    watcher.focusChanged(true);
    assert.deepEqual(calls.map((c) => c.slice(0, 2)), [["release", "background"], ["resume", "background"]]);
});

test("uploads: nothing when the setting is off", () => {
    const calls = [];
    const watcher = createUploadWatcher({ release: () => calls.push(1), resume: () => calls.push(2), pattern: () => "", enabled: () => false, background: () => false, said() {} });
    watcher.taskStarted({}, pio("Upload", ["run", "--target", "upload"]));
    watcher.commandStarted({}, "arduino-cli upload -p /dev/ttyACM0");
    assert.deepEqual(calls, []);
});
