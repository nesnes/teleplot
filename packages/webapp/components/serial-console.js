/*
 * The console of a serial port (decided with the user 2026-11-28 over mock-ups, doc/sources.md "The console"): in the card of the port in
 * the Sources panel (taller, its height dragged) or in a window of its own (⧉, a window of telemetry-card.js); the same everywhere,
 * browser or VS Code.
 * - What the board sent: its colors (024-ansi.js), the line not finished yet at the bottom (a prompt) with a mark, runs of telemetry
 *   lines folded in place ("⋯ 30 telemetry lines", a click opens one, the menu all of them), lines not understood in red, the page's
 *   resets as marks.
 * - Talking to it: a field with the history of what was sent (↑ ↓, per port, kept), the line ending, ^C and ^D; or the keys mode (⌨),
 *   where every key goes to the board as typed (a REPL): remembered per port.
 * - Tools: search (matches, ↑ ↓, only the matching lines), reset of the board, window, and a menu (⋯) of the rest: follow, wrap, bytes,
 *   timestamps, telemetry lines, save to a file, clear. A toggle that is on shows as a chip next to the menu.
 */
const SERIAL_CONSOLE_ROWS = 600;        // Rows on display (the library keeps maxConsoleLines lines)
const SERIAL_CONSOLE_HISTORY = 50;      // Lines sent kept per port
const SERIAL_CONSOLE_KEY = "teleplot.serialConsole"; // {height, ports: {name: {keys, ending, history}}}
const SERIAL_CONSOLE_ENDINGS = [["\n", "\\n"], ["\r\n", "\\r\\n"], ["\r", "\\r"], ["", "none"]];

// What the console remembers between sessions (host.js storage)
function serialConsoleLoad() {
    try { const saved = JSON.parse(teleplotHost.storage().getItem(SERIAL_CONSOLE_KEY) || "null"); if (saved && typeof saved === "object") return saved; } catch (e) { /* (not kept) */ }
    return {};
}
// Settings shared by the card and the window of a port, per connection (not kept), and what is kept per port name
const serialConsoleState = Vue.reactive({ ui: {}, saved: Object.assign({ height: 0, ports: {} }, serialConsoleLoad()) });
function serialConsoleSave() {
    try { teleplotHost.storage().setItem(SERIAL_CONSOLE_KEY, JSON.stringify(serialConsoleState.saved)); } catch (e) { /* (not kept) */ }
}
function serialConsoleUi(id) {
    if (!serialConsoleState.ui[id]) serialConsoleState.ui[id] = {
        follow: true, wrap: false, bytes: false, timestamps: false, telemetry: false, opened: {}, text: "", menu: false,
        search: { open: false, query: "", only: false, current: 0 }, historyAt: -1,
    };
    return serialConsoleState.ui[id];
}
function serialConsolePort(name) {
    const ports = serialConsoleState.saved.ports;
    if (!ports[name]) ports[name] = { keys: false, ending: "\n", history: [] };
    return ports[name];
}

// A key typed in keys mode, as the bytes a terminal sends (null: not for the board). Enter is a carriage return, Backspace DEL, Ctrl+letter
// its control code, the arrows and the like their escape sequences.
function serialConsoleKeyBytes(event) {
    if (event.metaKey) return null;
    const sequences = { Enter: "\r", Backspace: "\x7f", Tab: "\t", ArrowUp: "\x1b[A", ArrowDown: "\x1b[B", ArrowRight: "\x1b[C", ArrowLeft: "\x1b[D",
        Home: "\x1b[H", End: "\x1b[F", Delete: "\x1b[3~", PageUp: "\x1b[5~", PageDown: "\x1b[6~" };
    if (event.ctrlKey && !event.altKey && event.key.length === 1) {
        const code = event.key.toUpperCase().charCodeAt(0);
        if (code >= 64 && code <= 95) return new Uint8Array([code - 64]); // Ctrl+@ .. Ctrl+_ (Ctrl+C: 3)
        return null;
    }
    if (sequences[event.key]) return new TextEncoder().encode(sequences[event.key]);
    if (event.key.length === 1 && !event.ctrlKey) return new TextEncoder().encode(event.key);
    return null;
}

