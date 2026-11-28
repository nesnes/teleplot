/*
 * Color codes of terminals (ANSI escape sequences) in the lines a board writes: ESP-IDF colors its logs ("\x1b[0;32mI (312) ...\x1b[0m"),
 * so do Zephyr, MicroPython's REPL, many shells. A console shows them as colors; what is stored (the log telemetry of the port) is the
 * text without them (doc/sources.md "Serial ports").
 * TELEPLOT.ansi.parse(text, state) -> { text (without any escape sequence), spans (null without colors: [{text, fg, bold}]) }
 *   state ({fg, bold}, changed): the colors carry over from one line to the next, as in a terminal; fg is a name of ANSI.COLORS or a
 *   "#rrggbb" (38;2;r;g;b), null = the default
 * TELEPLOT.ansi.strip(text): the text without its escape sequences
 */
const _ANSI_SEQUENCE = /\x1b(?:\[([0-9;?]*)([@-~])|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g; // CSI, OSC (titles, links), and 2-byte escapes
const _ANSI_COLORS = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];

TELEPLOT.ansi = {
    COLORS: _ANSI_COLORS,
    newState() { return { fg: null, bold: false }; },
    strip(text) {
        return text.indexOf("\x1b") < 0 ? text : text.replace(_ANSI_SEQUENCE, "");
    },
    parse(text, state = TELEPLOT.ansi.newState()) {
        if(text.indexOf("\x1b") < 0) {
            // No sequence: the colors in force still apply (a line between "\x1b[31m" and "\x1b[0m")
            return { text, spans: state.fg || state.bold ? [{ text, fg: state.fg, bold: state.bold }] : null };
        }
        let spans = [], plain = "", at = 0, match;
        let add = (piece) => {
            if(!piece) return;
            plain += piece;
            let last = spans[spans.length - 1];
            if(last && last.fg === state.fg && last.bold === state.bold) last.text += piece;
            else spans.push({ text: piece, fg: state.fg, bold: state.bold });
        };
        _ANSI_SEQUENCE.lastIndex = 0;
        while((match = _ANSI_SEQUENCE.exec(text)) !== null) {
            add(text.slice(at, match.index));
            at = _ANSI_SEQUENCE.lastIndex;
            if(match[2] === "m") _ansi_sgr(match[1], state); // Colors; every other sequence (cursor, erase...) is only removed
        }
        add(text.slice(at));
        let colored = spans.some((span) => span.fg || span.bold);
        return { text: plain, spans: colored ? spans : null };
    },
};

// Select Graphic Rendition: "0;32", "1", "38;5;208", "38;2;255;128;0"
function _ansi_sgr(params, state) {
    let codes = params === "" ? [0] : params.split(";").map((p) => p === "" ? 0 : Number(p));
    for(let i = 0; i < codes.length; i++) {
        let c = codes[i];
        if(c === 0) { state.fg = null; state.bold = false; }
        else if(c === 1) state.bold = true;
        else if(c === 22) state.bold = false;
        else if(c >= 30 && c <= 37) state.fg = _ANSI_COLORS[c - 30];
        else if(c >= 90 && c <= 97) state.fg = "bright-" + _ANSI_COLORS[c - 90];
        else if(c === 39) state.fg = null;
        else if(c === 38 && codes[i + 1] === 5) { state.fg = _ansi_256(codes[i + 2]); i += 2; }
        else if(c === 38 && codes[i + 1] === 2) {
            let hex = (n) => Math.max(0, Math.min(255, n | 0)).toString(16).padStart(2, "0");
            state.fg = "#" + hex(codes[i + 2]) + hex(codes[i + 3]) + hex(codes[i + 4]);
            i += 4;
        }
        else if(c === 48 && (codes[i + 1] === 5 || codes[i + 1] === 2)) i += codes[i + 1] === 5 ? 2 : 4; // (backgrounds: not drawn)
    }
}

// A color of the 256 of xterm: the 16 named ones, the 6x6x6 cube, the grays
function _ansi_256(n) {
    if(!(n >= 0 && n < 256)) return null;
    if(n < 8) return _ANSI_COLORS[n];
    if(n < 16) return "bright-" + _ANSI_COLORS[n - 8];
    let hex = (v) => v.toString(16).padStart(2, "0");
    if(n >= 232) { let g = 8 + (n - 232) * 10; return "#" + hex(g) + hex(g) + hex(g); }
    n -= 16;
    let level = (v) => v === 0 ? 0 : 55 + v * 40;
    return "#" + hex(level(Math.floor(n / 36))) + hex(level(Math.floor(n / 6) % 6)) + hex(level(n % 6));
}
