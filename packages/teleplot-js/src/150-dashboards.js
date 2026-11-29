TELEPLOT.dashboards = {
    dashboards: {}
}

class Dashboard {
    static constructedCount = 0;

    constructor(name="") {
        if (name=="") name = "Dashboard " + Dashboard.constructedCount++;
        this.name = name;
        this.id = "dashboard-layout-"+TELEPLOT.uid();
        this.view = undefined;
        this.isAuto = false; // true for the dashboard filled automatically (enableAutoDashboard)
    }

    getGroupName() { return this.name; }

    setView(view) {     
        TELEPLOT.view.addView(view);
        this.view = view;
    }
    getView() { return this.view; }

    // Content summary, to list dashboards: number of displayed views (layouts excluded) and of distinct telemetries they show
    getStats() {
        let viewCount = 0;
        let telemetries = new Set();
        let visit = (view) => {
            if (!view) return;
            if (Array.isArray(view.views)) { view.views.forEach(visit); return; }
            viewCount++;
            for (let idOrName of (view.telemetryIdOrNameList || [])) {
                let telem = TELEPLOT.datastore.getTelemetry(idOrName);
                telemetries.add(telem ? telem.id : idOrName);
            }
        };
        visit(this.view);
        return { viewCount: viewCount, telemetryCount: telemetries.size };
    }
}

TELEPLOT.dashboards.getDashboard = function(name) {
    return TELEPLOT.dashboards.dashboards[name];
}

TELEPLOT.dashboards.hasDashboard = function(name) {
    return TELEPLOT.dashboards.getDashboard(name) !== undefined;
}

TELEPLOT.dashboards.addDashboard = function(name) {
    // Names are unique: "name 2", "name 3"... if already taken
    let baseName = name;
    for (let n = 2; TELEPLOT.dashboards.hasDashboard(name); n++) name = baseName + " " + n;
    let dashboard = new Dashboard(name);
    TELEPLOT.dashboards.dashboards[name] = dashboard;
    return dashboard;
}

// Renames a dashboard (the name stays unique: "name 2" if taken). The auto dashboard keeps its name, it is looked up by it. Returns the final name.
TELEPLOT.dashboards.renameDashboard = function(oldName, newName) {
    let dashboard = TELEPLOT.dashboards.getDashboard(oldName);
    newName = String(newName).trim();
    if (dashboard === undefined || dashboard.isAuto || newName == "" || newName == oldName) return oldName;
    let baseName = newName;
    for (let n = 2; TELEPLOT.dashboards.hasDashboard(newName); n++) newName = baseName + " " + n;
    delete TELEPLOT.dashboards.dashboards[oldName];
    dashboard.name = newName;
    TELEPLOT.dashboards.dashboards[newName] = dashboard;
    return newName;
}

// Deletes a dashboard and forgets its views (they stop being updated and are unmounted). The auto dashboard stays: new telemetries keep going to it.
// Returns true when a dashboard was deleted. Displaying another dashboard instead is up to the caller.
TELEPLOT.dashboards.removeDashboard = function(name) {
    let dashboard = TELEPLOT.dashboards.getDashboard(name);
    if (dashboard === undefined || dashboard.isAuto) return false;
    if (dashboard.view) TELEPLOT.view.removeView(dashboard.view);
    dashboard.view = undefined;
    delete TELEPLOT.dashboards.dashboards[name];
    return true;
}

// Empties a dashboard: its views are forgotten, its (empty) layout and its name stay. Works on the auto dashboard too, which keeps
// displaying the telemetries that show up afterwards. Data is not concerned. Returns the number of views (or layouts) removed from its top.
TELEPLOT.dashboards.clearDashboard = function(name) {
    let dashboard = TELEPLOT.dashboards.getDashboard(name);
    if (dashboard === undefined || !dashboard.view || !Array.isArray(dashboard.view.views)) return 0;
    let children = Array.from(dashboard.view.views);
    for (let child of children) {
        dashboard.view.removeView(child.id);
        TELEPLOT.view.removeView(child);
    }
    return children.length;
}