// What a line of the console shows: control characters made visible, cut very long lines
function serialConsoleText(text) {
    return text.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "·");
}
function serialConsoleHex(bytes) {
    if (!bytes || !bytes.length) return "";
    const shown = Array.from(bytes.subarray(0, 96), (b) => b.toString(16).padStart(2, "0")).join(" ");
    return bytes.length > 96 ? shown + " … (" + bytes.length + " bytes)" : shown;
}
function serialConsoleClock(t) {
    const d = new Date(t), pad = (n, w = 2) => String(n).padStart(w, "0");
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}
// Parts of a line ({text, fg, bold, hl}): its colors, cut where the search matches
function serialConsoleParts(line, query) {
    let parts = (line.spans || [{ text: line.text, fg: null, bold: false }]).map((span) => ({ text: serialConsoleText(span.text), fg: span.fg, bold: span.bold, hl: false }));
    if (!query) return parts;
    const q = query.toLowerCase(), out = [];
    for (const part of parts) {
        const lower = part.text.toLowerCase();
        let at = 0;
        for (let i = lower.indexOf(q); i >= 0; i = lower.indexOf(q, at)) {
            if (i > at) out.push(Object.assign({}, part, { text: part.text.slice(at, i) }));
            out.push(Object.assign({}, part, { text: part.text.slice(i, i + q.length), hl: true }));
            at = i + q.length;
        }
        if (at < part.text.length) out.push(Object.assign({}, part, { text: part.text.slice(at) }));
    }
    return out;
}
// The rows of a console: lines, folds of telemetry lines, marks. ui: the settings of the console (serialConsoleUi). A run of telemetry
// lines (lines not understood stay shown, they do not end it) is folded, and opened as a whole: ui.opened is keyed by its first line.
// Tested without DOM.
function serialConsoleRows(lines, ui, limit = SERIAL_CONSOLE_ROWS) {
    const query = ui.search.open ? ui.search.query.trim().toLowerCase() : "";
    const matches = (line) => line.text.toLowerCase().includes(query);
    const rows = [];
    let fold = null, run = null;
    for (const line of lines) {
        if (line.telemetry) { if (run === null) run = line.n; }
        else if (!line.mark) run = null;
        if (query && ui.search.only && !matches(line)) continue;
        if (line.telemetry && !line.problem && !ui.telemetry && !ui.opened[run] && !(query && matches(line))) {
            if (!fold) { fold = { kind: "fold", key: "f" + line.n, first: run, count: 0 }; rows.push(fold); }
            fold.count++;
            continue;
        }
        fold = null;
        if (line.mark) { rows.push({ kind: "mark", key: "m" + line.n, text: line.mark, time: serialConsoleClock(line.t) }); continue; }
        rows.push({
            kind: "line", key: "l" + line.n, n: line.n, time: serialConsoleClock(line.t), parts: serialConsoleParts(line, query),
            cls: line.sent ? "sc-sent" : line.problem ? "sc-problem" : line.telemetry ? "sc-tele" : "",
            hex: ui.bytes && line.bytes ? serialConsoleHex(line.bytes) : "", hits: query && matches(line) ? 1 : 0,
        });
    }
    return rows.length > limit ? rows.slice(rows.length - limit) : rows;
}

