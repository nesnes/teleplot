// Uploads that need the serial ports (doc/vscode.md "Flashing a board"): a task of VS Code (PlatformIO Upload, ESP-IDF Flash, a task of
// tasks.json) or a command of its terminal that flashes a board makes Teleplot release the ports while it runs, and read them again
// when it ends; so does VS Code going to the background, when the user asks for it (another program, the Arduino IDE, will flash).
// No VS Code here: extension.js gives the events.

// Words of a command or a task that flashes a board (case ignored)
const DEFAULT_PATTERN = "\\b(upload|uploadfs|flash|program|burn|avrdude|esptool(\\.py)?|espflash|bossac|dfu-util|picotool|stm32flash|teensy_loader_cli|uf2conv(\\.py)?|nrfjprog)\\b";
const RESUME_DELAY_MS = 300; // After an upload: the board resets

function patternOf(text) {
    try { return new RegExp(text || DEFAULT_PATTERN, "i"); }
    catch (e) { return new RegExp(DEFAULT_PATTERN, "i"); }
}

// What a task runs, as text: its name, its definition, its command line
function taskText(task) {
    let parts = [task.name || "", task.definition ? JSON.stringify(task.definition) : ""];
    let execution = task.execution || {};
    if (execution.process) parts.push(execution.process);
    if (execution.commandLine) parts.push(execution.commandLine);
    if (execution.command) parts.push(typeof execution.command == "string" ? execution.command : execution.command.value || "");
    for (let arg of execution.args || []) parts.push(typeof arg == "string" ? arg : (arg && arg.value) || "");
    return parts.join(" ");
}

function isUploadTask(task, pattern) {
    // PlatformIO's "Test" runs the tests on the board: uploaded too (PlatformIO stops its own monitor for "upload" and "test")
    let args = (task.execution && task.execution.args) || [];
    if (task.definition && task.definition.type == "PlatformIO" && args.some((arg) => arg == "test" || (arg && arg.value == "test"))) return true;
    return patternOf(pattern).test(taskText(task));
}

// options: release(id, text) -> [paths closed], resume(id), pattern() (setting text), enabled() (uploads), background() (setting),
//          said(text) (a short message when ports were closed), resumeDelay (ms)
function createUploadWatcher(options) {
    const running = new Map(); // execution -> release id
    let next = 1;
    const delay = options.resumeDelay === undefined ? RESUME_DELAY_MS : options.resumeDelay;

    function start(execution, text) {
        let id = "upload" + next++;
        running.set(execution, id);
        let closed = options.release(id, text);
        if (closed && closed.length) options.said(`Teleplot: ${closed.join(", ")} released (${text.replace(/^Released /, "")})`);
    }
    function end(execution) {
        let id = running.get(execution);
        if (id === undefined) return;
        running.delete(execution);
        setTimeout(() => options.resume(id), delay);
    }

    return {
        taskStarted(execution, task) {
            if (!options.enabled() || !isUploadTask(task, options.pattern())) return;
            start(execution, `Released for the upload "${task.name}": read again when it ends`);
        },
        taskEnded(execution) { end(execution); },
        commandStarted(execution, commandLine) {
            if (!options.enabled() || !patternOf(options.pattern()).test(commandLine || "")) return;
            let short = commandLine.length > 60 ? commandLine.slice(0, 57) + "..." : commandLine;
            start(execution, `Released for "${short}" (terminal): read again when it ends`);
        },
        commandEnded(execution) { end(execution); },
        focusChanged(focused) {
            if (!focused && options.background()) options.release("background", "Released while VS Code is in the background (setting teleplot.serial.releaseInBackground): read again when you come back");
            else if (focused) options.resume("background");
        },
        running,
    };
}

module.exports = { createUploadWatcher, isUploadTask, taskText, patternOf, DEFAULT_PATTERN, RESUME_DELAY_MS };