TELEPLOT.dashboards.getOrCreateDashboard = function(name) {
    let dashboard = TELEPLOT.dashboards.getDashboard(name);
    if(dashboard === undefined) {
        dashboard = TELEPLOT.dashboards.addDashboard(name);
    }
    return dashboard;
}

/*
 * Time groups of a dashboard (see TELEPLOT.view.resolveTimeGroups): its views share one zoom and one cursor, unless a view or a
 * layout says otherwise with its "timeGroup" option.
 */

// Gives every view of every dashboard its group (update loop). Cheap: a walk through the views.
TELEPLOT.dashboards.resolveTimeGroups = function() {
    for (let name in TELEPLOT.dashboards.dashboards) {
        let dashboard = TELEPLOT.dashboards.dashboards[name];
        if (dashboard.view) TELEPLOT.view.resolveTimeGroups(dashboard.view, dashboard.getGroupName());
    }
    TELEPLOT.view.pruneTimeGroups();
}

// Custom time groups of a dashboard: [{name, key, color, views}]
TELEPLOT.dashboards.getTimeGroups = function(dashboardName) {
    let dashboard = TELEPLOT.dashboards.getDashboard(dashboardName);
    if (dashboard === undefined || !dashboard.view) return [];
    return TELEPLOT.view.resolveTimeGroups(dashboard.view, dashboard.getGroupName());
}

// Sets the time group of a view or a layout of a dashboard: "inherit", "dashboard", or "custom" with the name of the group to join.
// "custom" without a name creates a group, named "Time 2", "Time 3"... Returns the name of the custom group ("" otherwise).
TELEPLOT.dashboards.setTimeGroup = function(dashboardName, view, mode, name = "") {
    name = String(name).trim();
    if (mode !== "custom") name = "";
    else if (name === "") {
        let taken = TELEPLOT.dashboards.getTimeGroups(dashboardName).map((group) => group.name);
        for (let n = 2; ; n++) { name = "Time " + n; if (!taken.includes(name)) break; }
    }
    view.options.timeGroup = (mode === "custom" || mode === "dashboard") ? mode : "inherit";
    view.options.timeGroupName = name;
    TELEPLOT.dashboards.resolveTimeGroups();
    return name;
}

// Renames a custom time group of a dashboard (every view and layout that uses it follows; its zoom is kept). A name already used
// merges the two groups. Returns the final name.
TELEPLOT.dashboards.renameTimeGroup = function(dashboardName, oldName, newName) {
    let dashboard = TELEPLOT.dashboards.getDashboard(dashboardName);
    newName = String(newName).trim();
    if (dashboard === undefined || !dashboard.view || newName === "" || newName === oldName) return oldName;
    let prefix = dashboard.getGroupName() + TELEPLOT.view.TIME_GROUP_SEPARATOR;
    if (TELEPLOT.view.groups[prefix + newName] === undefined && TELEPLOT.view.groups[prefix + oldName] !== undefined) {
        TELEPLOT.view.groups[prefix + newName] = TELEPLOT.view.groups[prefix + oldName];
    }
    let visit = (view) => {
        if (view.options.timeGroup === "custom" && view.options.timeGroupName === oldName) view.options.timeGroupName = newName;
        if (Array.isArray(view.views)) view.views.forEach(visit);
    };
    visit(dashboard.view);
    TELEPLOT.dashboards.resolveTimeGroups();
    return newName;
}

// Creates an empty dashboard (a "grid" layout: views spread over the page, line after line) ready to receive views. An empty name gives "Dashboard 1", "Dashboard 2"...
TELEPLOT.dashboards.createDashboard = function(name = "") {
    if (name == "") {
        for (let n = 1; ; n++) {
            name = "Dashboard " + n;
            if (!TELEPLOT.dashboards.hasDashboard(name)) break;
        }
    }
    let dashboard = TELEPLOT.dashboards.addDashboard(name);
    let layout = new TELEPLOT.view.ViewLayout("", dashboard.getGroupName());
    layout.layout.type = "grid";
    layout.layout.align = "stretch"; // Views of a line share its height
    dashboard.setView(layout);
    return dashboard;
}

