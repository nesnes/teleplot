class ConnectionTeleplotServer extends Connection{
    constructor(){
        super();
        this.name=""
        this.type = "teleplot-server";
        this.inputs = [];
        this.socket = null;
        this.address = "";
        this.port = "";
        this.udp = new DataInputUDP(this, "UDP");
        this.inputs.push(this.udp);
        this.closed = false;        // Closed on purpose (disconnect): no more tries
        this.everConnected = false; // To tell "lost" from "never reached"
        this.nextRetryAt = 0;       // When the next try will happen (ms, Date.now()), 0 when none is planned
        this.retryTimer = undefined;
        this.clockOffset = undefined; // What to add to a time of the server to get a date here (ms), see __serverClockOffset
        this.clockCheckedAt = 0;
        // Commands (doc/telecmd.md): the server tells who sent each packet (a sender index), writes go back to that sender
        this.senders = {};        // sender index -> its address ("192.168.1.12:50123"), for display
        this.writes = false;      // The server said hello: it can send commands back (a V1 server cannot)
        this.readOnly = false;    // It was started with --read-only
        this.__binarySenders = []; // Senders of the packets of the binary messages to come, as the text messages announced them
        // Given by the host of the page instead of a WebSocket to the server (the VS Code extension, doc/vscode.md): a function
        // (url) => an object shaped like a WebSocket (send, close, binaryType, onopen / onmessage / onclose / onerror), called for
        // each try; and the name shown for this source ("" = address:port)
        this.createSocket = null;
        this.displayName = "";
        this.relayedBy = ""; // Who relays the UDP packets, for display: "" = a Teleplot server
        this.closeReason = ""; // Why the last socket closed, when it said (the reason of its close event)
        // A public server (teleplot.fr, doc/online.md) gives each page a session: a UDP port of its own. sessionToken: asked for when
        // connecting (null: not asked, "": a new one), kept from the hello so that a try again gets the same port. session: what the
        // server said {host, udpPort} (null: not a public server), or {error}
        this.sessionToken = null;
        this.session = null;
    }

    connect(_address, _port){
        this.name = this.displayName || _address+":"+_port;
        this.address = _address;
        this.port = _port;
        this.udp.address = this.address;
        this.closed = false;
        this.nextRetryAt = 0;
        this.clockOffset = undefined; // (a server that restarted counts its time from zero again)
        this.writes = false;
        this.__binarySenders = [];
        clearTimeout(this.retryTimer);
        if(this.socket) { this.socket.onclose = null; this.socket.close(); } // A try that is replaced must not plan another one
        const secure = typeof location !== "undefined" && location.protocol == "https:"; // (an https page may not open ws://: a server behind an https proxy)
        const url = (secure ? "wss://" : "ws://")+this.address+":"+this.port+(this.sessionToken !== null ? "/?session="+encodeURIComponent(this.sessionToken) : "");
        this.socket = this.createSocket ? this.createSocket(url) : new WebSocket(url);
        this.socket.binaryType = "arraybuffer"; // Default is Blob, whose async decoding doesn't guarantee the packets order
        this.socket.onopen = (event) => {
            this.closeReason = "";
            setTimeout(()=>{
                this.udp.connected = true;
                this.connected = true;
                this.everConnected = true;
            }, 30)
        };
        this.socket.onclose = (event) => {
            this.closeReason = (event && event.reason) ? String(event.reason) : "";
            this.udp.connected = false;
            this.connected = false;
            for(let input of this.inputs){
                input.disconnect();
            }
            if(this.closed) return;
            this.nextRetryAt = Date.now() + 2000;
            this.retryTimer = setTimeout(()=>{
                this.connect(this.address, this.port);
            }, 2000);
        };
        this.socket.onmessage = (msgWS) => {
            // Binary message from client (through server): one packet, or several framed like a binary data file
            if (msgWS.data instanceof ArrayBuffer) {
                this.__receiveBinary(msgWS.data);
                return;
            }
            // Text message reformated to json by teleplot server
            let msg = JSON.parse(msgWS.data);
            if(msg.hello) {
                this.writes = true;
                this.readOnly = msg.hello.readOnly === true;
                this.senders = Object.assign({}, msg.hello.senders);
                if(msg.hello.session) this.__session(msg.hello.session);
                return;
            }
            if(msg.senders) Object.assign(this.senders, msg.senders);
            if(Array.isArray(msg.binary)) this.__binarySenders.push(...msg.binary);
            if(Array.isArray(msg.packets)) {
                this.__receivePackets(msg);
            }
            else if("id" in msg){
                for(let input of this.inputs){
                    if(input.id == msg.id){
                        input.onMessage(msg);
                        break;
                    }
                }
            }
            else{
                // Teleplot V1 server: one text for all the packets of a batch, dated on the clock of the server, which may not be
                // the one of this machine. The time of reception is used.
                delete msg.timestamp;
                this.udp.onMessage(msg);
            }
        };
        return true;
    }

    // The session a public server gave this page: its UDP port is where the devices send (shown by the page), its token is asked for
    // again on the next tries; the application is told (TELEPLOT.connection.onSessionHooks), to keep the token and show the address
    __session(session) {
        if(session.error) { this.session = { error: String(session.error) }; this.closeReason = this.session.error; }
        else {
            this.session = { host: String(session.host || this.address), udpPort: Number(session.udpPort) };
            if(typeof session.token == "string" && this.sessionToken !== null) this.sessionToken = session.token;
            this.udp.port = this.session.udpPort;
        }
        for(let hook of TELEPLOT.connection.onSessionHooks) {
            try { hook(this, this.session, this.sessionToken); } catch(e) { console.error(e); }
        }
    }

    // Text packets from the server: { time, packets: [[time, text, sender]...], dropped }. Each packet comes with the time the server
    // received it and the message with the time it was sent, both on the clock of the server: a sample without a timestamp is
    // dated when the server received it, not when the batch reached the page. "sender": who sent it (an index, see write).
    __receivePackets(msg, now=Date.now()) {
        if(msg.dropped > 0) this.stats.dropped += msg.dropped;
        if(typeof msg.time != "number") return;
        let offset = this.__serverClockOffset(msg.time, now);
        for(let packet of msg.packets) {
            this.udp.onMessage({ data: packet[1], timestamp: packet[0] + offset }, packet[2]);
        }
    }

    // What to add to a time of the server (ms on a clock that only counts) to get a date on this machine (Connection.lowestOffset;
    // 5 s above: the computer slept)
    __serverClockOffset(serverTime, now) {
        let clock = { offset: this.clockOffset, checkedAt: this.clockCheckedAt };
        this.clockOffset = Connection.lowestOffset(clock, serverTime, now, 5000);
        this.clockCheckedAt = now;
        return this.clockOffset;
    }

    __receiveBinary(buffer) {
        let magic = TELEPLOT.protocol.FILE_MAGIC;
        let bytes = new Uint8Array(buffer);
        let framed = bytes.length >= magic.length;
        for(let i = 0; framed && i < 5; i++) framed = bytes[i] === magic[i]; // "TPLT" and the line feed, as files (160-files.js)
        if(!framed) return this.udp.onMessage(buffer, this.__binarySenders.shift());
        let view = new DataView(buffer);
        let at = magic.length;
        while(at < buffer.byteLength) {
            let length = at + 4 <= buffer.byteLength ? view.getUint32(at, true) : Infinity;
            at += 4;
            if(at + length > buffer.byteLength) { this.receive(() => false); break; } // cut short: counted as a problem
            this.udp.onMessage(buffer.slice(at, at + length), this.__binarySenders.shift()); // (a copy: what a packet stores must not keep the whole batch alive)
            at += length;
        }
    }

    // Closes for good: no automatic try after this (connect() or retry() start again)
    disconnect(){
        this.closed = true;
        this.nextRetryAt = 0;
        clearTimeout(this.retryTimer);
        if(this.socket){
            this.socket.close();
            this.socket = null;
        }
        this.connected = false;
        this.udp.connected = false;
    }

    // Try again now, without waiting for the next automatic try
    retry(){
        if(!this.connected) this.connect(this.address, this.port);
    }

    sendServerCommand(command){
        if(this.socket) this.socket.send(JSON.stringify(command));
    }

    whyNotWritable() {
        if(!this.connected) return "Not connected to the server";
        if(!this.writes) return "This server cannot send commands back: it is older than the commands";
        if(this.readOnly) return "The server is read-only (started with --read-only)";
        return "";
    }

    // A command goes back to the device that sent the telemetry (its sender index), through the server
    write(message) {
        if(!this.canWrite() || !this.socket) return false;
        let to = message.telemetry ? message.telemetry.endpoint : undefined;
        if(to === undefined) return false; // (a telemetry the server did not say the sender of)
        if(message.bytes) {
            let text = "";
            for(let byte of message.bytes) text += String.fromCharCode(byte);
            this.socket.send(JSON.stringify({ writeBinary: btoa(text), to }));
        }
        else this.socket.send(JSON.stringify({ write: message.text, to }));
        return true;
    }

    updateCMDList(){
        for(let input of this.inputs){
            input.updateCMDList();
        }
    }

    createInput(type) {
        if(type=="serial") {
            let serialIn = new DataInputSerial(this, "Serial");
            this.inputs.push(serialIn);
        }
    }
}



// Called when a public server gives a connection its session: hook(connection, session {host, udpPort} or {error}, token)
TELEPLOT.connection.onSessionHooks = [];

// options: { socket: (url) => an object shaped like a WebSocket, used instead of a WebSocket; name: shown instead of address:port;
// session: the token of the session kept from a public server ("" = ask for one: the server ignores it when it is not public);
// relayedBy: who relays the UDP packets ("VS Code") }. Used by the VS Code extension, whose webview gets the messages of its relay
// through postMessage (doc/vscode.md)
TELEPLOT.connection.addConnectionTeleplotServer = function(address=window.location.hostname, port=window.location.port, options={}) {
    let created = new ConnectionTeleplotServer();
    if(typeof options.socket === "function") created.createSocket = options.socket;
    if(options.name) created.displayName = String(options.name);
    if(options.relayedBy) created.relayedBy = String(options.relayedBy);
    if(typeof options.session === "string") created.sessionToken = options.session;
    TELEPLOT.connection.connections.push(created);
    let conn = TELEPLOT.connection.connections[TELEPLOT.connection.connections.length - 1]; // (as the list holds it: reactive when the application made it so)
    conn.connect(address,port);
    return conn;
}