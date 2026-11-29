/*
 * Keys and controls the devices bound to their commands (doc/telecmd.md "Keys and controllers"), drawn on a keyboard and a controller:
 * the tooltip of the CMD button. One color per command, the same in the legend; this keyboard's own caps (Chromium tells them, else
 * the US names until a key is pressed once); what is held lights up, what is pressed without its hold is crossed and the hold pulses.
 * Under it, the page's shortcuts that give way while CMD is on. Colors follow the theme (the tooltip is a panel then, not inverted).
 * Everything comes from TP.commands.inputs; "rows" is read again by the top menu 4 times per second (inputMapRows).
 */
const INPUT_MAP_ROWS = [
    ["Backquote", "Digit1", "Digit2", "Digit3", "Digit4", "Digit5", "Digit6", "Digit7", "Digit8", "Digit9", "Digit0", "Minus", "Equal"],
    ["KeyQ", "KeyW", "KeyE", "KeyR", "KeyT", "KeyY", "KeyU", "KeyI", "KeyO", "KeyP", "BracketLeft", "BracketRight"],
    ["KeyA", "KeyS", "KeyD", "KeyF", "KeyG", "KeyH", "KeyJ", "KeyK", "KeyL", "Semicolon", "Quote", "Backslash"],
    ["IntlBackslash", "KeyZ", "KeyX", "KeyC", "KeyV", "KeyB", "KeyN", "KeyM", "Comma", "Period", "Slash"]];
const INPUT_MAP_LEADS = [[null, 0], ["⇥", 1.45], ["⇪", 1.75], ["⇧", 1.25]]; // The key at the start of each row, and its width (in keys)
const INPUT_MAP_ARROWS = ["ArrowUp", "ArrowLeft", "ArrowDown", "ArrowRight"];
const INPUT_MAP_COLORS = 6; // .im-c0 to .im-c5

// What a command does with its keys, in a few words
function inputMapWhat(b) {
    if (b.hints && b.hints.continuous) return b.type == "pose2d" ? "drive" : "move";
    if (b.kind == "action") return b.title || "call";
    if (b.type == "bool") return "switch";
    if (b.type == "number") return "step";
    return "next choice";
}

/*
 * What the drawing needs, from TP.commands.inputs.list(): {commands: [{name, what, color, keys, pad}] (labels, for the legend),
 * keys: {code: {color, held, blocked, needed}}, other: [{label, color, held, tip}] (keys of characters this keyboard is not known to
 * have yet), pad: {control: {color, held, blocked, needed, axes}} (axes of a stick: "x", "y"), hasKeys, hasPad, gamepad}
 */
function inputMapRows(TP) {
    const I = TP.commands.inputs;
    const out = { commands: [], keys: {}, other: [], pad: {}, hasKeys: false, hasPad: false, gamepad: I.gamepad() };
    const merge = (into, g) => { into.held = into.held || !!g.held; into.blocked = into.blocked || !!g.blocked; into.needed = into.needed || !!g.needed; };
    I.list().forEach((b, index) => {
        const color = index % INPUT_MAP_COLORS;
        const glyphs = (entries) => (entries || []).flatMap((e) => [...e.hold, ...(e.minus ? [e.minus] : []), e.plus]);
        out.commands.push({ name: b.name, what: inputMapWhat(b), color,
            keys: [...new Set(glyphs(b.hints.keys).map((g) => g.label))], pad: [...new Set(glyphs(b.hints.pad).map((g) => g.label.replace(/ [↔↕]$/, "")))] });
        for (const g of glyphs(b.hints.keys)) {
            out.hasKeys = true;
            const code = I.codeOf(g.name);
            if (code) merge(out.keys[code] || (out.keys[code] = { color, held: false, blocked: false, needed: false }), g);
            else if (!out.other.some((o) => o.label == g.label)) out.other.push({ label: g.label, color, held: !!g.held, tip: g.tip });
        }
        for (const g of glyphs(b.hints.pad)) {
            out.hasPad = true;
            const axis = /^([lr]s)\.([xy])$/.exec(g.name); // (an axis of a stick is drawn on its stick)
            const control = axis ? axis[1] : g.name;
            const p = out.pad[control] || (out.pad[control] = { color, held: false, blocked: false, needed: false, axes: [] });
            merge(p, g);
            if (axis && !p.axes.includes(axis[2])) p.axes.push(axis[2]);
        }
    });
    return out;
}