/*
 * Which view displays a telemetry best, and creating that view. Used by the auto dashboard and by applications that let users
 * add views (drop a telemetry on a dashboard...).
 * View types: "chart", "values", "log", "timeline", "graph", "2d", "3d", "image", "joystick".
 */
TELEPLOT.view.VIEW_TYPES = ["chart", "values", "log", "timeline", "graph", "2d", "3d", "image", "joystick"];

// Numbers are plotted, shapes, 3D numbers and point clouds go to a 3D scene, images to an image view, text emitted as a log
// (TELEM_ATTR_LOG) to a log view, anything else (text emitted as a state, 2D...) is shown as values.
// A telemetry without data yet defaults to a chart. It is only a default: values and log views both display any text telemetry.
TELEPLOT.view.suggestViewType = function(telemIdOrName) {
    let telem = TELEPLOT.datastore.getTelemetry(telemIdOrName);
    if(telem === undefined) return "chart";
    // Commands (doc/telecmd.md): settings and actions are changed and called from a values view, a pose or a point on a map, what is
    // driven continuously from a joystick
    let declaration = TELEPLOT.commands.declaration(telem);
    if(declaration !== undefined) {
        if(declaration.kind === "setting" && TELEPLOT.commands.isContinuous(telem)) return "joystick";
        if(declaration.kind === "setting" && (declaration.type === "pose2d" || declaration.type === "xy")) return "2d";
        return "values";
    }
    // An image telemetry given a place of its own (a 2D| or 3D| line on its name, no camera) shows its pictures there: in a scene
    if(telem.data[TELEPLOT.protocol.SECTION_TYPE_TELEM_DATA_IMAGE] !== undefined && TELEPLOT.view.ViewScene3D.kindOf(telem) === "shape") return TELEPLOT.view.ViewScene3D.isFlat(telem) ? "2d" : "3d";
    if(telem.data[TELEPLOT.protocol.SECTION_TYPE_TELEM_DATA_IMAGE] !== undefined) return "image";
    if(TELEPLOT.view.ViewScene3D.pixelFrame(telem) !== undefined) return "image"; // Drawn in the pixels of a picture: with that picture
    if(TELEPLOT.view.ViewScene3D.kindOf(telem) !== undefined) return TELEPLOT.view.ViewScene3D.isFlat(telem) ? "2d" : "3d"; // (both views show both: this is only the default)
    // A state or a stack with a structure (doc/graph.md): a graph, what runs in it
    if(telem.hasStructure() && telem.data[TELEPLOT.protocol.SECTION_TYPE_TELEM_DATA_TEXT] !== undefined && telem.getAttribute(TELEPLOT.protocol.TELEM_ATTR_LOG) !== true) return "graph";
    let dataType = Object.keys(telem.data).find((type) => !TELEPLOT.protocol.isMetaDataType(type)); // (thresholds are limits of its numbers, a structure describes its texts)
    if(dataType == TELEPLOT.protocol.SECTION_TYPE_TELEM_DATA_NUMBER) { // A number expected between two values is a gauge: its value with a bar (the range given before its first value decides)
        let range = telem.getRange();
        return range && range.min !== undefined && range.max !== undefined ? "values" : "chart";
    }
    if(dataType === undefined) return "chart";
    if(dataType == TELEPLOT.protocol.SECTION_TYPE_TELEM_DATA_TEXT && telem.getAttribute(TELEPLOT.protocol.TELEM_ATTR_LOG) === true) return "log";
    if(dataType == TELEPLOT.protocol.SECTION_TYPE_TELEM_DATA_TEXT && telem.getAttribute(TELEPLOT.protocol.TELEM_ATTR_STACK) === true) return "timeline"; // A stack is read along the time: a row per level
    return "values";
}