function initComponent_serial_console(vue) {
    const vueHTML = `
        <div class="sc" :class="['sc-' + place, {'sc-wrap': ui.wrap}]">
            <div class="sc-tools">
                <button class="sc-ib" :class="{on: ui.search.open}" title="Search (Ctrl+F in the console)" @click="toggleSearch()"><i class="icofont-search-1"></i></button>
                <button v-if="!ui.follow" class="sc-chip" title="The newest lines arrive below: back to them" @click="setFollow(true)">paused ↓</button>
                <button v-for="c in chips" :key="c.id" class="sc-chip" :title="'Turn off: ' + c.title" @click="ui[c.id] = false">{{c.label}} ✕</button>
                <span class="sc-grow"></span>
                <button v-if="canReset" class="sc-ib" title="Reset the board (its DTR and RTS lines, as the IDEs do)" @click="reset()"><i class="icofont-refresh"></i></button>
                <button v-if="place == 'card'" class="sc-ib" title="Open the console in a window of its own" @click="popOut($event)"><i class="icofont-external-link"></i></button>
                <span class="sc-menu-wrap">
                    <button class="sc-ib" :class="{on: ui.menu}" title="More" aria-label="More" @click="ui.menu = !ui.menu">⋯</button>
                    <div v-if="ui.menu" class="sc-menu" role="menu" @click.stop>
                        <button v-for="t in toggles" :key="t.id" class="sc-mi" role="menuitemcheckbox" :aria-checked="ui[t.id]" @click="toggle(t.id)"><span class="sc-check">{{ui[t.id] ? '✓' : ''}}</span>{{t.title}}</button>
                        <div class="sc-sep"></div>
                        <button class="sc-mi" role="menuitem" @click="save()"><span class="sc-check"></span>Save to a file…</button>
                        <button class="sc-mi" role="menuitem" @click="clear()"><span class="sc-check"></span>Clear <small>(the data is kept)</small></button>
                    </div>
                </span>
            </div>
            <div v-if="ui.search.open" class="sc-search">
                <input ref="search" class="sc-field" type="text" placeholder="search the console" spellcheck="false" autocomplete="off" v-model="ui.search.query"
                    @keydown.enter.prevent="step($event.shiftKey ? -1 : 1)" @keydown.esc.stop.prevent="toggleSearch()" @input="ui.search.current = 0">
                <span class="sc-count">{{hitCount ? (ui.search.current + 1) + '/' + hitCount : (ui.search.query.trim() ? '0' : '')}}</span>
                <button class="sc-ib" title="Previous (Shift+Enter)" @click="step(-1)">↑</button>
                <button class="sc-ib" title="Next (Enter)" @click="step(1)">↓</button>
                <button class="sc-ib" :class="{on: ui.search.only}" title="Only the matching lines" @click="ui.search.only = !ui.search.only">≡</button>
            </div>
            <div class="sc-body" ref="body" :style="bodyStyle" tabindex="0" @scroll="onScroll" @keydown="bodyKey">
                <template v-for="row in rows" :key="row.key">
                    <div v-if="row.kind == 'fold'" class="sc-l sc-fold" title="Show these telemetry lines" @click="openFold(row)">⋯ {{row.count}} telemetry line{{row.count == 1 ? '' : 's'}}</div>
                    <div v-else-if="row.kind == 'mark'" class="sc-l sc-mark"><span v-if="ui.timestamps" class="sc-t">{{row.time}}</span>⟲ reset</div>
                    <div v-else class="sc-l" :class="[row.cls, {'sc-cur': row.n === currentHit}]" :data-n="row.n"><span v-if="ui.timestamps" class="sc-t">{{row.time}}</span><span v-for="(p, i) in row.parts" :key="i" :class="partClass(p)" :style="partStyle(p)">{{p.text}}</span><div v-if="row.hex" class="sc-hex">{{row.hex}}</div></div>
                </template>
                <div v-if="pending" class="sc-l sc-pending"><span v-if="ui.timestamps" class="sc-t">{{pending.time}}</span><span v-for="(p, i) in pending.parts" :key="i" :class="partClass(p)" :style="partStyle(p)">{{p.text}}</span><span class="sc-caret"></span></div>
                <div v-if="!rows.length && !pending" class="sc-empty">{{connected ? 'Nothing received yet.' : 'The port is closed.'}}</div>
            </div>
            <div v-if="place == 'card'" class="sc-grip" title="Drag to change the height of the console (double click: back to its own)" @pointerdown="resize($event)" @dblclick="unsize()"></div>
            <div class="sc-send">
                <input v-if="!port.keys" ref="field" class="sc-field sc-grow" type="text" :placeholder="connected ? 'text to send (↑ what was sent)' : 'the port is closed'" spellcheck="false" autocomplete="off"
                    :disabled="!connected" v-model="ui.text" @keydown="fieldKey">
                <input v-else ref="field" class="sc-field sc-grow sc-keys" type="text" spellcheck="false" autocomplete="off" :disabled="!connected"
                    :placeholder="keysFocused ? '⌨ keys go to the board · Esc to leave' : '⌨ click here: keys go to the board'" :aria-label="'Keys to ' + (conn ? conn.name : 'the board')"
                    @keydown="keysKey" @input="keysInput" @compositionend="keysInput" @paste.prevent="keysPaste" @focus="keysFocused = true" @blur="keysFocused = false">
                <select v-if="!port.keys" class="sc-field" title="Line ending added to what is sent" :value="port.ending" @change="setEnding($event.target.value)">
                    <option v-for="e in endings" :key="e[1]" :value="e[0]">{{e[1]}}</option>
                </select>
                <button v-if="!port.keys" class="sc-btn sc-primary" :disabled="!connected" @click="sendLine()">Send</button>
            </div>
            <div class="sc-send">
                <button class="sc-btn" :class="{on: port.keys}" :title="port.keys ? 'Back to sending lines' : 'Keys mode: every key goes to the board as typed (a REPL: Ctrl+C, Tab, arrows). Remembered for this port'" @click="setKeys(!port.keys)">⌨ Keys</button>
                <button class="sc-btn sc-k" :disabled="!connected" title="Ctrl+C: stop the program that runs (0x03)" @click="control(3, '^C')">^C</button>
                <button class="sc-btn sc-k" :disabled="!connected" title="Ctrl+D: end of input, a soft reset of MicroPython (0x04)" @click="control(4, '^D')">^D</button>
            </div>
        </div>
    `;
    const vueCSS = `
        .sc { --sc-bg: hsl(210 17% 9%); --sc-fg: hsl(0 0% 82%); --sc-dim: hsl(210 8% 52%); display: flex; flex-direction: column; gap: 0.35rem; min-height: 0; position: relative; }
        .sc-window { height: 100%; }
        .sc-tools, .sc-search, .sc-send { display: flex; align-items: center; gap: 0.3rem; flex-wrap: wrap; }
        .sc-grow { flex: 1; min-width: 0; }
        .sc-ib { font: inherit; min-width: 1.75rem; height: 1.75rem; padding: 0 0.35rem; border: 1px solid var(--color-bg-dark); border-radius: 0.35rem; background: var(--color-bg-light); color: var(--color-text); cursor: pointer; display: inline-grid; place-items: center; }
        .sc-ib.on, .sc-btn.on { background: color-mix(in srgb, var(--color-primary) 16%, var(--color-bg-light)); border-color: var(--color-primary); color: var(--color-primary); }
        .sc-chip { font: inherit; font-size: 0.75rem; border: 1px solid var(--color-primary); color: var(--color-primary); background: color-mix(in srgb, var(--color-primary) 12%, transparent); border-radius: 1rem; padding: 0.05rem 0.55rem; cursor: pointer; white-space: nowrap; }
        .sc-menu-wrap { position: relative; }
        .sc-menu { position: absolute; right: 0; top: calc(100% + 4px); z-index: 30; background: var(--color-bg-light); border: 1px solid var(--color-bg-dark); border-radius: 0.5rem; box-shadow: 0 8px 22px rgba(0,0,0,0.22); padding: 0.25rem; min-width: 13rem; display: flex; flex-direction: column; }
        .sc-mi { all: unset; display: flex; gap: 0.4rem; align-items: baseline; padding: 0.3rem 0.5rem; border-radius: 0.3rem; cursor: pointer; font-size: 0.85rem; color: var(--color-text); }
        .sc-mi:hover, .sc-mi:focus-visible { background: var(--color-bg); }
        .sc-mi small { color: var(--color-text-muted); }
        .sc-check { width: 1rem; color: var(--color-primary); }
        .sc-sep { height: 1px; background: var(--color-bg-dark); margin: 0.2rem 0; }
        .sc-field { font: 0.85rem var(--mono, ui-monospace, monospace); border: 1px solid var(--color-bg-dark); border-radius: 0.35rem; padding: 0.25rem 0.45rem; background: var(--color-bg-light); color: var(--color-text); min-width: 0; }
        .sc-keys { cursor: text; color: var(--color-primary); border-style: dashed; }
        .sc-keys:focus { outline: none; border-color: var(--color-primary); box-shadow: 0 0 0 2px color-mix(in srgb, var(--color-primary) 25%, transparent); }
        .sc-count { font-size: 0.75rem; color: var(--color-text-muted); min-width: 2.2rem; text-align: center; }
        .sc-btn { font: inherit; font-size: 0.8rem; border: 1px solid var(--color-bg-dark); border-radius: 0.35rem; background: var(--color-bg-light); color: var(--color-text); padding: 0.2rem 0.6rem; cursor: pointer; white-space: nowrap; }
        .sc-btn:disabled { opacity: 0.5; cursor: default; }
        .sc-primary { background: var(--color-primary); border-color: var(--color-primary); color: #fff; }
        .sc-k { font-family: var(--mono, ui-monospace, monospace); }
        .sc-body { background: var(--sc-bg); color: var(--sc-fg); border-radius: 0.4rem; padding: 0.35rem 0.55rem; font: 0.82rem/1.5 var(--mono, ui-monospace, monospace);
            overflow: auto; scrollbar-width: thin; height: 16rem; min-height: 4rem; outline: none; }
        .sc-window .sc-body { flex: 1; height: auto; }
        .sc-l { white-space: pre; min-height: 1.5em; }
        .sc-wrap .sc-l { white-space: pre-wrap; overflow-wrap: anywhere; }
        .sc-t { color: var(--sc-dim); margin-right: 0.6em; }
        .sc-fold { color: var(--sc-dim); font-style: italic; cursor: pointer; }
        .sc-fold:hover { color: var(--sc-fg); }
        .sc-mark { color: var(--sc-dim); text-align: center; border-top: 1px dashed hsl(210 12% 28%); border-bottom: 1px dashed hsl(210 12% 28%); margin: 0.15rem 0; }
        .sc-sent { color: hsl(204 70% 68%); }
        .sc-sent::before { content: "\\2190  "; }
        .sc-tele { color: hsl(145 40% 55%); }
        .sc-problem { color: hsl(6 85% 70%); }
        .sc-problem::after { content: "   \\2014  not understood"; opacity: 0.75; }
        .sc-pending { border-left: 2px solid hsl(43 75% 58%); padding-left: 0.35rem; margin-left: calc(-0.35rem - 2px); }
        .sc-caret { display: inline-block; width: 0.55em; height: 1.1em; vertical-align: -0.18em; background: var(--sc-fg); opacity: 0.8; margin-left: 1px; animation: sc-blink 1.1s steps(2) infinite; }
        @keyframes sc-blink { 50% { opacity: 0; } }
        @media (prefers-reduced-motion: reduce) { .sc-caret { animation: none; } }
        .sc-hex { color: hsl(43 75% 62%); white-space: pre-wrap; overflow-wrap: anywhere; font-size: 0.75rem; opacity: 0.9; }
        .sc-hl { background: hsl(43 75% 45% / 0.45); color: #fff; border-radius: 2px; }
        .sc-cur .sc-hl { background: hsl(43 85% 55%); color: #111; }
        .sc-b { font-weight: 700; }
        .sc-empty { color: var(--sc-dim); white-space: normal; }
        .sc-fg-black { color: hsl(210 8% 45%); } .sc-fg-red { color: hsl(4 80% 66%); } .sc-fg-green { color: hsl(140 50% 60%); } .sc-fg-yellow { color: hsl(45 80% 62%); }
        .sc-fg-blue { color: hsl(210 80% 68%); } .sc-fg-magenta { color: hsl(300 50% 72%); } .sc-fg-cyan { color: hsl(185 60% 62%); } .sc-fg-white { color: hsl(0 0% 88%); }
        .sc-fg-bright-black { color: hsl(210 8% 58%); } .sc-fg-bright-red { color: hsl(4 95% 74%); } .sc-fg-bright-green { color: hsl(140 65% 70%); } .sc-fg-bright-yellow { color: hsl(52 95% 70%); }
        .sc-fg-bright-blue { color: hsl(210 95% 76%); } .sc-fg-bright-magenta { color: hsl(300 70% 80%); } .sc-fg-bright-cyan { color: hsl(185 80% 72%); } .sc-fg-bright-white { color: #fff; }
        .sc-grip { height: 8px; margin-top: -0.35rem; cursor: ns-resize; touch-action: none; display: grid; place-items: center; }
        .sc-grip::after { content: ""; width: 2.4rem; height: 3px; border-radius: 2px; background: var(--color-text-muted); opacity: 0.45; }
        .sc-grip:hover::after { opacity: 0.9; }
    `;
    {
        const elem = document.createElement("style");
        elem.textContent = vueCSS;
        document.head.appendChild(elem);
    }
    vue.component("serial-console", {
        props: ["connId", "place"], // place: "card" (the Sources panel) or "window"
        setup() { return { TP: Vue.inject("TP") }; },
        data() { return { version: 0, keysFocused: false, height: serialConsoleState.saved.height || 0, endings: SERIAL_CONSOLE_ENDINGS }; },
        computed: {
            conn() { this.version; return Vue.toRaw(this.TP).connection.connections.find((c) => c.id === this.connId); },
            ui() { return serialConsoleUi(this.connId); },
            port() { return serialConsolePort(this.conn ? this.conn.name : "?"); },
            connected() { this.version; return !!(this.conn && this.conn.connected); },
            canReset() { this.version; return !!(this.conn && this.conn.canReset && this.conn.canReset()); },
            rows() {
                this.version;
                if (!this.conn) return [];
                const ui = this.ui; ui.telemetry; ui.bytes; ui.search.query; ui.search.only; ui.search.open; Object.keys(ui.opened).length;
                return serialConsoleRows(this.conn.console.lines, Vue.toRaw(ui));
            },
            pending() {
                this.version;
                const p = this.conn && this.conn.console.pending;
                return p ? { time: serialConsoleClock(p.t), parts: serialConsoleParts(p, "") } : null;
            },
            hits() { return this.rows.filter((r) => r.hits).map((r) => r.n); },
            hitCount() { return this.hits.length; },
            currentHit() { return this.hits.length ? this.hits[Math.min(this.ui.search.current, this.hits.length - 1)] : undefined; },
            chips() {
                const ui = this.ui;
                return [["wrap", "wrap", "Wrap long lines"], ["bytes", "bytes", "Bytes (hex)"], ["timestamps", "time", "Timestamps"], ["telemetry", "telemetry", "Telemetry lines"]]
                    .filter(([id]) => ui[id]).map(([id, label, title]) => ({ id, label, title }));
            },
            toggles() { return [{ id: "follow", title: "Follow the newest line" }, { id: "wrap", title: "Wrap long lines" }, { id: "bytes", title: "Bytes (hex)" }, { id: "timestamps", title: "Timestamps" }, { id: "telemetry", title: "Telemetry lines" }]; },
            bodyStyle() { return this.place == "card" && this.height ? { height: this.height + "px" } : null; },
        },
        methods: {
            openFold(row) { this.ui.opened[row.first] = true; },
            partClass(p) { return [p.fg && p.fg[0] !== "#" ? "sc-fg-" + p.fg : "", p.bold ? "sc-b" : "", p.hl ? "sc-hl" : ""]; },
            partStyle(p) { return p.fg && p.fg[0] === "#" ? { color: p.fg } : null; },
            toggle(id) {
                this.ui[id] = !this.ui[id];
                if (id == "follow" && this.ui.follow) this.scrollDown();
            },
            setFollow(on) { this.ui.follow = on; if (on) this.scrollDown(); },
            scrollDown() { this.$nextTick(() => { const el = this.$refs.body; if (el) el.scrollTop = el.scrollHeight; }); },
            // Scrolling up to read stops following the newest line; coming back to the bottom follows again
            onScroll() {
                const el = this.$refs.body;
                if (!el || this.__scrolling) return;
                this.ui.follow = el.scrollHeight - el.scrollTop - el.clientHeight < 6;
            },
            toggleSearch() {
                this.ui.search.open = !this.ui.search.open;
                if (this.ui.search.open) this.$nextTick(() => this.$refs.search && this.$refs.search.focus());
            },
            bodyKey(event) {
                if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() == "f") { event.preventDefault(); if (!this.ui.search.open) this.toggleSearch(); else this.$refs.search.focus(); }
            },
            // The next or previous match, scrolled into view
            step(delta) {
                if (!this.hits.length) return;
                this.ui.search.current = (this.ui.search.current + delta + this.hits.length) % this.hits.length;
                this.ui.follow = false;
                this.$nextTick(() => {
                    const el = this.$refs.body && this.$refs.body.querySelector(`[data-n="${this.currentHit}"]`);
                    if (el) el.scrollIntoView({ block: "nearest" });
                });
            },
            async reset() { if (this.conn) await this.conn.reset(); this.version++; },
            popOut(event) { tcardPinConsole(this.connId, event.currentTarget.closest(".sc").getBoundingClientRect()); },
            clear() { this.ui.menu = false; if (this.conn) this.conn.clearConsole(); this.version++; },
            // The console as it came, with the time of each line, to a file (host.js: a download, or VS Code's save dialog)
            save() {
                this.ui.menu = false;
                if (!this.conn) return;
                const lines = this.conn.console.lines.map((l) => serialConsoleClock(l.t) + "  " + (l.mark ? "--- " + l.mark + " ---" : (l.sent ? "← " : "") + l.text));
                const d = new Date(), pad = (n) => String(n).padStart(2, "0");
                const name = `${this.conn.name.replace(/[\\/:*?"<>|]+/g, "-")} ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}-${pad(d.getMinutes())}.txt`;
                teleplotHost.saveFile([lines.join("\n") + "\n"], name, "text/plain");
            },
            // Line mode: Enter sends, ↑ ↓ go through what was sent (per port)
            fieldKey(event) {
                const history = this.port.history;
                if (event.key == "Enter") { event.preventDefault(); this.sendLine(); }
                else if (event.key == "ArrowUp" && history.length) {
                    event.preventDefault();
                    this.ui.historyAt = Math.min(history.length - 1, this.ui.historyAt + 1);
                    this.ui.text = history[this.ui.historyAt];
                }
                else if (event.key == "ArrowDown" && this.ui.historyAt >= 0) {
                    event.preventDefault();
                    this.ui.historyAt--;
                    this.ui.text = this.ui.historyAt >= 0 ? history[this.ui.historyAt] : "";
                }
            },
            async sendLine() {
                if (!this.conn || !this.connected) return;
                const text = this.ui.text;
                if (!(await this.conn.send(text, this.port.ending))) return;
                const history = this.port.history;
                if (text !== "" && history[0] !== text) { history.unshift(text); history.splice(SERIAL_CONSOLE_HISTORY); serialConsoleSave(); }
                this.ui.text = "";
                this.ui.historyAt = -1;
                this.setFollow(true);
                this.version++;
            },
            setEnding(ending) { this.port.ending = ending; serialConsoleSave(); },
            setKeys(on) {
                this.port.keys = on;
                serialConsoleSave();
                this.$nextTick(() => { if (on && this.$refs.field) this.$refs.field.focus(); });
            },
            // Keys mode: each key to the board as typed; Esc gives the keyboard back to the page. Characters come through the field (input
            // event): dead keys, accents and input methods give their character there, not to keydown; the field is emptied at once.
            keysKey(event) {
                if (event.key == "Escape") { event.preventDefault(); event.stopPropagation(); event.target.blur(); return; }
                if (event.isComposing || ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() == "v")) return; // (paste: the paste event)
                if (event.key.length === 1 && !event.ctrlKey && !event.metaKey) return; // (a character: the input event)
                const bytes = serialConsoleKeyBytes(event);
                if (!bytes) return;
                event.preventDefault();
                this.keysSend(bytes);
            },
            keysInput(event) {
                if (event.isComposing) return;
                const text = event.target.value;
                event.target.value = "";
                if (text) this.keysSend(new TextEncoder().encode(text));
            },
            keysSend(bytes) {
                if (this.conn) this.conn.sendBytes(bytes);
                this.setFollow(true);
            },
            keysPaste(event) {
                const text = event.clipboardData ? event.clipboardData.getData("text") : "";
                if (text) this.keysSend(new TextEncoder().encode(text.replace(/\r?\n/g, "\r")));
            },
            async control(code, label) { if (this.conn) await this.conn.sendBytes(new Uint8Array([code]), label); this.setFollow(true); this.version++; },
            // The height of the console of a card, dragged (kept for every port)
            resize(event) {
                if (event.button > 0) return;
                const body = this.$refs.body, startY = event.clientY, h0 = body.getBoundingClientRect().height;
                const move = (e) => { this.height = Math.round(Math.max(64, Math.min(window.innerHeight * 0.9, h0 + e.clientY - startY))); };
                const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); serialConsoleState.saved.height = this.height; serialConsoleSave(); };
                window.addEventListener("pointermove", move);
                window.addEventListener("pointerup", up);
                event.preventDefault();
            },
            unsize() { this.height = 0; serialConsoleState.saved.height = 0; serialConsoleSave(); },
            closeMenu(event) { if (this.ui.menu && !event.target.closest(".sc-menu-wrap")) this.ui.menu = false; },
        },
        mounted() {
            // New lines: redrawn when the console changed (its revision), the newest kept in view while following
            let seen = -1;
            this._timer = setInterval(() => {
                const conn = this.conn, revision = conn ? conn.console.revision + (conn.connected ? 0.5 : 0) : -1;
                if (revision !== seen) { seen = revision; this.version++; }
            }, 120);
            this._onDown = (event) => this.closeMenu(event);
            window.addEventListener("pointerdown", this._onDown);
            this.scrollDown();
        },
        updated() {
            const el = this.$refs.body;
            if (el && this.ui.follow && el.scrollHeight - el.scrollTop - el.clientHeight > 1) {
                this.__scrolling = true;
                el.scrollTop = el.scrollHeight;
                requestAnimationFrame(() => { this.__scrolling = false; });
            }
        },
        beforeUnmount() { clearInterval(this._timer); window.removeEventListener("pointerdown", this._onDown); },
        template: vueHTML,
    });
}