// The page's own shortcuts on the keys bound: [{label, name}] (shortcuts: {typed character or code: name})
function inputMapTaken(TP, rows, shortcuts) {
    const I = TP.commands.inputs, taken = [];
    for (const code in rows.keys) {
        const typed = I.labelOfCode(code).toLowerCase();
        const name = shortcuts[code] || shortcuts[typed];
        if (name && !taken.some((t) => t.name == name)) taken.push({ label: I.labelOfCode(code), name });
    }
    for (const o of rows.other) { const name = shortcuts[o.label.toLowerCase()]; if (name && !taken.some((t) => t.name == name)) taken.push({ label: o.label, name }); }
    return taken;
}

function initComponent_input_map(vue) {
    vue.component("input-map", {
        props: ["rows", "on", "taken"],
        setup() { return { TP: Vue.inject("TP") }; },
        data() { return { INPUT_MAP_ROWS, INPUT_MAP_LEADS, INPUT_MAP_ARROWS }; },
        computed: {
            I() { return Vue.toRaw(this.TP).commands.inputs; },
        },
        methods: {
            cap(code) { return this.I.labelOfCode(code); },
            state(item) { return item ? ["im-on", "im-c" + item.color, { "im-held": item.held && !item.blocked, "im-blocked": item.blocked, "im-needed": item.needed }] : []; },
            keyClass(code) { return this.state(this.rows.keys[code]); },
            padClass(control) { return this.state(this.rows.pad[control]); },
            stickArrow(control) { const p = this.rows.pad[control]; if (!p || !p.axes.length) return ""; return p.axes.length > 1 ? "✥" : p.axes[0] == "x" ? "↔" : "↕"; },
        },
        template: `
            <span class="im" :class="{'im-off': !on}">
                <span v-if="rows.hasKeys" class="im-card im-card-keys">
                    <span class="im-title"><svg viewBox="0 0 16 12" width="16" height="12" aria-hidden="true"><rect x="1" y="1" width="14" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M4 4.5h1M7.5 4.5h1M11 4.5h1M4.5 8h7" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>Keyboard</span>
                    <span class="im-kb-wrap">
                        <span class="im-kb">
                            <span v-for="(row, r) in INPUT_MAP_ROWS" :key="r" class="im-row">
                                <span v-if="INPUT_MAP_LEADS[r][0]" class="im-key im-mod" :style="{'--w': INPUT_MAP_LEADS[r][1]}">{{INPUT_MAP_LEADS[r][0]}}</span>
                                <span v-for="code in row" :key="code" class="im-key" :class="keyClass(code)">{{cap(code)}}</span>
                            </span>
                            <span class="im-row"><span class="im-key im-mod" style="--w: 2.8"></span><span class="im-key im-space" :class="keyClass('Space')" style="--w: 6.2">{{rows.keys.Space ? 'Space' : ''}}</span><span class="im-key im-mod" style="--w: 2.8"></span></span>
                        </span>
                        <span class="im-arrows">
                            <span v-for="code in INPUT_MAP_ARROWS" :key="code" class="im-key" :class="keyClass(code)">{{cap(code)}}</span>
                        </span>
                    </span>
                    <span v-if="rows.other.length" class="im-other">Also <span v-for="o in rows.other" :key="o.label" class="im-key im-on" :class="['im-c' + o.color, {'im-held': o.held}]" :title="o.tip">{{o.label}}</span></span>
                </span>
                <span class="im-lower">
                    <span v-if="rows.hasPad" class="im-card im-card-pad" :class="{'im-pad-gone': !rows.gamepad}">
                        <span class="im-title"><svg viewBox="0 0 18 12" width="18" height="12" aria-hidden="true"><path d="M5 1.5h8c2 0 3.2 1.5 3.6 3.5l.6 3.4c.3 1.7-1.5 2.6-2.6 1.4L12.6 8H5.4L3.4 9.8C2.3 11 .5 10.1.8 8.4L1.4 5C1.8 3 3 1.5 5 1.5z" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>Controller
                            <span class="im-pad-state"><i></i>{{rows.gamepad ? 'connected' : 'not connected'}}</span></span>
                        <svg class="im-pad" viewBox="0 0 300 190" aria-hidden="true">
                            <g :class="padClass('lt')"><rect class="im-ctl" x="68" y="6" width="40" height="18" rx="8"/><text x="88" y="15">LT</text></g>
                            <g :class="padClass('rt')"><rect class="im-ctl" x="192" y="6" width="40" height="18" rx="8"/><text x="212" y="15">RT</text></g>
                            <g :class="padClass('lb')"><rect class="im-ctl" x="58" y="29" width="62" height="14" rx="7"/><text x="89" y="36">LB</text></g>
                            <g :class="padClass('rb')"><rect class="im-ctl" x="180" y="29" width="62" height="14" rx="7"/><text x="211" y="36">RB</text></g>
                            <path class="im-body" d="M95 46 C70 46 52 58 44 80 L22 140 C14 165 32 184 54 176 C66 172 74 160 84 146 C92 134 102 128 116 128 L184 128 C198 128 208 134 216 146 C226 160 234 172 246 176 C268 184 286 165 278 140 L256 80 C248 58 230 46 205 46 Z"/>
                            <g :class="padClass('ls')"><circle class="im-well" cx="98" cy="82" r="21"/><circle class="im-ctl im-cap" cx="98" cy="82" r="14"/><text x="98" y="82">L</text><text class="im-axis" x="98" y="112">{{stickArrow('ls')}}</text></g>
                            <path class="im-dpad-base" d="M117 99 h12 v11 h11 v12 h-11 v11 h-12 v-11 h-11 v-12 h11 z"/>
                            <g :class="padClass('up')"><rect class="im-ctl" x="117.5" y="99.5" width="11" height="10" rx="1.5"/></g>
                            <g :class="padClass('down')"><rect class="im-ctl" x="117.5" y="122.5" width="11" height="10" rx="1.5"/></g>
                            <g :class="padClass('left')"><rect class="im-ctl" x="106.5" y="110.5" width="10" height="11" rx="1.5"/></g>
                            <g :class="padClass('right')"><rect class="im-ctl" x="129.5" y="110.5" width="10" height="11" rx="1.5"/></g>
                            <g :class="padClass('rs')"><circle class="im-well" cx="178" cy="114" r="19"/><circle class="im-ctl im-cap" cx="178" cy="114" r="12.5"/><text x="178" y="114">R</text><text class="im-axis" x="178" y="142">{{stickArrow('rs')}}</text></g>
                            <g :class="padClass('y')"><circle class="im-ctl" cx="206" cy="64" r="9"/><text x="206" y="64">Y</text></g>
                            <g :class="padClass('x')"><circle class="im-ctl" cx="190" cy="80" r="9"/><text x="190" y="80">X</text></g>
                            <g :class="padClass('b')"><circle class="im-ctl" cx="222" cy="80" r="9"/><text x="222" y="80">B</text></g>
                            <g :class="padClass('a')"><circle class="im-ctl" cx="206" cy="96" r="9"/><text x="206" y="96">A</text></g>
                            <g :class="padClass('back')"><rect class="im-ctl" x="128" y="78" width="15" height="8" rx="4"/></g>
                            <g :class="padClass('start')"><rect class="im-ctl" x="157" y="78" width="15" height="8" rx="4"/></g>
                            <g :class="padClass('home')"><circle class="im-ctl" cx="150" cy="60" r="7.5"/></g>
                        </svg>
                    </span>
                    <span class="im-legend">
                        <span v-for="c in rows.commands" :key="c.name" class="im-cmd" :class="'im-c' + c.color">
                            <i></i><span class="im-cmd-text"><span class="im-cmd-name">{{c.name}}</span><span class="im-cmd-what">{{c.what}}<template v-if="c.keys.length"> · {{c.keys.join(' ')}}</template><template v-if="c.pad.length"> · {{c.pad.join(' ')}}</template></span></span>
                        </span>
                    </span>
                </span>
                <span v-if="on && taken.length" class="im-taken">While commands are on these shortcuts give way:
                    <span v-for="t in taken" :key="t.name" class="im-taken-item"><span class="im-key">{{t.label}}</span>{{t.name}}</span></span>
            </span>`,
    });

    const style = document.createElement("style");
    style.textContent = `
        /* The CMD tooltip becomes a panel of the theme when it holds the map (top-menu.js: .tm-tip-map) */
        .tm-tip.tm-tip-map { left: auto; right: -0.6rem; transform: none; width: max-content; max-width: min(34rem, calc(100vw - 1.5rem)); gap: 0.25rem; padding: 0.75rem 0.85rem 0.8rem;
            background: var(--color-bg-light); color: var(--color-text); border: 1px solid color-mix(in srgb, var(--color-text) 14%, transparent); border-radius: 0.8rem;
            box-shadow: 0 12px 32px color-mix(in srgb, black 18%, transparent), 0 2px 6px color-mix(in srgb, black 8%, transparent); }
        .tm-tip.tm-tip-map::before { left: auto; right: 2rem; border-left: 1px solid color-mix(in srgb, var(--color-text) 14%, transparent); border-top: 1px solid color-mix(in srgb, var(--color-text) 14%, transparent); top: -0.3rem; }
        .tm-tip.tm-tip-map kbd { background: color-mix(in srgb, var(--color-text) 8%, transparent); border-color: transparent; }
        .tm-tip.tm-tip-map .tm-tip-line { opacity: 1; color: var(--color-text-muted); }
        /* (the CMD button styles its own b and small: not in its tooltip) */
        .tm-cmd .tm-tip.tm-tip-map b, .tm-cmd.on .tm-tip.tm-tip-map b { color: var(--color-text); font-size: inherit; letter-spacing: normal; }

        .im { --im-c0: #2477b3; --im-c1: #8b44ad; --im-c2: #c27a0a; --im-c3: #128a73; --im-c4: #c0392b; --im-c5: #5a8a1f;
            --im-line: color-mix(in srgb, var(--color-text) 16%, transparent); --im-faint: color-mix(in srgb, var(--color-text) 5%, transparent);
            display: flex; flex-direction: column; gap: 0.6rem; margin-top: 0.45rem; font-size: 0.85rem; pointer-events: none; }
        :root[data-theme="dark"] .im { --im-c0: #5aaee6; --im-c1: #c095e8; --im-c2: #eab04a; --im-c3: #4dd0b4; --im-c4: #ff7b72; --im-c5: #97cf63; }
        .im-c0 { --c: var(--im-c0); } .im-c1 { --c: var(--im-c1); } .im-c2 { --c: var(--im-c2); } .im-c3 { --c: var(--im-c3); } .im-c4 { --c: var(--im-c4); } .im-c5 { --c: var(--im-c5); }

        .im-card { display: flex; flex-direction: column; gap: 0.45rem; padding: 0.55rem 0.6rem 0.6rem; border-radius: 0.6rem; background: var(--im-faint); border: 1px solid color-mix(in srgb, var(--color-text) 7%, transparent); min-width: 0; }
        .im-title { display: flex; align-items: center; gap: 0.4rem; font-size: 0.7rem; font-weight: 600; letter-spacing: 0.07em; text-transform: uppercase; color: var(--color-text-muted); }
        .im-title svg { flex: none; }

        /* Keyboard */
        .im-kb-wrap { display: flex; gap: 0.55rem; align-items: flex-end; }
        .im-kb { display: flex; flex-direction: column; gap: 0.18rem; }
        .im-row { display: flex; gap: 0.18rem; }
        .im-key { --u: 1.3rem; --w: 1; width: calc(var(--u) * var(--w) + 0.18rem * (var(--w) - 1)); min-width: var(--u); height: var(--u); box-sizing: border-box; flex: none;
            display: inline-flex; align-items: center; justify-content: center; border-radius: 0.28rem; background: var(--color-bg-light); color: color-mix(in srgb, var(--color-text) 45%, transparent);
            border: 1px solid var(--im-line); border-bottom-width: 2px; font: 600 0.62rem/1 var(--teleplot-mono, ui-monospace, monospace); }
        .im-mod { background: transparent; border-style: dashed; border-bottom-width: 1px; color: color-mix(in srgb, var(--color-text) 25%, transparent); }
        .im-space { font-size: 0.58rem; letter-spacing: 0.04em; }
        .im-arrows { display: grid; grid-template-columns: repeat(3, 1.3rem); gap: 0.18rem; }
        .im-arrows .im-key:nth-child(1) { grid-area: 1 / 2; } .im-arrows .im-key:nth-child(2) { grid-area: 2 / 1; }
        .im-arrows .im-key:nth-child(3) { grid-area: 2 / 2; } .im-arrows .im-key:nth-child(4) { grid-area: 2 / 3; }
        .im-key.im-on { color: var(--c); border-color: var(--c); background: color-mix(in srgb, var(--c) 14%, var(--color-bg-light)); }
        .im-key.im-held { color: #fff; background: var(--c); transform: translateY(1px); border-bottom-width: 1px; }
        .im-other { display: flex; flex-wrap: wrap; gap: 0.25rem; align-items: center; font-size: 0.75rem; color: var(--color-text-muted); }

        /* Controller */
        .im-lower { display: flex; gap: 0.6rem; align-items: stretch; flex-wrap: wrap; }
        .im-card-pad { flex: 0 0 auto; }
        .im-pad { display: block; width: 14.5rem; height: auto; filter: drop-shadow(0 1px 1px color-mix(in srgb, black 10%, transparent)); }
        .im-pad-gone .im-pad { opacity: 0.5; }
        .im-pad-state { display: inline-flex; gap: 0.3rem; align-items: center; margin-left: auto; padding-left: 0.6rem; text-transform: none; letter-spacing: 0; font-weight: 400; }
        .im-pad-state i { width: 0.45rem; height: 0.45rem; border-radius: 50%; background: var(--color-success); }
        .im-pad-gone .im-pad-state i { background: color-mix(in srgb, var(--color-text) 30%, transparent); }
        .im-body { fill: color-mix(in srgb, var(--color-text) 7%, var(--color-bg-light)); stroke: color-mix(in srgb, var(--color-text) 24%, transparent); stroke-width: 1.5; }
        .im-well { fill: color-mix(in srgb, var(--color-text) 10%, var(--color-bg-light)); stroke: none; }
        .im-dpad-base { fill: color-mix(in srgb, var(--color-text) 12%, var(--color-bg-light)); }
        .im-ctl { fill: var(--color-bg-light); stroke: color-mix(in srgb, var(--color-text) 30%, transparent); stroke-width: 1.2; }
        .im-pad text { font: 700 9px system-ui, sans-serif; fill: color-mix(in srgb, var(--color-text) 45%, transparent); text-anchor: middle; dominant-baseline: central; }
        .im-pad .im-axis { font-size: 12px; fill: var(--c, transparent); }
        .im-pad .im-on .im-ctl { stroke: var(--c); stroke-width: 2; fill: color-mix(in srgb, var(--c) 18%, var(--color-bg-light)); }
        .im-pad .im-on text { fill: var(--c); }
        .im-pad .im-held .im-ctl { fill: var(--c); } .im-pad .im-held text:not(.im-axis) { fill: #fff; }

        /* Pressed without its hold (crossed, red), the hold to press (amber, pulsing) */
        .im-key.im-blocked { color: var(--color-danger); border-color: var(--color-danger); border-style: dashed; background: color-mix(in srgb, var(--color-danger) 12%, var(--color-bg-light)); text-decoration: line-through; }
        .im-pad .im-blocked .im-ctl { stroke: var(--color-danger); stroke-dasharray: 3 2; fill: color-mix(in srgb, var(--color-danger) 14%, var(--color-bg-light)); }
        .im-key.im-needed { color: #fff; background: var(--color-warning); border-color: var(--color-warning); animation: im-pulse 0.7s ease-in-out infinite alternate; }
        .im-pad .im-needed .im-ctl { fill: var(--color-warning); stroke: var(--color-warning); animation: im-pulse-svg 0.7s ease-in-out infinite alternate; }
        @keyframes im-pulse { from { box-shadow: 0 0 0 0 color-mix(in srgb, var(--color-warning) 60%, transparent); } to { box-shadow: 0 0 0 4px transparent; } }
        @keyframes im-pulse-svg { from { opacity: 1; } to { opacity: 0.55; } }
        @media (prefers-reduced-motion: reduce) { .im-key.im-needed, .im-pad .im-needed .im-ctl { animation: none; } }

        /* Off: the map is a preview, in gray */
        .im-off .im-on { filter: grayscale(1); opacity: 0.75; }

        /* Legend */
        .im-legend { flex: 1 1 11rem; display: flex; flex-direction: column; gap: 0.35rem; justify-content: center; min-width: 11rem; }
        .im-cmd { display: flex; gap: 0.5rem; align-items: flex-start; min-width: 0; }
        .im-cmd i { width: 0.6rem; height: 0.6rem; margin-top: 0.3rem; border-radius: 0.18rem; background: var(--c); flex: none; }
        .im-cmd-text { display: flex; flex-direction: column; min-width: 0; line-height: 1.25; }
        .im-cmd-name { font-weight: 600; overflow-wrap: anywhere; color: var(--color-text); }
        .im-cmd-what { color: var(--color-text-muted); font-size: 0.75rem; }

        .im-taken { display: flex; flex-wrap: wrap; gap: 0.3rem 0.75rem; align-items: center; padding-top: 0.5rem; border-top: 1px solid var(--im-line); font-size: 0.75rem; color: var(--color-text-muted); }
        .im-taken-item { display: inline-flex; gap: 0.3rem; align-items: center; color: var(--color-text); }
        .im-taken .im-key { --u: 1.15rem; width: auto; padding: 0 0.3rem; }
    `;
    document.head.appendChild(style);
}