// New view of a type (one of VIEW_TYPES), showing the telemetries (ids or names), with a size that suits it. Undefined for an unknown type.
TELEPLOT.view.createView = function(type, telemetries = [], group = "default") {
    let view;
    if(type == "chart") { view = new TELEPLOT.view.ViewChart("", telemetries, group); view.setSize(4, 4); }
    else if(type == "values") view = new TELEPLOT.view.ViewCurrentValue("", telemetries, group);
    else if(type == "log") { view = new TELEPLOT.view.ViewLog("", telemetries, group); view.setSize(4, 4); }
    else if(type == "timeline") view = new TELEPLOT.view.ViewTimeline("", telemetries, group);
    else if(type == "graph") { view = new TELEPLOT.view.ViewGraph("", telemetries, group); view.setSize(4, 3); }
    else if(type == "3d") view = new TELEPLOT.view.ViewScene3D("", telemetries, group);
    else if(type == "2d") view = new TELEPLOT.view.ViewScene2D("", telemetries, group);
    else if(type == "image") view = new TELEPLOT.view.ViewImage("", telemetries, group);
    else if(type == "joystick") view = new TELEPLOT.view.ViewJoystick("", telemetries, group);
    return view;
}

/*
 * Auto dashboard: new telemetries are displayed without any setup (like Teleplot V1: send data, see it).
 * Telemetries that have the same view label (TELEM_ATTR_VIEW_LABEL, "name,label" in the text protocol) and are displayed the same way share
 * one view, titled with the label. The label only decides where a telemetry first goes: one that is already displayed is not moved.
 * A label also ties a camera to its scene: the 3D view of a label shows the image telemetries of that label as cameras, and the image view
 * of a labelled image telemetry gets the shapes, points and clouds of the label drawn over its pictures.
 * Number telemetries get a chart, shapes and 3D numbers share one 3D scene, texts emitted as logs share one log view (their lines are
 * merged by time), stacks share one timeline (a lane each; a stack with a structure gets a graph view too), states with a structure
 * a graph view, other types a current value view, telemetries with the autoplot
 * attribute set to false (text protocol flag "np") are left alone. Views are added to a "grid" layout (charts four columns wide, values two).
 * The dashboard is created when the first telemetry shows up; onCreated(dashboard) lets the caller
 * display it (the library doesn't decide where a dashboard goes on the page).
 */
