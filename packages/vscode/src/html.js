// The page of the webview: the webapp's index.html as it is, with what a webview needs before it. See doc/vscode.md "Webview".
// - <base href>: the relative links of the webapp (scripts, styles, media/pawn.stl...) are files of the extension
// - a Content Security Policy: scripts of the extension only (each one gets the nonce), Vue compiles its templates (unsafe-eval),
//   the depth map decoder is a Worker made from a blob, pictures and textures are data: / blob: URLs, a running Teleplot server can be
//   reached over ws:
// - the bridge (webview/bridge.js) first, with what the extension gives the page at load (window.teleplotBoot)
const crypto = require("crypto");

function nonce() { return crypto.randomBytes(18).toString("base64").replace(/[^A-Za-z0-9]/g, ""); }

// What can be written inside a <script>: JSON that cannot end it
function scriptJSON(value) { return JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029"); }

// index: the text of the webapp's index.html
// options: { webappUri, bridgeUri (strings: webview URIs), cspSource (webview.cspSource), connect: [more sources for connect-src],
//            boot: what the page gets as window.teleplotBoot }
function buildHtml(index, options) {
    const n = nonce();
    const csp = [
        "default-src 'none'",
        `script-src 'nonce-${n}' 'unsafe-eval' ${options.cspSource}`,
        `style-src ${options.cspSource} 'unsafe-inline'`,
        `font-src ${options.cspSource} data:`,
        `img-src ${options.cspSource} data: blob:`,
        `media-src ${options.cspSource} data: blob:`,
        `connect-src ${options.cspSource} data: blob: ${(options.connect || []).join(" ")}`.trim(),
        "worker-src blob:",
    ].join("; ");
    const base = options.webappUri.endsWith("/") ? options.webappUri : options.webappUri + "/";
    const head = [
        `<base href="${base}">`,
        `<meta http-equiv="Content-Security-Policy" content="${csp}">`,
        `<script nonce="${n}">window.teleplotBoot = ${scriptJSON(options.boot || {})};</script>`,
        `<script nonce="${n}" src="${options.bridgeUri}"></script>`,
    ].join("\n  ");
    let html = index.replace(/<head>/i, (tag) => `${tag}\n  ${head}`);
    // Every script of the webapp, inline or not, gets the nonce
    html = html.replace(/<script(?![^>]*\bnonce=)(\s|>)/gi, (match, after) => `<script nonce="${n}"${after}`);
    return html;
}

module.exports = { buildHtml };
