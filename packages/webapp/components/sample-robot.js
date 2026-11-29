/*
 * Sample data: a tiny robot wandering in a 4 x 3 m arena, to demo every kind of telemetry.
 * Self-contained: only uses the Teleplot API (TP.datastore, TP.view, TP.dashboards).
 * Numbers (wheels, current, battery, gyro, distance), 2D numbers (position), text (state, zone, and one log per subsystem merged in a Log view), image (camera),
 * ranges (battery, heading, distance: a bar under their value) and thresholds (currents, battery, and how close a wall may get: that one changes
 * as the robot does, so its line on the chart is a step), a timeline of the states and logs (with what its camera does for each
 * picture as a stack: a row per level, two of its steps really measured), the state as marks on a chart,
 * 3D (the robot in its arena: shapes for the floor, the walls, the body, the wheels, a screen showing the camera, what the distance sensor hits; a 3D point for its path).
 * Frame of the 3D telemetries: x forward, y left, z up, in meters.
 * Frames: what the robot carries (wheels, screen, camera, lidar, an arrow for its heading, the circle of how far it looks) is described
 * once, in the frame of its body: only the body is moved. 2D: flat shapes (a zone, texts, the arrow, the circle) and a map, a 2D view
 * of the same telemetries as the 3D scene. Pixels: what the robot "detects" is drawn in the pixels of the camera pictures.
 * The camera is a real one: a wide angle lens with distortion, whose pictures are computed pixel by pixel from the arena. It publishes its
 * intrinsics, its distortion and where it is, so that an image view can draw the 3D telemetries over its pictures. Next to it a depth camera
 * (robot.depth, the same lens) measures the distance of what each pixel sees: a depth map in millimetres (RAW gray16, scale 0.001),
 * shown in colors and placed in the 3D scene and on the map.
 * Graphs (doc/graph.md): its state (robot.state) is a state machine (its states and transitions are a structure: enum and edges
 * samples), and what it decides 5 times per second is a behavior tree (robot.bt: a stack with the result of each node), each drawn by a
 * graph view (tabs at the bottom).
 * Commands (doc/telecmd.md, switch CMD on): it is a source of the page (a local connection) that declares what it takes, as a device
 * would with ATTR lines: a speed limit (it cannot go above 0.6 m/s: asked more, it keeps 0.6), its motors, a mode (auto, manual,
 * idle: manual is refused while the motors are off), velocities for a joystick (cmd_vel, one stick: it cannot go sideways; refused with an err while it is not in manual mode), its pose
 * (moved on the map: where it believes it is), and actions: reset odometry (asks first), go to (a target and an optional speed),
 * stop (red), dock (to be held). It reads the lines the page writes (handleCommand) and answers with the lines of a device.
 *
 *   const robot = createRobotSample(TP);   // robot.start(), robot.stop(), robot.running, robot.dashboard
 */