TELEPLOT.dashboards.enableAutoDashboard = function(name = "Live", onCreated = () => {}) {
    let layout = undefined;
    let scene = undefined; // The 3D view every shape without label goes to: things that live in the same space are seen together
    let map = undefined;   // The 2D view everything flat without label goes to, for the same reason
    let logs = undefined;  // The log view every log without label goes to: one place to read what happened, in order
    let stacks = undefined; // The timeline every stack without label goes to: what runs at the same time is seen side by side
    let commands = undefined; // The values view every setting and action without label goes to: what can be changed, in one place
    let labelled = {};     // "label|view type" -> the view of the telemetries of that label
    TELEPLOT.datastore.onNewTelemetryHooks.push((telem) => {
        if (telem.getAttribute(TELEPLOT.protocol.TELEM_ATTR_AUTOPLOT) === false) return;
        if (!telem.hasContent()) return; // No data (yet): nothing to display
        // A telemetry that was forgotten and comes back (forgetTelemetries) is already displayed. (By a view of its kind: the camera of a
        // scene is in the 3D view of its label, and still gets its image view.)
        if (TELEPLOT.view.ViewScene3D.pixelFrame(telem) !== undefined && telem.data[TELEPLOT.protocol.SECTION_TYPE_TELEM_DATA_IMAGE] === undefined) return; // Drawn in the pixels of a picture: the image views of that picture take it
        let ownViewType = { chart: "teleplot-chart", values: "teleplot-current-value", log: "teleplot-log", timeline: "teleplot-timeline", graph: "teleplot-graph", "2d": "teleplot-2d", "3d": "teleplot-3d", image: "teleplot-image", joystick: "teleplot-joystick" }[TELEPLOT.view.suggestViewType(telem.id)];
        // (by id, or by its name: a dashboard received or opened from a file lists its telemetries by name)
        let shows = (list) => list.views.some((v) => Array.isArray(v.views) ? shows(v) : v.type === ownViewType && Array.isArray(v.telemetryIdOrNameList)
            && v.telemetryIdOrNameList.some((entry) => entry === telem.id || (TELEPLOT.datastore.getTelemetry(entry) || {}).id === telem.id)); // (ids: in a page the library may be behind proxies)
        if (layout !== undefined && shows(layout)) return;

        let isNew = layout === undefined;
        let dashboard = TELEPLOT.dashboards.getOrCreateDashboard(name);
        if (isNew) {
            dashboard.isAuto = true;
            if (dashboard.view && Array.isArray(dashboard.view.views)) { // (a dashboard of that name was received first, or opened from a file)
                layout = dashboard.view;
                if (shows(layout)) return; // It shows this telemetry already: not twice
            }
            else {
                layout = new TELEPLOT.view.ViewLayout("", dashboard.getGroupName());
                layout.layout.type = "grid";
                layout.layout.align = "stretch";
                dashboard.setView(layout);
            }
        }

        let type = TELEPLOT.view.suggestViewType(telem.id);
        let label = telem.getAttribute(TELEPLOT.protocol.TELEM_ATTR_VIEW_LABEL); // (the pictures of a label share an image view: its filmstrip shows them all)
        let isCommand = type == "values" && TELEPLOT.commands.declaration(telem) !== undefined;
        let shared = label ? labelled[label + "|" + type] : (type == "3d" ? scene : (type == "2d" ? map : (type == "log" ? logs : (type == "timeline" ? stacks : (isCommand ? commands : undefined)))));
        if (shared !== undefined && layout.getViewFromId(shared.id) !== undefined) shared.addTelemetry(telem.id); // (a view the user removed is not used anymore)
        else {
            let view = TELEPLOT.view.createView(type, [telem.id], dashboard.getGroupName());
            if (label) {
                labelled[label + "|" + type] = view;
                view.setOption("title", label);
                view.followOwnKinds = true; // (one view per kind of a label: each takes what it is the default display of, nothing twice)
                view.followLabel(label);
                // What already has this label and belongs in this view too (the camera of a scene, the shapes to draw over a picture)
                for (let id in TELEPLOT.datastore.telemetries) {
                    let other = TELEPLOT.datastore.telemetries[id];
                    if (other.id === telem.id || other.getAttribute(TELEPLOT.protocol.TELEM_ATTR_VIEW_LABEL) !== label) continue;
                    if (TELEPLOT.view.suggestViewType(other.id) !== type && view.suitsTelemetry(other) && !view.telemetryIdOrNameList.includes(other.id)) view.addTelemetry(other.id);
                }
            }
            else if (type == "3d") scene = view;
            else if (type == "2d") map = view;
            else if (type == "log") logs = view;
            else if (type == "timeline") stacks = view;
            else if (isCommand) { commands = view; view.setOption("title", "Commands"); }
            layout.addView(view);
        }
        // A stack drawn as a graph keeps its lane in the timeline of the stacks: the graph tells where it is, the lane when it was there
        if (type == "graph" && !label && telem.getAttribute(TELEPLOT.protocol.TELEM_ATTR_STACK) === true) {
            if (stacks !== undefined && layout.getViewFromId(stacks.id) !== undefined) stacks.addTelemetry(telem.id);
            else { stacks = TELEPLOT.view.createView("timeline", [telem.id], dashboard.getGroupName()); layout.addView(stacks); }
        }
        if (isNew) onCreated(dashboard);
    });
}
