// The webview as a page of the relay of the server (packages/server/relay.js): what the relay sends it is posted to the webview, where
// the bridge (webview/bridge.js) gives it to the library as the messages of a WebSocket. The webview acknowledges each message it read,
// so the relay sees how much waits (bufferedAmount) and drops packets for a webview that cannot keep up, as for a slow browser page.
// Messages: doc/vscode.md "Bridge messages".

// post(message): posts to the webview (webview.postMessage)
function createRelayPage(post) {
    const waiting = new Map(); // seq -> bytes not acknowledged yet
    let seq = 0;
    const page = {
        readyState: 1,
        bufferedAmount: 0,
        send(data, { binary } = {}) {
            if (page.readyState != 1) return;
            seq++;
            let size;
            if (binary) {
                // A copy: a Buffer of Node can be a view of a bigger pool, which the webview would receive whole
                let bytes = new Uint8Array(data.byteLength);
                bytes.set(data);
                size = bytes.byteLength;
                post({ t: "ws.binary", seq, data: bytes });
            }
            else {
                size = data.length;
                post({ t: "ws.text", seq, data });
            }
            waiting.set(seq, size);
            page.bufferedAmount += size;
        },
        // The webview read the messages up to this one
        ack(upTo) {
            for (let [n, size] of waiting) {
                if (n > upTo) break;
                page.bufferedAmount -= size;
                waiting.delete(n);
            }
        },
        close() {
            page.readyState = 3;
            waiting.clear();
            page.bufferedAmount = 0;
        },
    };
    return page;
}

module.exports = { createRelayPage };