function createRobotSample(TP) {
    const P = TP.protocol;
    const W = 4, H = 3, WHEEL_BASE = 0.3, STEP = 0.02; // arena (m), distance between wheels (m), simulation step (s)
    const WALL_T = 0.03, WALL_TALL = 0.3; // walls: thickness and height (m)
    // Camera: at the front of the robot, looking forward. Pinhole model in pixels (center of the top left pixel = 0, 0) + lens distortion k1, k2, p1, p2, k3
    const CAMERA = { width: 160, height: 120, fx: 105, fy: 105, cx: 79.5, cy: 59.5, distortion: [-0.26, 0.07, 0, 0, 0], forward: 0.12, up: 0.2 };
    const WALL_COLORS = ["#c0392b", "#e67e22", "#2980b9", "#27ae60"]; // walls at x = 0, x = W, y = 0, y = H: same colors in the camera image and in the 3D view
    const noise = (s) => (Math.random() + Math.random() + Math.random() - 1.5) * s; // ~gaussian

    // --- Simulation: unicycle that drives straight and turns away from walls ---
    const bot = { x: 1, y: 1, a: 0.5, v: 0, w: 0, vl: 0, vr: 0, state: "forward", until: 0, battery: 25.2, t: 0, reach: 0.5,
        speedLimit: 0.4, motors: 1, mode: "auto", cmd: { x: 0, yaw: 0, at: -1 }, goal: null }; // (commands: see handleCommand)
    const MAX_SPEED = 0.6, CMD_HOLD = 0.3; // What its motors can do (m/s); a velocity command older than this (s) is dropped
    const DOCK = [0.15, 0.15, 0.95, 0.7]; // The zone drawn on the floor: x and y of two opposite corners

    // Distance to the arena walls along an angle, and which wall (0..3) is hit
    function ray(a) {
        const dx = Math.cos(a), dy = Math.sin(a);
        const hits = [dx > 0 ? (W - bot.x) / dx : -bot.x / dx, dy > 0 ? (H - bot.y) / dy : -bot.y / dy];
        const wall = hits[0] < hits[1] ? 0 : 1;
        return { d: hits[wall], wall: wall * 2 + (wall ? dy > 0 : dx > 0) };
    }

    function step() {
        bot.t += STEP;
        const d = ray(bot.a).d;
        // How close a wall may get before the robot turns: it is more careful every other half minute (a limit that changes over time)
        const reach = Math.floor(bot.t / 30) % 2 ? 0.8 : 0.5;
        if (reach != bot.reach) { bot.reach = reach; log("robot.nav.log", "INFO", `Keeping ${reach} m from the walls`); }
        if (bot.state == "forward" && d < bot.reach) {
            bot.state = "turning";
            bot.dir = Math.random() < 0.5 ? -1 : 1;
            bot.until = bot.t + 0.6 + Math.random() * 1.2;
            log("robot.nav.log", "INFO", `Wall at ${d.toFixed(2)} m, turning ${bot.dir > 0 ? "left" : "right"}`);
        } else if (bot.state == "turning" && bot.t > bot.until) {
            bot.state = "forward";
            log("robot.nav.log", "INFO", "Path clear, driving forward");
        }
        if (bot.motors && bot.state == "motors off") bot.state = bot.mode == "auto" ? "forward" : bot.mode; // (powered again)
        let vTarget = bot.state == "forward" ? bot.speedLimit : 0;
        let wTarget = bot.state == "turning" ? 1.5 * bot.dir : 0;
        // Commands: a target to reach, a joystick, or nothing at all
        if (bot.goal) {
            const dx = bot.goal.x - bot.x, dy = bot.goal.y - bot.y, distance = Math.hypot(dx, dy);
            let error = Math.atan2(dy, dx) - bot.a;
            error = Math.atan2(Math.sin(error), Math.cos(error));
            wTarget = Math.max(-2, Math.min(2, 3 * error));
            vTarget = Math.abs(error) < 0.6 ? Math.min(bot.goal.speed, distance * 1.5) : 0;
            bot.state = "going";
            if (distance < 0.04) { answer(bot.goal.name, bot.goal.id, "ok"); bot.goal = null; bot.state = "forward"; if (bot.mode == "dock") setMode("idle"); }
        }
        else if (bot.mode == "manual") {
            const fresh = bot.t - bot.cmd.at < CMD_HOLD; // (the device stops by itself when the page stops sending)
            vTarget = fresh ? bot.cmd.x * MAX_SPEED : 0;
            wTarget = fresh ? bot.cmd.yaw * 2 : 0;
            bot.state = fresh && (bot.cmd.x || bot.cmd.yaw) ? "driven" : "waiting";
        }
        else if (bot.mode == "idle") { vTarget = 0; wTarget = 0; bot.state = "idle"; }
        if (!bot.motors) { vTarget = 0; wTarget = 0; bot.state = "motors off"; }
        const prevVl = bot.vl, prevVr = bot.vr;
        bot.v += (vTarget - bot.v) * STEP / 0.2; // first-order lag: motors don't answer instantly
        bot.w += (wTarget - bot.w) * STEP / 0.2;
        bot.a += bot.w * STEP;
        bot.x += Math.cos(bot.a) * bot.v * STEP;
        bot.y += Math.sin(bot.a) * bot.v * STEP;
        bot.vl = bot.v - bot.w * WHEEL_BASE / 2;
        bot.vr = bot.v + bot.w * WHEEL_BASE / 2;
        bot.il = 0.2 + Math.abs(bot.vl) * 1.5 + Math.abs(bot.vl - prevVl) / STEP * 0.8;
        bot.ir = 0.2 + Math.abs(bot.vr) * 1.5 + Math.abs(bot.vr - prevVr) / STEP * 0.8;
        bot.battery = Math.max(20, bot.battery - 0.0004 * STEP * 50); // slow discharge
        // Logs from the other subsystems: each one is its own text telemetry
        for (const [side, i] of [["left", bot.il], ["right", bot.ir]]) {
            if (i > 1.6 && bot.t - (bot.lastSpike || 0) > 1.5) { bot.lastSpike = bot.t; log("robot.motor.log", "WARN", `${side} motor current spike: ${i.toFixed(2)} A`); }
        }
        if (bot.t - (bot.lastPower || 0) > 4) { bot.lastPower = bot.t; log("robot.power.log", "INFO", `Battery ${bot.battery.toFixed(2)} V, drawing ${(bot.il + bot.ir).toFixed(2)} A`); }
        if (bot.t - (bot.lastCam || 0) > 7) { bot.lastCam = bot.t; log("robot.camera.log", Math.random() < 0.2 ? "WARN" : "INFO", Math.random() < 0.2 ? "Frame dropped, USB bandwidth low" : "Streaming 5 fps, exposure auto"); }
    }

    // --- Telemetry output ---
    const put = (name, type, values, unit) => {
        let telem = TP.datastore.getTelemetry(name);
        if (!telem) {
            telem = TP.datastore.getOrCreateTelemetry(name);
            telem.setAttribute(P.TELEM_ATTR_AUTOPLOT, false); // We build our own dashboard: no automatic one for these
            if (unit) telem.setAttribute(P.TELEM_ATTR_UNIT, unit);
        }
        telem.addData(type, [Date.now() / 1000], values.map(v => [v]));
    };
    // What a number is expected between (an attribute: a bar under its value) and its thresholds (data: [name, "<" or ">", value, color]),
    // said again when they were forgotten (data cleared from the Data menu)
    const describe = (name, range, thresholds = []) => {
        const telem = TP.datastore.getTelemetry(name);
        if (range && !telem.getAttribute(P.TELEM_ATTR_RANGE)) telem.setAttribute(P.TELEM_ATTR_RANGE, { min: range[0], max: range[1] });
        if (thresholds.length && !telem.data[P.SECTION_TYPE_TELEM_DATA_THRESHOLD]) for (const threshold of thresholds) limit(name, ...threshold);
    };
    const limit = (name, thresholdName, operator, value, color = "") => put(name, P.SECTION_TYPE_TELEM_DATA_THRESHOLD, [operator == ">" ? P.THRESHOLD_ABOVE : P.THRESHOLD_BELOW, value, thresholdName, color]);
    const NUMBER = P.SECTION_TYPE_TELEM_DATA_NUMBER, NUMBER_2D = P.SECTION_TYPE_TELEM_DATA_NUMBER_2D;
    const TEXT = P.SECTION_TYPE_TELEM_DATA_TEXT, IMAGE = P.SECTION_TYPE_TELEM_DATA_IMAGE;
    const log = (name, level, text) => { // One text telemetry per subsystem, merged by the Log view; they share the view label "logs"
        put(name, TEXT, [`[${level}] ${text}`]);
        TP.datastore.getTelemetry(name).setAttribute(P.TELEM_ATTR_VIEW_LABEL, "logs");
        TP.datastore.getTelemetry(name).setAttribute(P.TELEM_ATTR_LOG, true); // Text emitted as a log (robot.state is text emitted as a state)
    };

    // --- Commands: the robot is a source of the page, it declares what it takes and reads what the page writes ---
    let device = null; // Its connection (TP.connection.addConnectionLocal), made on start
    const send = (lines) => { if (device) device.sendText(lines); }; // Lines a device would send, read by the page as usual
    const answer = (name, id, status, text = "") => send(`ACK|${name}#${id}:${status}${text ? ":" + text : ""}`);
    function declareCommands() {
        send([
            "ATTR|robot.speed_limit|write|min=0|max=0.8|step=0.05|unit=m/s|keys=+:-|pad=up:down|desc=Cruise speed. The motors cannot go above 0.6 m/s",
            "ATTR|robot.motors|write=bool|keys=p|pad=y|desc=Power of the motors",
            "ATTR|robot.mode|write|desc=auto: wanders and avoids walls; manual: the joystick drives; idle: stays still",
            "robot.mode:auto#wanders,manual#joystick,idle#stays still|enum", // (the texts it can take, with a caption)
            "ATTR|robot.cmd_vel|write=pose2d|axes=x,yaw|rate=20|hold=300|min=-1|max=1|keys=KeyW:KeyS,KeyA:KeyD|pad=rb&-ls.y,rb&-rs.x|desc=Joystick (manual mode): forward speed and turn. Keys under the left hand, or a controller: RB held and the sticks",
            "ATTR|robot.pose|write=pose2d|desc=Where the robot believes it is: move it on the map to correct it",
            "ATTR|robot.odometry.reset|action|title=Reset odometry|confirm|desc=Forgets the path driven so far",
            "ATTR|robot.goto|action|title=Go to|desc=Drives to a point of the arena, then goes on",
            "ATTR|robot.goto|arg=target|type=xy|unit=m|desc=Where to go, x and y in the arena (0 to 4, 0 to 3)",
            "ATTR|robot.goto|arg=speed|type=number|optional|default=0.3|min=0.05|max=0.6|unit=m/s|desc=How fast",
            "ATTR|robot.stop|action|title=Stop|color=#d6453d|keys=Space|pad=b|desc=Stops what it is doing: idle mode",
            "ATTR|robot.dock|action|title=Dock|longpress|keys=k|pad=a|desc=Drives to its dock (hold the button 1 s)",
        ].join("\n"));
        for (const name of ["robot.speed_limit", "robot.motors", "robot.mode", "robot.cmd_vel", "robot.pose", "robot.odometry.reset", "robot.goto", "robot.stop", "robot.dock"]) {
            TP.datastore.getTelemetry(name).setAttribute(P.TELEM_ATTR_AUTOPLOT, false); // (in its own dashboard, not the automatic one)
        }
        publishSettings();
    }
    // What it applies, as a device publishes it: the page knows a setting was applied when this comes back
    function publishSettings() {
        send([`robot.speed_limit:${bot.speedLimit}`, `robot.motors:${bot.motors}`, `robot.mode:${bot.mode}|t`].join("\n"));
    }
    function setMode(mode) { bot.mode = mode; if (mode != "auto") bot.state = mode; else bot.state = "forward"; publishSettings(); }
    // A line written by the page: "name:value" for a setting, "!name#id:arg=value:arg=value" for a call (doc/telecmd.md)
    function handleCommand(line) {
        const unescape = (text) => text.replace(/%([0-9A-Fa-f]{2})/g, (m, hex) => String.fromCharCode(parseInt(hex, 16)));
        if (line.startsWith("!")) {
            const [head, ...fields] = line.substring(1).split(":");
            const [name, idText] = head.split("#"), id = Number(idText);
            if (calls.has(name + "#" + id)) return answer(name, id, calls.get(name + "#" + id)); // (sent again: answered again, not run twice)
            const args = {};
            for (const field of fields) { const at = field.indexOf("="); args[unescape(field.substring(0, at))] = unescape(field.substring(at + 1)); }
            const done = (status, text) => { calls.set(name + "#" + id, status); if (calls.size > 50) calls.delete(calls.keys().next().value); answer(name, id, status, text); };
            if (name == "robot.odometry.reset") { const path = TP.datastore.getTelemetry("robot.path"); if (path) path.clearData(); return done("ok"); }
            if (name == "robot.stop") { if (bot.goal) answer(bot.goal.name, bot.goal.id, "err", "stopped"); bot.goal = null; setMode("idle"); return done("ok"); }
            if (name == "robot.goto" || name == "robot.dock") {
                const target = name == "robot.dock" ? [(DOCK[0] + DOCK[2]) / 2, (DOCK[1] + DOCK[3]) / 2] : String(args.target || "").split(",").map(Number);
                if (target.length != 2 || target.some((v) => !Number.isFinite(v))) return done("err", "target: x,y");
                if (target[0] < 0.1 || target[0] > W - 0.1 || target[1] < 0.1 || target[1] > H - 0.1) return done("err", "unreachable: out of the arena");
                if (!bot.motors) return done("err", "motors off");
                if (bot.goal) answer(bot.goal.name, bot.goal.id, "err", "replaced by another goal");
                bot.goal = { name, id, x: target[0], y: target[1], speed: Math.min(MAX_SPEED, Number(args.speed) || 0.3) };
                calls.set(name + "#" + id, "run");
                if (name == "robot.dock") bot.mode = "dock";
                return answer(name, id, "run");
            }
            return done("err", "unknown action");
        }
        const at = line.indexOf(":"), name = line.substring(0, at), value = unescape(line.substring(at + 1));
        if (name == "robot.speed_limit") bot.speedLimit = Math.max(0, Math.min(MAX_SPEED, Number(value) || 0)); // (its limit: asked more, it keeps 0.6)
        else if (name == "robot.motors") { bot.motors = Number(value) ? 1 : 0; if (!bot.motors && bot.goal) { answer(bot.goal.name, bot.goal.id, "err", "motors off"); bot.goal = null; } }
        else if (name == "robot.mode") {
            if (!["auto", "manual", "idle"].includes(value)) return send(`ACK|robot.mode:err:unknown mode`);
            if (value == "manual" && !bot.motors) { send("ACK|robot.mode:err:motors off"); return publishSettings(); }
            setMode(value);
        }
        else if (name == "robot.cmd_vel") {
            const [x, , yaw] = value.split(":").map(Number);
            // Driven in manual mode only, motors on: anything else cannot be applied and is refused, each time it comes (what the
            // joystick shows while it is held). Zeros, sent when it is released, are always fine.
            const why = !bot.motors ? "motors off" : (bot.mode != "manual" ? "not in manual mode (" + bot.mode + ")" : "");
            if (why && (x || yaw)) { send("ACK|robot.cmd_vel:err:" + why); return; }
            bot.cmd = { x: x || 0, yaw: yaw || 0, at: bot.t };
            send(`robot.cmd_vel:${bot.cmd.x}:0:${bot.cmd.yaw}|xyz`);
            return;
        }
        else if (name == "robot.pose") { const [x, y, a] = value.split(":").map(Number); if ([x, y, a].every(Number.isFinite)) { bot.x = Math.max(0.1, Math.min(W - 0.1, x)); bot.y = Math.max(0.1, Math.min(H - 0.1, y)); bot.a = a; } publishPose(); return; }
        publishSettings();
    }
    const calls = new Map(); // "name#id" -> what was answered (a call sent again is answered again, never run twice)
    function publishPose() { send(`robot.pose:${bot.x.toFixed(3)}:${bot.y.toFixed(3)}:${bot.a.toFixed(3)}|xyz`); }

    // 3D shapes: a shape is a telemetry with a shape attribute, its data are its position, orientation, size, color...
    const POSITION = P.SECTION_TYPE_TELEM_DATA_SHAPE_3D_POSITION, QUATERNION = P.SECTION_TYPE_TELEM_DATA_SHAPE_3D_QUATERNION, SIZE = P.SECTION_TYPE_TELEM_DATA_SHAPE_SIZE;
    // View labels: what makes the robot and what makes its environment. Telemetries of a label are displayed together by default, and the
    // Telemetries panel has a card per label to drag them all at once.
    const ROBOT = "robot", ENVIRONMENT = "environment";
    // In the frame of another telemetry: positions are relative to it, and follow it
    const inFrame = (name, parent, position, quaternion) => {
        if (position) put(name, POSITION, position);
        if (quaternion) put(name, QUATERNION, quaternion);
        TP.datastore.getTelemetry(name).setAttribute(P.TELEM_ATTR_FRAME, { type: P.FRAME_TYPE_POSE, name: parent });
    };
    const BODY = "robot.3d.body", BODY_Z = 0.09;
    function publishBody() { // The only thing that moves the robot: everything it carries is in its frame
        put(BODY, POSITION, [bot.x, bot.y, BODY_Z]);
        put(BODY, QUATERNION, [Math.cos(bot.a / 2), 0, 0, Math.sin(bot.a / 2)]); // (w, x, y, z): the heading is a rotation around z
    }
    const shape = (name, label, type, size, color, opacity = 255) => { // What does not change is sent once
        if (TP.datastore.getTelemetry(name)) return;
        if (size) put(name, SIZE, size);
        put(name, P.SECTION_TYPE_TELEM_DATA_SHAPE_COLOR_STR, [color]);
        if (opacity < 255) put(name, P.SECTION_TYPE_TELEM_DATA_SHAPE_OPACITY, [opacity]);
        TP.datastore.getTelemetry(name).setAttribute(P.TELEM_ATTR_SHAPE, { type, data: "" });
        TP.datastore.getTelemetry(name).setAttribute(P.TELEM_ATTR_VIEW_LABEL, label);
    };
    function publish3D() { // 25 Hz
        const CUBE = P.TELEM_ATTR_SHAPE_TYPE_CUBE, CYLINDER = P.TELEM_ATTR_SHAPE_TYPE_CYLINDER, SPHERE = P.TELEM_ATTR_SHAPE_TYPE_SPHERE;
        if (!TP.datastore.getTelemetry("robot.3d.floor")) {
            shape("robot.3d.floor", ENVIRONMENT, CUBE, [W, H, 0.02], "#7f8c8d", 110);
            put("robot.3d.floor", POSITION, [W / 2, H / 2, -0.01]);
            // Walls: low and a bit transparent, so that the robot stays visible from outside the arena
            const T = WALL_T, TALL = WALL_TALL;
            const walls = [["back", [-T / 2, H / 2], [T, H]], ["front", [W + T / 2, H / 2], [T, H]], ["right", [W / 2, -T / 2], [W, T]], ["left", [W / 2, H + T / 2], [W, T]]];
            walls.forEach(([name, [x, y], [sx, sy]], i) => {
                shape("robot.3d.wall." + name, ENVIRONMENT, CUBE, [sx, sy, TALL], WALL_COLORS[i], 200);
                put("robot.3d.wall." + name, POSITION, [x, y, TALL / 2]);
            });
        }
        shape(BODY, ROBOT, CUBE, [0.3, WHEEL_BASE - 0.06, 0.1], "#2980b9");
        if (!TP.datastore.getTelemetry("robot.3d.screen")) {
            // What the robot carries, once: placed in the frame of its body (wheels are cylinders laid on their side: turned around x)
            const h = Math.SQRT1_2;
            for (const [name, side] of [["robot.3d.wheel.left", 1], ["robot.3d.wheel.right", -1]]) {
                shape(name, ROBOT, CYLINDER, [0.12, 0.12, 0.04], "#2c3e50");
                inFrame(name, BODY, [0, side * WHEEL_BASE / 2, -0.03], [h, h, 0, 0]);
            }
            shape("robot.3d.screen", ROBOT, CUBE, [0.01, 0.24, 0.18], "white");
            inFrame("robot.3d.screen", BODY, [-0.1, 0, 0.15]);
            put("robot.3d.screen", P.SECTION_TYPE_TELEM_DATA_SHAPE_TEXTURE, [P.TEXTURE_TYPE_IMAGE, "robot.camera"]); // Shows the image telemetry
            // Flat shapes, in the frame of the body too: an arrow for where it looks, the circle of how close a wall can get before it turns
            shape("robot.map.heading", ROBOT, P.TELEM_ATTR_SHAPE_TYPE_ARROW, [1, 1, 1], "#f39c12");
            put("robot.map.heading", P.SECTION_TYPE_TELEM_DATA_SHAPE_VECTOR, [0.35, 0, 0]);
            put("robot.map.heading", P.SECTION_TYPE_TELEM_DATA_SHAPE_LINE_WIDTH, [0.025]);
            inFrame("robot.map.heading", BODY, [0, 0, 0.06]);
            shape("robot.map.reach", ROBOT, P.TELEM_ATTR_SHAPE_TYPE_CIRCLE, [1, 1, 1], "#e74c3c", 28);
            inFrame("robot.map.reach", BODY, [0, 0, -BODY_Z + 0.004]);
            // Flat shapes of the arena: a zone (a polygon is the surface inside its points) and its name
            shape("robot.map.dock", ENVIRONMENT, P.TELEM_ATTR_SHAPE_TYPE_POLYGON, [1, 1, 1], "#27ae60", 90);
            put("robot.map.dock", P.SECTION_TYPE_TELEM_DATA_POINT_CLOUD, [Float32Array.from([DOCK[0], DOCK[1], 0.003, DOCK[2], DOCK[1], 0.003, DOCK[2], DOCK[3], 0.003, DOCK[0], DOCK[3], 0.003]), null, null]);
            shape("robot.map.dock.name", ENVIRONMENT, P.TELEM_ATTR_SHAPE_TYPE_TEXT, [0.13, 0.13, 0.13], "#1e8449"); // (its size is its height)
            put("robot.map.dock.name", P.SECTION_TYPE_TELEM_DATA_SHAPE_TEXT, ["Dock"]);
            put("robot.map.dock.name", POSITION, [0.2, 0.82, 0.003]);
            // What the distance sensor hits, and a text that follows it (in its frame)
            shape("robot.3d.obstacle", ENVIRONMENT, SPHERE, [0.1, 0.1, 0.1], "#e74c3c", 170);
            shape("robot.map.obstacle.name", ENVIRONMENT, P.TELEM_ATTR_SHAPE_TYPE_TEXT, null, "#c0392b"); // No size: a steady size on screen
            inFrame("robot.map.obstacle.name", "robot.3d.obstacle", [0.07, 0.07, 0.08]);
        }

        publishBody();
        const d = ray(bot.a).d;
        put("robot.3d.obstacle", POSITION, [bot.x + Math.cos(bot.a) * d, bot.y + Math.sin(bot.a) * d, 0.09]);
        put("robot.map.obstacle.name", P.SECTION_TYPE_TELEM_DATA_SHAPE_TEXT, [d.toFixed(2) + " m"]);
        put("robot.path", P.SECTION_TYPE_TELEM_DATA_NUMBER_3D, [bot.x, bot.y, 0.005], "m");
        TP.datastore.getTelemetry("robot.path").setAttribute(P.TELEM_ATTR_VIEW_LABEL, ROBOT);
    }

    // A 2D lidar on top of the robot: one turn of 240 rays, 10 times per second. A point cloud telemetry: the points are in the frame
    // of the sensor (x forward, y left, z = 0 for a flat scan), each with an intensity (how well its wall reflects, weaker with the
    // distance). The sensor is in the frame of the body (sent once): each scan lands where the robot was when it was taken.
    const LIDAR = { rays: 240, up: 0.16, reflectivity: [0.9, 0.55, 0.75, 0.35] };
    function publishLidar() {
        const positions = new Float32Array(LIDAR.rays * 3), intensities = new Float32Array(LIDAR.rays);
        for (let i = 0; i < LIDAR.rays; i++) {
            const angle = i / LIDAR.rays * 2 * Math.PI;
            const hit = ray(bot.a + angle), d = hit.d + noise(0.01);
            positions[i * 3] = Math.cos(angle) * d;
            positions[i * 3 + 1] = Math.sin(angle) * d;
            intensities[i] = LIDAR.reflectivity[hit.wall] / (1 + 0.15 * d * d) + noise(0.02);
        }
        publishBody(); // Where the robot is now: what the scan is placed with
        put("robot.lidar", P.SECTION_TYPE_TELEM_DATA_POINT_CLOUD, [positions, intensities, null]);
        if (!TP.datastore.getTelemetry("robot.lidar").getAttribute(P.TELEM_ATTR_FRAME)) {
            inFrame("robot.lidar", BODY, [0, 0, LIDAR.up - BODY_Z]);
            TP.datastore.getTelemetry("robot.lidar").setAttribute(P.TELEM_ATTR_VIEW_LABEL, ROBOT);
        }
    }

    function publishFast() { // every step
        put("robot.wheel.left", NUMBER, [bot.vl + noise(0.01)], "m/s");
        put("robot.wheel.right", NUMBER, [bot.vr + noise(0.01)], "m/s");
        put("robot.current.left", NUMBER, [bot.il + noise(0.03)], "A");
        put("robot.current.right", NUMBER, [bot.ir + noise(0.03)], "A");
        put("robot.gyro.z", NUMBER, [bot.w + noise(0.02)], "rad/s");
        put("robot.distance", NUMBER, [ray(bot.a).d + noise(0.01)], "m");
        describe("robot.current.left", null, [["spike", ">", 1.6]]);
        describe("robot.current.right", null, [["spike", ">", 1.6]]);
        describe("robot.distance", [0, 5]);
        // The distance at which the robot turns is a threshold that changes: sent when it does, it holds from then on
        if (bot.reach != bot.reachSent || !TP.datastore.getTelemetry("robot.distance").data[P.SECTION_TYPE_TELEM_DATA_THRESHOLD]) {
            bot.reachSent = bot.reach;
            limit("robot.distance", "wall", "<", bot.reach, "#e74c3c");
            if (TP.datastore.getTelemetry("robot.map.reach")) put("robot.map.reach", SIZE, [bot.reach * 2, bot.reach * 2, 1]); // (the circle around the robot on the map)
        }
    }
    // The structure of its state machine and of its behavior tree (doc/graph.md), said again when it was forgotten (data cleared),
    // and a tick of the tree: what it decides now, each node with its result (a path without result runs)
    const STATES = ["forward#auto", "turning#auto", "going#go to", "waiting#manual", "driven#manual", "idle", "motors off"];
    const TRANSITIONS = ["forward>turning=wall", "turning>forward=clear", "forward>going=go to", "turning>going=go to", "going>forward=arrived", "waiting>driven=joystick", "driven>waiting=released"];
    const TREE = ["root#fallback", "root/hold#sequence", "root/hold/not_auto#condition", "root/hold/wait#action", "root/command#sequence", "root/command/has_goal#condition",
        "root/command/goto#action", "root/wander#fallback", "root/wander/avoid#sequence", "root/wander/avoid/wall_close#condition", "root/wander/avoid/turn#action", "root/wander/forward#action"];
    function publishGraphs() {
        const state = TP.datastore.getTelemetry("robot.state");
        if (!state.data[P.SECTION_TYPE_TELEM_DATA_ENUM]) { put("robot.state", P.SECTION_TYPE_TELEM_DATA_ENUM, [STATES.join("\n")]); put("robot.state", P.SECTION_TYPE_TELEM_DATA_EDGES, [TRANSITIONS.join("\n")]); }
        if (!TP.datastore.getTelemetry("robot.bt") || !TP.datastore.getTelemetry("robot.bt").data[P.SECTION_TYPE_TELEM_DATA_ENUM]) {
            put("robot.bt", P.SECTION_TYPE_TELEM_DATA_ENUM, [TREE.join("\n")]);
            TP.datastore.getTelemetry("robot.bt").setAttribute(P.TELEM_ATTR_STACK, true);
            TP.datastore.getTelemetry("robot.bt").setAttribute(P.TELEM_ATTR_DESC, "What the robot decides, 5 times per second: a behavior tree");
        }
        // The tick: the first branch that does not fail wins (a fallback); a sequence fails at its first failing child
        let tick;
        if (!bot.motors || bot.mode != "auto" && !bot.goal) tick = ["root/hold/not_auto=success", "root/hold/wait"];
        else if (bot.goal) tick = ["root/hold/not_auto=failure", "root/hold=failure", "root/command/has_goal=success", "root/command/goto"];
        else if (bot.state == "turning") tick = ["root/hold/not_auto=failure", "root/hold=failure", "root/command/has_goal=failure", "root/command=failure", "root/wander/avoid/wall_close=success", "root/wander/avoid/turn"];
        else tick = ["root/hold/not_auto=failure", "root/hold=failure", "root/command/has_goal=failure", "root/command=failure", "root/wander/avoid/wall_close=failure", "root/wander/avoid=failure", "root/wander/forward"];
        put("robot.bt", TEXT, [tick.join(",")]);
        sendMission();
    }

    function publishSlow() { // 5 Hz
        put("robot.position", NUMBER_2D, [bot.x, bot.y], "m");
        // Commands: what it applies (the echo of the settings), where it believes it is, the velocity it applies (zero once dropped)
        publishSettings();
        publishPose();
        if (bot.t - bot.cmd.at >= CMD_HOLD && (bot.cmd.x || bot.cmd.yaw)) bot.cmd = { x: 0, yaw: 0, at: bot.cmd.at };
        if (bot.mode == "manual" || bot.t - bot.cmd.at < 1) send(`robot.cmd_vel:${bot.cmd.x}:0:${bot.cmd.yaw}|xyz`);
        put("robot.heading", NUMBER, [(bot.a * 180 / Math.PI % 360 + 360) % 360], "°");
        put("robot.battery", NUMBER, [bot.battery - 0.1 * (bot.il + bot.ir) + noise(0.01)], "V");
        describe("robot.heading", [0, 360]);
        describe("robot.battery", [20, 25.2], [["low", "<", 22], ["empty", "<", 20.5, "#e74c3c"]]);
        put("robot.state", TEXT, [bot.state]);
        publishGraphs();
        // Where it is: the name of the zone, or nothing (an empty text: a hole in the timeline)
        put("robot.zone", TEXT, [bot.x > DOCK[0] && bot.x < DOCK[2] && bot.y > DOCK[1] && bot.y < DOCK[3] ? "dock" : ""]);
        // The camera: its parameters and where it is on the robot (once: it is in the frame of the body, looking along its x), then
        // where the robot is when the picture is taken, and the picture
        const eye = [bot.x + Math.cos(bot.a) * CAMERA.forward, bot.y + Math.sin(bot.a) * CAMERA.forward, CAMERA.up];
        if (!TP.datastore.getTelemetry("robot.camera")) {
            put("robot.camera", P.SECTION_TYPE_TELEM_DATA_CAMERA_INTRINSICS, [CAMERA.width, CAMERA.height, CAMERA.fx, CAMERA.fy, CAMERA.cx, CAMERA.cy]);
            put("robot.camera", P.SECTION_TYPE_TELEM_DATA_CAMERA_DISTORTION, CAMERA.distortion);
            put("robot.camera", SIZE, [0.35, 1, 1]); // how far its pyramid is drawn in 3D views
            inFrame("robot.camera", BODY, [CAMERA.forward, 0, CAMERA.up - BODY_Z]);
        }
        if (!TP.datastore.getTelemetry("robot.depth")) { // The depth camera: the same lens, at the same place
            put("robot.depth", P.SECTION_TYPE_TELEM_DATA_CAMERA_INTRINSICS, [CAMERA.width, CAMERA.height, CAMERA.fx, CAMERA.fy, CAMERA.cx, CAMERA.cy], "m");
            put("robot.depth", P.SECTION_TYPE_TELEM_DATA_CAMERA_DISTORTION, CAMERA.distortion);
            put("robot.depth", SIZE, [0.2, 1, 1]);
            inFrame("robot.depth", BODY, [CAMERA.forward, 0, CAMERA.up - BODY_Z]);
            const telem = TP.datastore.getTelemetry("robot.depth");
            telem.setAttribute(P.TELEM_ATTR_PIXELS, { scale: 0.001, invalid: 0, depth: true }); // Millimetres; 0: nothing measured
            telem.setAttribute(P.TELEM_ATTR_DESC, "Depth camera next to the color camera: millimetres per pixel");
        }
        publishBody();
        // What the robot "detects": a box around the obstacle, drawn in the pixels of the picture (no camera model is needed to show
        // it: only the pixels). Here they are computed with the model of the camera, as a detector would find them in the picture.
        const depth = ray(bot.a).d - CAMERA.forward;
        const pixel = TP.view.ViewImage.projectPoint(CAMERA, [depth, 0, BODY_Z - CAMERA.up]);
        const found = "robot.camera.found", radius = Math.max(3, CAMERA.fx * 0.05 / Math.max(depth, 0.05) * 1.4);
        if (!TP.datastore.getTelemetry(found)) {
            for (const [name, type] of [[found, P.TELEM_ATTR_SHAPE_TYPE_RECT], [found + ".name", P.TELEM_ATTR_SHAPE_TYPE_TEXT]]) {
                put(name, P.SECTION_TYPE_TELEM_DATA_SHAPE_COLOR_STR, ["#f1c40f"]);
                TP.datastore.getTelemetry(name).setAttribute(P.TELEM_ATTR_SHAPE, { type, data: "" });
                TP.datastore.getTelemetry(name).setAttribute(P.TELEM_ATTR_FRAME, { type: P.FRAME_TYPE_PIXELS, name: "robot.camera" });
            }
            put(found, P.SECTION_TYPE_TELEM_DATA_SHAPE_LINE_WIDTH, [1.5]); // (pixels of the picture)
        }
        const seen = pixel !== undefined && pixel[0] > 0 && pixel[0] < CAMERA.width && pixel[1] > 0 && pixel[1] < CAMERA.height;
        put(found, P.SECTION_TYPE_TELEM_DATA_SHAPE_OPACITY, [seen ? 60 : 0]);
        put(found + ".name", P.SECTION_TYPE_TELEM_DATA_SHAPE_OPACITY, [seen ? 255 : 0]);
        if (seen) {
            put(found, POSITION, [pixel[0], pixel[1], 0]);
            put(found, SIZE, [radius * 2, radius * 2, 1]);
            put(found + ".name", POSITION, [Math.max(2, pixel[0] - radius), Math.max(8, pixel[1] - radius - 8), 0]);
            put(found + ".name", P.SECTION_TYPE_TELEM_DATA_SHAPE_TEXT, ["obstacle " + (depth + CAMERA.forward).toFixed(2) + " m"]);
        }
        put("robot.camera", IMAGE, [P.IMAGE_TYPE_PNG, camera(eye)]);
        put("robot.depth", IMAGE, [P.IMAGE_TYPE_RAW, TP.pictures.toBase64(depthBytes)]); // (measured by camera() too)
        publishPipeline(seen);
    }

    // Its legs of patrol as moments (doc/moments.md): one every 8 s, a phase inside it, the result at its end, and one leg in five fails
    let missionTicks = 0, missionText = "";
    function sendMission() {
        const leg = Math.floor(missionTicks / 40) + 1, step = missionTicks % 40;
        missionTicks++;
        const path = "patrol/leg#" + leg;
        const text = step >= 36 ? path + (leg % 5 == 0 ? "=failed" : "=ok") : path + (step < 24 ? "/drive" : "/scan");
        if (text === missionText) return;
        missionText = text;
        const telem = TP.datastore.getTelemetry("robot.mission");
        if (!telem || telem.getAttribute(P.TELEM_ATTR_MOMENT) !== true) {
            put("robot.mission", TEXT, [text]);
            const created = TP.datastore.getTelemetry("robot.mission");
            created.setAttribute(P.TELEM_ATTR_STACK, true);
            created.setAttribute(P.TELEM_ATTR_MOMENT, true);
            created.setAttribute(P.TELEM_ATTR_DESC, "Legs of the patrol: moments to step through, replay and export");
            return;
        }
        put("robot.mission", TEXT, [text]);
    }

    // What the camera does for each picture, as a stack (the path of what is running: a row per level in the timeline), dated like a
    // device that times its own code would: finer than a millisecond. Two of the four steps are really measured here: "read out" is
    // the time it took to compute the picture, "encode" the time to make a PNG of it. The two others are pretended, and move like
    // real ones do: the exposure drifts slowly (auto exposure) and the detection takes longer when there is something to find.
    const timing = { readOut: 0, encode: 0 }; // (milliseconds, measured by camera())
    function publishPipeline(seen) {
        const name = "robot.camera.task";
        const exposure = Math.max(8, 32 + 10 * Math.sin(bot.t / 7) + noise(3));
        const detect = Math.max(6, (seen ? 55 : 30) + noise(9) + (Math.random() < 0.08 ? 25 : 0)); // (now and then a slow one)
        // The picture is out now: its steps ended one after the other just before
        const end = performance.timeOrigin + performance.now();
        const steps = [["frame/expose", exposure], ["frame/read out", timing.readOut], ["frame/encode", timing.encode], ["frame/detect", detect]];
        let start = end - steps.reduce((sum, step) => sum + step[1], 0);
        if (!TP.datastore.getTelemetry(name)) {
            const telem = TP.datastore.getOrCreateTelemetry(name);
            telem.setAttribute(P.TELEM_ATTR_AUTOPLOT, false);
            telem.setAttribute(P.TELEM_ATTR_STACK, true);
        }
        const times = [], texts = [];
        for (const [path, duration] of steps) { times.push(start / 1000); texts.push(path); start += duration; }
        times.push(end / 1000); texts.push(""); // (nothing runs until the next picture)
        TP.datastore.getTelemetry(name).addData(TEXT, times, [texts]);
    }

    // Front camera: each pixel is the color of what its ray hits in the arena (a wall, the floor, or nothing), as a base64 PNG.
    // The ray of a pixel goes through the lens backwards: the distortion is undone to know where the pixel looks (once, it never changes).
    const canvas = document.createElement("canvas");
    canvas.width = CAMERA.width; canvas.height = CAMERA.height;
    const g = canvas.getContext("2d");
    const frame = g.createImageData(CAMERA.width, CAMERA.height);
    const rays = new Float32Array(CAMERA.width * CAMERA.height * 2); // per pixel: how much the ray goes left and up for 1 forward
    for (let v = 0, i = 0; v < CAMERA.height; v++) for (let u = 0; u < CAMERA.width; u++) {
        const [x, y] = TP.view.ViewImage.undistortPoint((u - CAMERA.cx) / CAMERA.fx, (v - CAMERA.cy) / CAMERA.fy, CAMERA.distortion);
        rays[i++] = -x; rays[i++] = -y; // image x goes right and y down
    }
    // Like a real camera, the picture is not perfect: washed out colors, darker corners, and noise that changes on every picture
    const rgb = (hex) => { const c = [1, 3, 5].map((at) => parseInt(hex.substr(at, 2), 16)), gray = (c[0] + c[1] + c[2]) / 3; return c.map((v) => v + (gray - v) * 0.45); };
    const vignette = new Float32Array(CAMERA.width * CAMERA.height);
    for (let v = 0, i = 0; v < CAMERA.height; v++) for (let u = 0; u < CAMERA.width; u++) vignette[i++] = 1 - 0.45 * (((u - CAMERA.cx) / CAMERA.cx) ** 2 + ((v - CAMERA.cy) / CAMERA.cx) ** 2);
    const COLORS = { walls: WALL_COLORS.map(rgb), floor: rgb("#8a8f98"), sky: rgb("#cfe8ff"), outside: rgb("#b9bec5") };
    // The depth map: width, height, format (gray16), 3 reserved bytes, then a distance per pixel in millimetres, along the axis of the camera
    const depthBytes = new Uint8Array(8 + CAMERA.width * CAMERA.height * 2);
    depthBytes.set([CAMERA.width & 255, CAMERA.width >> 8, CAMERA.height & 255, CAMERA.height >> 8, P.RAW_FORMAT_GRAY16]);
    const depthMap = new Uint16Array(depthBytes.buffer, 8); // (little-endian, as the protocol wants: every browser is)
    function camera(eye) {
        const began = performance.now();
        const cos = Math.cos(bot.a), sin = Math.sin(bot.a), pixels = frame.data;
        for (let i = 0, n = CAMERA.width * CAMERA.height; i < n; i++) {
            const left = rays[i * 2], up = rays[i * 2 + 1];
            const dx = cos - sin * left, dy = sin + cos * left; // direction of the ray in the arena (dz = up)
            // First wall on the way: x = 0 or W, y = 0 or H
            const tx = dx > 0 ? (W - eye[0]) / dx : (dx < 0 ? -eye[0] / dx : Infinity), ty = dy > 0 ? (H - eye[1]) / dy : (dy < 0 ? -eye[1] / dy : Infinity);
            const t = Math.min(tx, ty), z = eye[2] + t * up;
            let color = COLORS.sky, far = 0; // (far: how far ahead it hits, along the axis of the camera: the ray goes 1 forward per 1 of t)
            if (z < 0) { color = COLORS.floor; far = eye[2] / -up; } // reaches the floor before the wall
            else if (z <= WALL_TALL) { color = COLORS.walls[tx < ty ? (dx > 0 ? 1 : 0) : (dy > 0 ? 3 : 2)]; far = t; }
            else if (up < 0) color = COLORS.outside;          // passes over the wall and comes down behind it: too far to measure
            depthMap[i] = far > 0 ? Math.max(1, Math.round((far + noise(0.004 * far)) * 1000)) : 0;
            const light = vignette[i], grain = (Math.random() - 0.5) * 14; // (values out of range are clamped by the image)
            pixels[i * 4] = color[0] * light + grain; pixels[i * 4 + 1] = color[1] * light + grain; pixels[i * 4 + 2] = color[2] * light + grain; pixels[i * 4 + 3] = 255;
        }
        const computed = performance.now();
        g.putImageData(frame, 0, 0);
        const png = canvas.toDataURL("image/png").split(",")[1];
        timing.readOut = computed - began;          // (what the camera pipeline reports: see publishPipeline)
        timing.encode = performance.now() - computed;
        return png;
    }

    // --- Dashboard (built once) ---
    function createDashboard() {
        const dashboard = TP.dashboards.getOrCreateDashboard("Robot sample");
        const group = dashboard.getGroupName();
        const chart = (names, w, h) => { const v = new TP.view.ViewChart("", names, group); v.setSize(w, h); return v; };
        const values = (names, w, h) => { const v = new TP.view.ViewCurrentValue("", names, group); v.setSize(w, h); return v; };
        const layout = (type, w, h) => { const l = new TP.view.ViewLayout("", group); l.layout.type = type; l.layout.align = "stretch"; l.setSize(w, h); return l; }; // stretch: views of a row share its height

        const stack = (w, h) => { const s = new TP.view.ViewStack("", group); s.setSize(w, h); return s; };
        const timeGroup = (view, name) => { view.setOption("timeGroup", "custom"); view.setOption("timeGroupName", name); return view; };

        // On top, where the robot is: the 3D scene over what its camera and its depth camera see (one image view, both pictures side by
        // side, a filmstrip to choose); the same telemetries on a map (a 2D view) over the speeds of its wheels; the camera with the 3D
        // drawn over it, over the commands and the joystick; its state (with the depth map as one of its lines) over the merged logs of
        // all subsystems. The plain pictures are in a time group of their own ("Live"): nothing moves its cursor, so they keep showing
        // the latest pictures while the rest of the dashboard is zoomed or follows the pointer.
        // Then the timeline: the states of the robot as bands (where it is leaves holes: it is in no zone most of the time) and two of its
        // logs as ticks, next to its graphs (what it decides, its state machine). At the bottom the currents, and the distance and the
        // gyro in tabs. On the charts, the state and the motor log are marks, and the thresholds are dashed lines.
        // (In a row the widths of the views share out its width, in a column they share out its height.)
        const main = layout("column"), top = layout("row"), middle = layout("row"), bottom = layout("row");
        const sight = layout("column", 8, 7), places = layout("column", 8, 7), cameras = layout("column", 4, 7), state = layout("column", 6, 7), tabs = stack(8, 5);
        dashboard.setView(main);
        main.addView(top);
        // (numbers can have a lane too: the distance has a threshold, it is a band while a wall is too close; the gyro is a plain line)
        const timeline = new TP.view.ViewTimeline("", ["robot.mission", "robot.state", "robot.mode", "robot.goto", "robot.camera.task", "robot.zone", "robot.distance", "robot.gyro.z", "robot.nav.log", "robot.motor.log"], group);
        timeline.setSize(18, 5);
        main.addView(middle);
        middle.addView(timeline);
        main.addView(bottom);

        const scene = new TP.view.ViewScene3D("", ["robot.3d.floor", "robot.3d.wall.back", "robot.3d.wall.front", "robot.3d.wall.right", "robot.3d.wall.left", "robot.3d.body", "robot.3d.wheel.left", "robot.3d.wheel.right", "robot.3d.screen", "robot.3d.obstacle", "robot.camera", "robot.depth", "robot.path", "robot.lidar", "robot.map.dock", "robot.map.dock.name", "robot.map.heading", "robot.map.reach", "robot.map.obstacle.name"], group);
        scene.setSize(6, 7);
        scene.setOption("trailLength", 500);
        top.addView(sight);
        sight.addView(scene);
        // What its two cameras see, as they see it: the picture and the depth map side by side (Shift+click in the filmstrip), nothing
        // drawn over them (the other camera view takes what is drawn in the pixels of the picture). Point at the depth map: the distance.
        const pictures = timeGroup(new TP.view.ViewImage("", ["robot.camera", "robot.depth"], group), "Live");
        pictures.setSize(4, 2);
        pictures.setOption("pixelDrawings", false);
        pictures.setOption("show", ["robot.camera", "robot.depth"]);
        pictures.setOption("title", "Cameras");
        sight.addView(pictures); // (3 against 2: the scene takes most of the height)
        // The map: the same telemetries seen from above (solids are drawn as what they cover on the ground). Nothing is sent twice.
        const map = new TP.view.ViewScene2D("", ["robot.3d.floor", "robot.map.dock", "robot.map.dock.name", "robot.3d.wall.back", "robot.3d.wall.front", "robot.3d.wall.right", "robot.3d.wall.left", "robot.map.reach", "robot.path", "robot.lidar", "robot.3d.body", "robot.3d.wheel.left", "robot.3d.wheel.right", "robot.camera", "robot.map.heading", "robot.3d.obstacle", "robot.map.obstacle.name", "robot.pose"], group);
        map.setSize(2, 5);
        map.setOption("trailLength", 500);
        map.setOption("displayLegend", false);
        map.setOption("title", "Map"); // (seen from above: x to the right, y up. axisRight / axisUp choose another way to look at it)
        top.addView(places);
        places.addView(map);
        places.addView(chart(["robot.wheel.left", "robot.wheel.right", "robot.state"], 2, 5)); // (as tall as the map)
        top.addView(cameras);
        top.addView(state);

        // The same pictures with what the 3D telemetries say drawn over them: the walls must fall on the walls of the picture
        const cameraView = new TP.view.ViewImage("", ["robot.camera", "robot.3d.wall.back", "robot.3d.wall.front", "robot.3d.wall.right", "robot.3d.wall.left", "robot.3d.obstacle", "robot.lidar"], group);
        cameraView.setSize(4, 2);
        cameraView.setOption("outline", true); // Outlines only: the picture stays visible inside the walls
        cameraView.setOption("overlayOpacity", 100);
        cameraView.setOption("title", "Camera + 3D");
        cameras.addView(cameraView);

        state.addView(values(["robot.state", "robot.position", "robot.heading", "robot.battery", "robot.distance", "robot.depth"], 6, 4)); // (a picture is one more line: the depth map as the image views draw it)
        const logView = new TP.view.ViewLog("", ["robot.nav.log", "robot.motor.log", "robot.power.log", "robot.camera.log", "commands.sent", "robot.goto", "robot.dock", "robot.stop", "robot.odometry.reset"], group);
        logView.setSize(6, 4);
        state.addView(logView);

        bottom.addView(chart(["robot.current.left", "robot.current.right", "robot.motor.log"], 12, 5));
        bottom.addView(tabs);
        // Its graphs: what it decides (a behavior tree) and its state machine, in tabs
        const graphs = stack(6, 5), tree = new TP.view.ViewGraph("", ["robot.bt"], group), machine = new TP.view.ViewGraph("", ["robot.state"], group);
        tree.setOption("title", "Behavior");
        machine.setOption("title", "States");
        graphs.addView(tree);
        graphs.addView(machine);
        middle.addView(graphs);
        // Commands (switch CMD on), under the camera: its settings and actions, edited and called in place, and a joystick for the manual mode
        const settings = values(["robot.speed_limit", "robot.motors", "robot.mode", "robot.odometry.reset", "robot.goto", "robot.stop", "robot.dock"], 4, 2);
        settings.setOption("title", "Commands");
        cameras.addView(settings);
        const joystick = new TP.view.ViewJoystick("", ["robot.cmd_vel"], group);
        joystick.setSize(4, 3);
        cameras.addView(joystick);
        const distance = chart(["robot.distance"], 4, 5), gyro = chart(["robot.gyro.z"], 4, 5);
        distance.setOption("title", "Distance"); // (the title of a view is the name of its tab)
        gyro.setOption("title", "Gyro");
        tabs.addView(distance);
        tabs.addView(gyro);
        return dashboard;
    }

    // --- Public API ---
    let timer = null, lastSlow = 0, last3D = 0, lastLidar = 0;
    return {
        get running() { return timer !== null; },
        get dashboard() { return TP.dashboards.getDashboard("Robot sample"); },
        start() {
            if (timer !== null) return;
            if (!this.dashboard) createDashboard();
            // A source of the page: what the robot publishes is attributed to it, and what the page writes comes back to it
            if (!device || !TP.connection.connections.some((c) => c.id === device.id)) {
                device = TP.connection.addConnectionLocal("Robot sample", (message) => { if (message.text) for (const line of message.text.split("\n")) handleCommand(line); });
                device.isSample = true; // (the Sources panel has its own card for it)
            }
            device.connected = true;
            TP.datastore.withSource(device.id, declareCommands);
            let last = Date.now();
            timer = setInterval(() => TP.datastore.withSource(device.id, () => { // Catch up if the page was throttled, so that simulated time follows real time
                const now = Date.now();
                for (let n = Math.min(50, Math.floor((now - last) / (STEP * 1000))); n > 0; n--) { step(); publishFast(); last += STEP * 1000; }
                if (bot.t - last3D >= 0.039) { last3D = bot.t; publish3D(); }
                if (bot.t - lastLidar >= 0.099) { lastLidar = bot.t; publishLidar(); }
                if (bot.t - lastSlow >= 0.2) { lastSlow = bot.t; publishSlow(); }
            }), 20);
        },
        stop() { clearInterval(timer); timer = null; if (device) device.connected = false; },
    };
}
