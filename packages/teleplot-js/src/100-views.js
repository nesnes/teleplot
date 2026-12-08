class Views{
    constructor(divId="", group="default"){
        if (this.constructor === Views)
        {
            throw new Error("Views is an abstract class, it should only be inherited but never instanciated !");
        }
        this.name = "view";
        this.id = "view-"+TELEPLOT.uid();
        this.divId = divId.length ? divId : this.id;
        this.group = group;
        this.type = "";
        TELEPLOT.view.ensureGroup(this.group);

        this.layout = TELEPLOT.Vue.reactive({
            width: 8,
            height: 4
        });

        // View options
        this.options = TELEPLOT.Vue.reactive({
            _telemetry:{},                  // Telemetry-specific options
            displayNumberDecimals: 3,       // Number of decimal for values when displayed
            // Time group: the views of a group share their zoom and their cursor. "inherit" (the group of the layout the view is in),
            // "dashboard" (the main group, whatever the layouts say) or "custom" (the group named timeGroupName). Applied to a tree of
            // views by TELEPLOT.view.resolveTimeGroups (dashboards do it by themselves), which sets "group".
            timeGroup: "inherit",
            timeGroupName: "",
        });
        this.timeGroupMark = TELEPLOT.Vue.markRaw({ label: "", color: "", parent: "" }); // Where a time group starts: what to show (set by resolveTimeGroups)
    }
    
    init(){
        let element = document.getElementById(this.divId);
        if (element == null)
        {
            throw new Error(`Element with id '${this.divId}' not found`);
            return;
        }
        element.setAttribute("v-pre", ""); // Prevent an eventual higher-level Vue-js from parsing this element
                                           // Also used for initialization check
        element.classList.add("teleplot-js-style");
        element.classList.add("teleplot-js-view");
        
        this.vue = TELEPLOT.Vue.createApp({
            data() {
                return {}
            }
        });
    }

    __before_update(){
        // Check init
        let element = document.getElementById(this.divId);
        let isInitialized = () => {return element && element.hasAttribute("v-pre")};
        
        if(element && !isInitialized()) {
            this.dispose(); // The view moved to a new element (parent changed, stack tab switched): drop what was mounted on the old one
            this.init();
            return isInitialized();
        }
        if(element) this.__sync(element);
        
        return true;
    }

    // Unmounts the view from the page. It mounts again by itself (next update) when an element with its divId shows up.
    dispose() {
        if(this.vue) {
            try { this.vue.unmount(); } catch(e) { console.error("Teleplot view unmount failed:", this.id, e); }
            this.vue = undefined;
        }
    }

    // Brings what the view shows on its element up to date (called by every update): the "title" option, and for views that show telemetries
    // their top color and empty state. The elements are added next to what the view's own Vue app renders.
    __sync(element) {
        let title = (!Array.isArray(this.views) && this.options.title) ? String(this.options.title) : "";
        let label = Array.from(element.children).find((c) => c.classList.contains("teleplot-js-view-title"));
        if(!title) { if(label) label.remove(); }
        else {
            if(!label) {
                label = document.createElement("div");
                label.className = "teleplot-js-view-title";
                element.appendChild(label);
            }
            if(label.textContent !== title) label.textContent = title;
        }
        element.classList.toggle("teleplot-js-has-title", title !== "");
        this.__syncTimeGroup(element);
        this.__syncMomentTag(element);
    }

    // A view of an instant that is not on the moment the menu names (another time group, not live) says which moment it is on
    // (doc/moments.md "Tag"). Views with a time axis show their moments otherwise (showsPeriod).
    __syncMomentTag(element) {
        let text = "", path = "", group = TELEPLOT.view.groups[this.group], chosen = TELEPLOT.view.chosenGroup;
        if(Array.isArray(this.telemetryIdOrNameList) && !this.showsPeriod && chosen !== undefined && this.group !== chosen && !TELEPLOT.view.isLive(this.group)) {
            for(let telem of TELEPLOT.moments.visible()) {
                let moment = TELEPLOT.moments.at(group.at, telem);
                if(moment) { text = TELEPLOT.moments.describe(moment); path = TELEPLOT.moments.pathText(moment); break; }
            }
        }
        let tag = Array.from(element.children).find((c) => c.classList.contains("teleplot-js-moment-tag"));
        if(text === "") { if(tag) tag.remove(); return; }
        if(!tag) {
            tag = document.createElement("div");
            tag.className = "teleplot-js-moment-tag";
            element.appendChild(tag);
        }
        if(tag.textContent !== text) tag.textContent = text;
        tag.title = path + " \u00b7 time group " + String(this.group).split(TELEPLOT.view.TIME_GROUP_SEPARATOR).pop();
    }

    // Where a time group starts (a view or a layout that does not follow its parent), a tag says so: its name and color, the period
    // it is zoomed on, and a button to go back to the latest data. A layout also gets a frame. Shown while the group (or the one
    // around it) is zoomed, or all the time with TELEPLOT.view.showTimeGroups (an editor...). While the pointer is over a chart or
    // a log of the same dashboard, the tag alone is shown (no frame: nothing must move under the pointer), after a short delay: it
    // tells which views follow that cursor and which do not.
    // Returns "" (nothing), "tag" or "frame" (tag, and frame on a layout).
    getTimeGroupMarkState() {
        let mark = this.timeGroupMark;
        if(mark.label === "") return "";
        let group = TELEPLOT.view.groups[this.group];
        let around = mark.parent ? TELEPLOT.view.groups[mark.parent] : undefined;
        if(TELEPLOT.view.showTimeGroups || (group && group.cursorActive) || (around && around.cursorActive)) return "frame";
        let hovered = TELEPLOT.view.hoveredGroup;
        let base = (name) => String(name).split(TELEPLOT.view.TIME_GROUP_SEPARATOR)[0];
        return (hovered !== "" && base(hovered) === base(this.group)) ? "tag" : "";
    }

    __syncTimeGroup(element) {
        let mark = this.timeGroupMark;
        let group = TELEPLOT.view.groups[this.group];
        let zoomed = !!(group && group.cursorActive);
        let state = this.getTimeGroupMarkState();
        let shown = state !== "";
        let tag = Array.from(element.children).find((c) => c.classList.contains("teleplot-js-time-group"));
        if(!shown) {
            if(tag) { tag.remove(); element.classList.remove("teleplot-js-time-group-frame"); element.style.removeProperty("--teleplot-time-group"); }
            return;
        }
        if(!tag) {
            tag = document.createElement("div");
            tag.className = "teleplot-js-time-group";
            tag.innerHTML = '<i></i><b></b><span></span><button type="button" title="Back to the latest data" aria-label="Back to the latest data">\u21BA</button>';
            tag.querySelector("button").addEventListener("click", (e) => { e.stopPropagation(); TELEPLOT.view.backToLive(this.group); });
            element.appendChild(tag);
        }
        let period = zoomed && group.timestampFrom < group.timestampTo ? Views.formatClock(group.timestampFrom) + " \u2013 " + Views.formatClock(group.timestampTo) : "";
        let name = tag.children[1], when = tag.children[2], reset = tag.children[3];
        if(name.textContent !== mark.label) name.textContent = mark.label;
        if(when.textContent !== period) when.textContent = period;
        if(reset.hidden !== !zoomed) reset.hidden = !zoomed;
        if(element.style.getPropertyValue("--teleplot-time-group") !== mark.color) element.style.setProperty("--teleplot-time-group", mark.color);
        tag.classList.toggle("teleplot-js-time-group-hover", state === "tag");
        element.classList.toggle("teleplot-js-time-group-frame", state === "frame" && Array.isArray(this.views));
    }

    // "18:57:02" for a timestamp in seconds
    static formatClock(timestamp) {
        let date = new Date(timestamp * 1000);
        return [date.getHours(), date.getMinutes(), date.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
    }

    // Copy of the view with the same content, layout and options (not displayed until it is added to a layout). Overridden by each kind of view.
    clone() {
        throw new Error(`${this.constructor.name} cannot be cloned`);
    }

    __copyStateTo(copy) {
        copy.name = this.name;
        Object.assign(copy.layout, JSON.parse(JSON.stringify(this.layout)));
        Object.assign(copy.options, JSON.parse(JSON.stringify(this.options)));
        return copy;
    }

    setOption(name, value) {
        this.options[name] = value;
    }

    getOption(name) {
        return this.options[name];
    }

    setSize(width, height) { // No units, relative to other views in a layout, used as flex-grow attributes
        if(width !== undefined) this.layout.width = width;   // undefined: keep the current value
        if(height !== undefined) this.layout.height = height;
    }
    
    static vueCSS = `
        @scope (.teleplot-js-style)
        {
            .teleplot-js-view {
                position: relative;
            }
            /* Time group that starts on this view: a tag in its top right corner (inside: a view at the top of the page has no room above it); a layout gets a frame with the tag inside, at the top */
            .teleplot-js-moment-tag {
                position: absolute; top: 0.3em; right: 0.4em; z-index: 4; font-size: 0.75rem; padding: 0.05em 0.5em; border-radius: 0.4em;
                background: var(--teleplot-surface); border: 1px solid var(--teleplot-line); color: var(--teleplot-text); white-space: nowrap;
            }
            .teleplot-js-time-group {
                position: absolute; top: 0.35em; right: 0.5em; z-index: 4;
                display: inline-flex; align-items: center; gap: 0.35em; max-width: calc(100% - 1em);
                padding: 0.05em 0.5em; border-radius: 0.8em; font-size: 0.85em; line-height: 1.5; white-space: nowrap;
                color: var(--teleplot-text, inherit); background: var(--teleplot-surface, Canvas);
                box-shadow: inset 0 0 0 1px var(--teleplot-time-group);
            }
            .teleplot-js-time-group-hover { animation: teleplot-js-time-group-in 0.15s 0.3s both; } /* Not for a pointer that only passes by */
            @keyframes teleplot-js-time-group-in { from { opacity: 0; } to { opacity: 1; } }
            .teleplot-js-time-group i { flex: none; width: 0.6em; height: 0.6em; border-radius: 50%; background: var(--teleplot-time-group); }
            .teleplot-js-time-group b { font-weight: 700; }
            .teleplot-js-time-group span { color: var(--teleplot-muted, gray); overflow: hidden; text-overflow: ellipsis; }
            .teleplot-js-time-group span:empty { display: none; }
            .teleplot-js-time-group button { all: unset; cursor: pointer; padding: 0 0.15em; color: var(--teleplot-muted, gray); }
            .teleplot-js-time-group button:hover { color: var(--teleplot-time-group); }
            .teleplot-js-time-group button[hidden] { display: none; }
            .teleplot-js-time-group-frame {
                box-sizing: border-box; padding: 2em 0.5em 0.5em; border-radius: 0.8em;
                background: color-mix(in srgb, var(--teleplot-time-group) 7%, transparent);
                box-shadow: inset 0 0 0 1.5px color-mix(in srgb, var(--teleplot-time-group) 50%, transparent);
            }
            .teleplot-js-time-group-frame > .teleplot-js-time-group { top: 0.25em; right: 0.6em; background: none; box-shadow: none; }
        }
    `;
}

// Add css to head
{
    let elem = document.createElement('style');
    elem.textContent = Views.vueCSS;
    document.head.appendChild(elem);
}


TELEPLOT.view = {
    views: [],
    groups: {},
    showTimeGroups: false, // true: time groups are marked on the views all the time (an editor), not only while they are zoomed
    hoveredGroup: ""       // Group of the chart or log the pointer is over ("" when it is over none)
};

// State of a group of views (created if needed), see doc/time.md "Time shown":
//   mode       "live" | "held" | "replay"
//   at         the time shown when not live (seconds, never negative); speed: of a replay; span: the zoom (seconds, 0: the whole window)
//   cursorActive, timestampFrom, timestampTo: the window in force (the period on the axis of charts and timelines). Always set while
//              held or replaying (frozen, or placed around "at"), and while live with a span (the last "span" seconds, moved on each update)
//   cursorTimestamp: the moment the views show (-1: the latest). "at" while not live, or the moment the pointer is on (a preview)
TELEPLOT.view.ensureGroup = function(name){
    if(TELEPLOT.view.groups[name] === undefined) {
        TELEPLOT.view.groups[name] = { cursorActive: false, cursorTimestamp: -1, timestampFrom: -1, timestampTo: -1, mode: "live", at: -1, speed: 1, span: 0 };
    }
    return TELEPLOT.view.groups[name];
}

/*
 * Time groups. Every view and layout has a "timeGroup" option: "inherit" (default), "dashboard" or "custom" (+ "timeGroupName").
 * resolveTimeGroups(root, base) walks a tree of views and gives each one its group: "base" for the root and for "dashboard", the
 * group of its parent for "inherit", and base + separator + name for "custom" (so that two trees can use the same names).
 * Returns the custom groups found: [{name, key, color, views}] ("views": views that display something, layouts excluded).
 */
TELEPLOT.view.TIME_GROUP_SEPARATOR = " \u203A ";
TELEPLOT.view.TIME_GROUP_COLORS = ["hsl(268, 60%, 60%)", "hsl(22, 90%, 52%)", "hsl(168, 70%, 38%)", "hsl(330, 70%, 56%)", "hsl(48, 90%, 44%)", "hsl(200, 80%, 50%)"];
TELEPLOT.view.__managedGroups = new Set(); // Groups that resolveTimeGroups gave or took: dropped once no view uses them

// Color of a custom time group, from its name: "Time 2", "Time 3"... take the colors in order, other names a color of their own
TELEPLOT.view.timeGroupColor = function(name){
    let colors = TELEPLOT.view.TIME_GROUP_COLORS;
    let number = /(\d+)\s*$/.exec(name);
    let index = number ? Math.max(0, Number(number[1]) - 2) : Array.from(String(name)).reduce((sum, c) => sum + c.charCodeAt(0), 0);
    return colors[index % colors.length];
}

TELEPLOT.view.resolveTimeGroups = function(root, base){
    let found = new Map();
    let managed = TELEPLOT.view.__managedGroups;
    let visit = (view, parentGroup) => {
        let mode = view.options.timeGroup || "inherit";
        let name = String(view.options.timeGroupName || "").trim();
        let group = parentGroup, label = "", color = "";
        if(mode === "dashboard") { group = base; label = "Dashboard"; color = "var(--teleplot-accent-default, hsl(204, 64%, 44%))"; }
        else if(mode === "custom" && name !== "") {
            group = base + TELEPLOT.view.TIME_GROUP_SEPARATOR + name;
            label = name; color = TELEPLOT.view.timeGroupColor(name);
            if(!found.has(name)) found.set(name, { name, key: group, color, views: 0 });
        }
        if(group === parentGroup) label = ""; // Nothing starts here
        if(view.group !== group) { managed.add(view.group); managed.add(group); view.group = group; }
        TELEPLOT.view.ensureGroup(group);
        let mark = view.timeGroupMark;
        if(mark.label !== label) mark.label = label;
        if(mark.color !== color) mark.color = color;
        let parent = label !== "" ? parentGroup : "";
        if(mark.parent !== parent) mark.parent = parent;
        if(Array.isArray(view.views)) { for(let child of view.views) visit(child, group); }
        else {
            let custom = group.startsWith(base + TELEPLOT.view.TIME_GROUP_SEPARATOR) ? found.get(group.slice((base + TELEPLOT.view.TIME_GROUP_SEPARATOR).length)) : undefined;
            if(custom) custom.views++;
        }
    };
    if(root) visit(root, base);
    return Array.from(found.values());
}

// Forget the groups that resolveTimeGroups handled and that no view uses any more (a custom group whose last view left, a renamed dashboard)
TELEPLOT.view.pruneTimeGroups = function(){
    let managed = TELEPLOT.view.__managedGroups;
    if(managed.size === 0) return;
    let used = new Set(TELEPLOT.view.views.map((view) => view.group));
    for(let name of Array.from(managed)) {
        if(used.has(name)) continue;
        delete TELEPLOT.view.groups[name];
        managed.delete(name);
    }
}

// The tooltip of the name of a telemetry, wherever a view shows it: its name and unit, then its description (ATTR|name|desc=...)
// Pinning the list of a legend (the popover of the "+N" chip of a chart, a 3D, 2D or image view): what the page does with it is its own
// (the webapp opens a window that follows the view). The Pin button of the popover only shows when a hook is there.
TELEPLOT.view.onPinLegendHooks = [];
TELEPLOT.view.canPinLegend = function(){ return TELEPLOT.view.onPinLegendHooks.length > 0; };
// rect: where the list was on the page ({left, top, width, height}), for the page to open its window there
TELEPLOT.view.pinLegend = function(view, rect){
    for(let hook of TELEPLOT.view.onPinLegendHooks) {
        try { hook(view, rect); } catch(e) { console.error("Teleplot pin legend hook failed:", e); }
    }
};

// A ResizeObserver whose fn runs at the next frame, once for the changes of a frame (undefined without ResizeObserver). Work done inside the
// observer that changes sizes (the columns of a grid, the frame of a picture) made the page's scrollbar come and go in the same frame:
// "ResizeObserver loop completed with undelivered notifications" (the robot sample in a VS Code panel). observe() more elements on it.
TELEPLOT.view.observeResize = function(element, fn){
    if(typeof ResizeObserver !== "function") return undefined;
    let pending = false;
    let later = (run) => typeof requestAnimationFrame === "function" ? requestAnimationFrame(run) : run();
    let observer = TELEPLOT.Vue.markRaw(new ResizeObserver(() => {
        if(pending) return;
        pending = true;
        later(() => { pending = false; fn(); });
    }));
    if(element) observer.observe(element);
    return observer;
};

TELEPLOT.view.telemetryTip = function(telem) {
    if(!telem) return "";
    let name = telem.getAttribute(TELEPLOT.protocol.TELEM_ATTR_NAME) || String(telem.id), unit = telem.getAttribute(TELEPLOT.protocol.TELEM_ATTR_UNIT);
    let desc = telem.getDescription();
    return name + (unit ? " (" + unit + ")" : "") + (desc ? "\n" + desc : "");
}

TELEPLOT.view.addView = function(view){
    if(TELEPLOT.view.getView(view.id) !== undefined) { return; }
    TELEPLOT.view.views.push(view);
}

TELEPLOT.view.getView = function(viewId){
    return TELEPLOT.view.views.find((v)=> v.id === viewId);
}

// Whether a group of views (or any of them, without a name) shows a window of its own instead of all the data (a zoom, held, replay)
TELEPLOT.view.isZoomed = function(group){
    let groups = group === undefined ? Object.values(TELEPLOT.view.groups) : [TELEPLOT.view.groups[group]];
    if(groups.some((g) => !!g && g.cursorActive)) return true;
    return TELEPLOT.view.views.some((view) => view.yZoom && (group === undefined || view.group === group)); // (a vertical scale moved by hand)
}

// Back to the latest data: drops the zoom and the cursor of a group of views (of all of them, without a name), live again.
// Returns whether there was something to drop.
TELEPLOT.view.backToLive = function(group){
    let groups = group === undefined ? Object.values(TELEPLOT.view.groups) : [TELEPLOT.view.groups[group]];
    let changed = false;
    for(let g of groups) {
        if(!g) continue;
        if(g.cursorActive || g.cursorTimestamp >= 0 || (g.mode !== undefined && g.mode !== "live")) changed = true;
        _views_live(g);
        g.span = 0;
        g.cursorActive = false;
        g.timestampFrom = -1;
        g.timestampTo = -1;
    }
    for(let view of TELEPLOT.view.views) { // (the scales moved by hand come back too)
        if(view.resetAxis && (group === undefined || view.group === group) && view.resetAxis()) changed = true;
    }
    return changed;
}

/*
 * Time shown (doc/time.md). Every group of views is live, held at a moment or replaying, on its own. What the views show is the last
 * sample at or before that moment: nothing is interpolated. Held, the window of the charts is frozen (data that keeps coming is
 * stored, not drawn); with a span it is placed so that the moment sits at PLACE of its width. Moves asked by the keyboard and the
 * wheel (move) are added up and applied once per update (__updateTime, a hook of the update loop), like the replay clock.
 */
TELEPLOT.view.PLACE = 0.7;      // Where the moment sits in a window of a span
TELEPLOT.view.ROOM = 0.06;      // Empty room before the moment when it is the oldest sample (the cursor line is never on the frame)
TELEPLOT.view.SPEEDS = [0.25, 0.5, 1, 2, 5, 10];
TELEPLOT.view.ANIMATION_MS = 220; // How long the window takes to reach a moment or a section that was clicked

function _views_live(g) {
    g.mode = "live";
    g.at = -1;
    g.resume = undefined;
    g.pending = undefined;
    g.movedWithWindow = false;
    g.cursorTimestamp = -1;
    g.moment = undefined;
    g.browsing = false;
    g.animation = undefined;
}

// Telemetries shown by the views of a group (ids or names, once each)
TELEPLOT.view.groupTelemetries = function(name){
    let found = new Set();
    for(let view of TELEPLOT.view.views) {
        if(view.group !== name || !Array.isArray(view.telemetryIdOrNameList)) continue;
        for(let idOrName of view.telemetryIdOrNameList) found.add(idOrName);
    }
    return Array.from(found);
}

// The data entries of the telemetries of a group (what has samples, meta data types left out: thresholds and structures are not content)
function _views_groupEntries(name) {
    let entries = [];
    for(let idOrName of TELEPLOT.view.groupTelemetries(name)) {
        let telem = TELEPLOT.datastore.getTelemetry(idOrName);
        if(telem === undefined) continue;
        for(let dataType in telem.data) {
            if(TELEPLOT.protocol.isMetaDataType(Number(dataType))) continue;
            let entry = telem.data[dataType];
            if(entry && entry.timestamps && entry.timestamps.length) entries.push(entry);
        }
    }
    for(let telem of TELEPLOT.moments.telemetries()) { // (the time of a group includes the moments, even when no view shows them)
        let entry = telem.data[TELEPLOT.protocol.SECTION_TYPE_TELEM_DATA_TEXT];
        if(!entries.includes(entry)) entries.push(entry);
    }
    return entries;
}

// {from, to}: the oldest and the newest sample shown by a group, undefined without data
TELEPLOT.view.groupExtent = function(name){
    let from = Infinity, to = -Infinity;
    for(let entry of _views_groupEntries(name)) {
        if(entry.timestamps[0] < from) from = entry.timestamps[0];
        let last = entry.timestamps[entry.timestamps.length - 1];
        if(last > to) to = last;
    }
    return to === -Infinity ? undefined : { from, to };
}

// One rule for the window of a group that is not live: it stays where it is, and moves only when the time shown leaves it, just enough
// to bring it back (a little room on the side it left by). Its length never changes. What sets a window on purpose (a zoom, a moment
// shown, a span chosen) does it directly. Without any window yet: _views_place.
function _views_follow(g, extent) {
    let from = g.timestampFrom, to = g.timestampTo, at = g.at;
    if(!g.cursorActive || !(to > from)) { _views_place(g, extent); return; }
    let span = to - from, room = span * 0.02;
    if(at < from) from = at - room;
    else if(at > to) from = at + room - span;
    else return;
    g.timestampFrom = from;
    g.timestampTo = from + span;
}

// The window of a group that is not live, for its moment: a span placed with the moment at PLACE (within the data), or the whole
// data up to the newest sample when it was held (or up to the moment, when a replay goes further). Room is left before a moment that
// is the oldest sample. A frozen end that is no longer within the data (what it froze was removed or left the data window) is the
// newest sample.
function _views_place(g, extent) {
    let frozen = g.frozenTo;
    if(extent && !(frozen >= extent.from && frozen <= extent.to)) frozen = extent.to;
    let at = g.at, oldest = extent ? extent.from : at, newest = Math.max(frozen !== undefined ? frozen : at, at);
    let from, to;
    if(g.span > 0) {
        from = at - TELEPLOT.view.PLACE * g.span;
        to = from + g.span;
        if(to > newest) { to = newest; from = to - g.span; }
        if(from < oldest) { from = oldest; to = from + g.span; }
    }
    else { from = oldest; to = newest; }
    if(!(to > from)) { from = at - 1; to = at + 1; }
    if(at <= from) from = at - TELEPLOT.view.ROOM * (to - at) / (1 - TELEPLOT.view.ROOM);
    g.timestampFrom = from;
    g.timestampTo = to;
    g.cursorActive = true;
}

// A period shown on purpose (zoomTo, showPeriod, showMoment) is part of what the group holds: the frozen end goes up to it (never back),
// so that the whole data (unzoom) still holds it. Data that only came in meanwhile stays out.
function _views_freezeThrough(g, extent, to) {
    if(extent) g.frozenTo = Math.max(g.frozenTo !== undefined ? g.frozenTo : -Infinity, Math.min(to, extent.to));
}

// The moment a group shows, and the window of its charts: {mode, at, from, to, speed, span} (live: "at" is its newest sample, and
// from / to the last span or, without one, the whole data)
TELEPLOT.view.timeOf = function(name){
    let g = TELEPLOT.view.ensureGroup(name);
    if(g.mode !== "live") return { mode: g.mode, at: g.at, from: g.timestampFrom, to: g.timestampTo, speed: g.speed, span: g.span, movedWithWindow: !!g.movedWithWindow };
    let extent = TELEPLOT.view.groupExtent(name);
    let to = extent ? extent.to : -1, from = extent ? (g.span > 0 ? Math.max(extent.from, to - g.span) : extent.from) : -1;
    return { mode: "live", at: to, from, to, speed: g.speed, span: g.span, movedWithWindow: false };
}

TELEPLOT.view.isLive = function(name){
    let g = TELEPLOT.view.groups[name];
    return !g || g.mode === undefined || g.mode === "live";
}

// Hold a group at a moment (default: what it shows now). Returns false when the group has no data to hold.
TELEPLOT.view.hold = function(name, at, keepWindow){
    let g = TELEPLOT.view.ensureGroup(name);
    let extent = TELEPLOT.view.groupExtent(name);
    if(extent === undefined) return false;
    let wasLive = g.mode === "live";
    if(at === undefined) at = wasLive ? (g.cursorTimestamp >= 0 ? g.cursorTimestamp : extent.to) : g.at;
    at = Math.min(Math.max(at, extent.from), extent.to);
    if(g.moment && (at < g.moment.from || at > TELEPLOT.moments.end(g.moment))) g.moment = undefined; // (out of the moment shown)
    if(wasLive) {
        g.frozenTo = extent.to;
        g.resume = at >= extent.to ? "live" : "replay"; // (Space again: live when it was held at the latest data)
    }
    else if(g.mode === "replay") g.resume = "replay";
    g.mode = "held";
    g.at = at;
    g.movedWithWindow = false;
    g.cursorTimestamp = at;
    if(wasLive) { // What was on screen while live: the last span, or the whole data
        g.timestampFrom = g.span > 0 ? extent.to - g.span : extent.from;
        g.timestampTo = extent.to;
        g.cursorActive = true;
    }
    _views_follow(g, extent);
    g.browsing = true; // Not live: charts and timelines then move through time (see panBy, zoomAround)
    TELEPLOT.view.lastHeld = { name, count: (TELEPLOT.view.lastHeld ? TELEPLOT.view.lastHeld.count : 0) + 1 }; // (a GUI can follow the group last held: a click in one of its views)
    return true;
}

// Show another moment: held there (a replay goes on from it)
TELEPLOT.view.seek = function(name, at, keepWindow){
    let g = TELEPLOT.view.ensureGroup(name);
    let replaying = g.mode === "replay";
    if(!TELEPLOT.view.hold(name, at, keepWindow)) return false;
    if(g.resume === "live" && at !== undefined) g.resume = "replay";
    if(replaying) { g.mode = "replay"; g.lastTick = undefined; }
    return true;
}

// Replay from the moment shown (from the start of the window on screen when live)
TELEPLOT.view.play = function(name, speed){
    let g = TELEPLOT.view.ensureGroup(name);
    if(speed !== undefined) g.speed = speed;
    if(g.mode === "live") {
        let time = TELEPLOT.view.timeOf(name);
        if(!(time.from >= 0) || !TELEPLOT.view.hold(name, time.from)) return false;
    }
    if(g.moment && g.at >= TELEPLOT.moments.end(g.moment)) g.at = g.moment.from; // (again, from its start)
    g.mode = "replay";
    g.lastTick = undefined;
    g.resume = "replay";
    return true;
}

// Show a moment (doc/moments.md): held at its start, the window on it. A replay then stays in it: it stops at its end, or starts again
// with setLoop. Moving the time out of it ends that.
TELEPLOT.view.showMoment = function(name, moment){
    return _views_show(name, moment.from, TELEPLOT.moments.end(moment), moment);
}

// A period, as a moment is shown: held at its start, the window on it, with a little room
TELEPLOT.view.showPeriod = function(name, from, to){ return _views_show(name, from, to, undefined); }

function _views_show(name, start, end, moment) {
    let g = TELEPLOT.view.ensureGroup(name), extent = TELEPLOT.view.groupExtent(name);
    let before = g.cursorActive && g.timestampFrom < g.timestampTo ? [g.timestampFrom, g.timestampTo] : (extent ? [extent.from, extent.to] : undefined);
    let from = start, to = end;
    if(!(to > from)) { from -= 0.5; to += 0.5; }
    let room = (to - from) * 0.02;
    g.moment = undefined;
    if(!TELEPLOT.view.hold(name, start)) return false;
    _views_freezeThrough(g, extent, end);
    g.moment = moment;
    g.span = to - from + 2 * room;
    g.timestampFrom = from - room;
    g.timestampTo = to + room;
    g.cursorActive = true;
    g.animation = undefined;
    let reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    if(before && TELEPLOT.view.ANIMATION_MS > 0 && !reduced) { // So that nobody is lost: the window goes there in a blink (__updateTime)
        g.animation = { from: before[0], to: before[1], targetFrom: g.timestampFrom, targetTo: g.timestampTo, start: undefined };
        g.timestampFrom = before[0];
        g.timestampTo = before[1];
    }
    return true;
}

// The zoom of a group dropped, without going live (a double click on a chart or a timeline): live, the whole data again; held or
// replaying, the whole data up to where it was held, the time shown unchanged. A moment shown is no longer the window: it ends.
TELEPLOT.view.unzoom = function(name){
    let g = TELEPLOT.view.ensureGroup(name);
    g.span = 0;
    g.animation = undefined;
    if(g.mode === "live") { g.cursorActive = false; g.timestampFrom = -1; g.timestampTo = -1; return true; }
    g.moment = undefined;
    _views_place(g, TELEPLOT.view.groupExtent(name));
    return true;
}

TELEPLOT.view.setLoop = function(name, on){ TELEPLOT.view.ensureGroup(name).loop = !!on; }

// The previous / next moment (dir -1 / +1) of the same telemetry and level as the moment shown; without one, of the telemetry the line
// shows at rest, from the time shown. false: there is none.
TELEPLOT.view.stepMoment = function(name, dir){
    let g = TELEPLOT.view.ensureGroup(name), current = g.moment;
    let telem = current ? current.telem : TELEPLOT.moments.primaryOf(TELEPLOT.moments.visible());
    if(telem === undefined) return false;
    let list = TELEPLOT.moments.level(telem, current ? current.depth : TELEPLOT.moments.restLevel(telem));
    let at = current ? current.from : TELEPLOT.view.timeOf(name).at;
    let next = undefined;
    for(let moment of list) {
        if(dir > 0 && moment.from > at) { next = moment; break; }
        if(dir < 0 && moment.from < at) next = moment;
    }
    if(next === undefined) return false;
    let replaying = g.mode === "replay";
    TELEPLOT.view.showMoment(name, next);
    if(replaying) TELEPLOT.view.play(name);
    return true;
}

// A click in a view with a time axis: held at that time, the window does not move. A click in the room around a moment shown stays in it
TELEPLOT.view.pointAt = function(name, at){
    let g = TELEPLOT.view.ensureGroup(name);
    if(g.moment) {
        let end = TELEPLOT.moments.end(g.moment), room = (end - g.moment.from) * 0.03; // (further away, it is another time: the moment ends there)
        if(at >= g.moment.from - room && at <= end + room) at = Math.min(Math.max(at, g.moment.from), end);
    }
    return TELEPLOT.view.seek(name, at, true);
}

TELEPLOT.view.panBy = function(name, seconds){
    let g = TELEPLOT.view.ensureGroup(name), extent = TELEPLOT.view.groupExtent(name), span = g.timestampTo - g.timestampFrom;
    if(extent === undefined || !(span > 0)) return false;
    let from = Math.max(extent.from, Math.min(extent.to - span, g.timestampFrom + seconds));
    return TELEPLOT.view.zoomTo(name, from, from + span);
}

// The window of a group "scale" times shorter, the time "at" staying where it is on screen, within its data
TELEPLOT.view.zoomAround = function(name, scale, at){
    let g = TELEPLOT.view.ensureGroup(name), extent = TELEPLOT.view.groupExtent(name);
    if(extent === undefined || !(g.timestampTo > g.timestampFrom)) return false;
    let w = TELEPLOT.view.pinchWindow(g.timestampFrom, g.timestampTo, at, scale, 0);
    return TELEPLOT.view.zoomTo(name, Math.max(extent.from, w.from), Math.min(extent.to, w.to));
}

TELEPLOT.view.setLoop = function(name, on){ TELEPLOT.view.ensureGroup(name).loop = !!on; }

// The previous / next moment (dir -1 / +1) of the same telemetry and level as the moment shown; without one, of the telemetry the line
// shows at rest, from the time shown. false: there is none.
TELEPLOT.view.stepMoment = function(name, dir){
    let g = TELEPLOT.view.ensureGroup(name), current = g.moment;
    let telem = current ? current.telem : TELEPLOT.moments.primaryOf(TELEPLOT.moments.visible());
    if(telem === undefined) return false;
    let list = TELEPLOT.moments.level(telem, current ? current.depth : TELEPLOT.moments.restLevel(telem));
    let at = current ? current.from : TELEPLOT.view.timeOf(name).at;
    let next = undefined;
    for(let moment of list) {
        if(dir > 0 && moment.from > at) { next = moment; break; }
        if(dir < 0 && moment.from < at) next = moment;
    }
    if(next === undefined) return false;
    let replaying = g.mode === "replay";
    TELEPLOT.view.showMoment(name, next);
    if(replaying) TELEPLOT.view.play(name);
    return true;
}

// Space: live or replaying -> held at the moment shown; held -> live again when it was held at the latest data, else replaying
TELEPLOT.view.togglePlay = function(name){
    let g = TELEPLOT.view.ensureGroup(name);
    if(g.mode === "held") {
        if(g.resume === "live") {
            let span = g.span;
            TELEPLOT.view.backToLive(name);
            g.span = span;
            return true;
        }
        return TELEPLOT.view.play(name);
    }
    return TELEPLOT.view.hold(name);
}

TELEPLOT.view.setSpeed = function(name, speed){
    let g = TELEPLOT.view.ensureGroup(name);
    g.speed = speed;
    if(g.mode === "replay") return true;
    return TELEPLOT.view.play(name, speed);
}

// Slower / faster in SPEEDS (dir -1 / +1)
TELEPLOT.view.changeSpeed = function(name, dir){
    let g = TELEPLOT.view.ensureGroup(name), list = TELEPLOT.view.SPEEDS;
    let index = list.indexOf(g.speed);
    if(index < 0) index = list.indexOf(1);
    return TELEPLOT.view.setSpeed(name, list[Math.min(list.length - 1, Math.max(0, index + dir))]);
}

// The zoom of a group: a duration (0: the whole window). Live: the last "span" seconds; otherwise placed again around the moment
TELEPLOT.view.setSpan = function(name, span){
    let g = TELEPLOT.view.ensureGroup(name);
    g.span = span > 0 ? span : 0;
    if(g.mode === "live") {
        if(g.span > 0) _views_liveWindow(g, TELEPLOT.view.groupExtent(name));
        else { g.cursorActive = false; g.timestampFrom = -1; g.timestampTo = -1; }
    }
    else _views_place(g, TELEPLOT.view.groupExtent(name));
}

// A period selected on a chart or a timeline: the group is held, the window is that period (and its duration the span)
TELEPLOT.view.zoomTo = function(name, from, to){
    let g = TELEPLOT.view.ensureGroup(name);
    g.animation = undefined;
    if(!(to > from)) return false;
    let at = g.mode !== "live" ? g.at : (g.cursorTimestamp >= 0 ? g.cursorTimestamp : to);
    at = Math.min(Math.max(at, from), to);
    if(!TELEPLOT.view.hold(name, at)) return false;
    _views_freezeThrough(g, TELEPLOT.view.groupExtent(name), to);
    g.span = to - from;
    g.timestampFrom = from;
    g.timestampTo = to;
    g.cursorActive = true;
    return true;
}

// The previous / next real sample (dir -1 / +1) of the telemetries of a group, from the moment shown (or "from"). undefined: none.
TELEPLOT.view.sampleNear = function(name, dir, from){
    if(from === undefined) from = TELEPLOT.view.timeOf(name).at;
    let best = undefined;
    for(let entry of _views_groupEntries(name)) {
        let t = entry.timestamps, low = 0, high = t.length;
        if(dir > 0) { // First sample > from
            while(low < high) { let mid = (low + high) >> 1; if(t[mid] <= from) low = mid + 1; else high = mid; }
            if(low < t.length && (best === undefined || t[low] < best)) best = t[low];
        }
        else { // Last sample < from
            while(low < high) { let mid = (low + high) >> 1; if(t[mid] < from) low = mid + 1; else high = mid; }
            if(low > 0 && (best === undefined || t[low - 1] > best)) best = t[low - 1];
        }
    }
    return best;
}

TELEPLOT.view.step = function(name, dir){
    let at = TELEPLOT.view.sampleNear(name, dir);
    if(at === undefined) return false;
    return TELEPLOT.view.seek(name, at);
}

// Asked by the keyboard and the wheel: {seconds} and / or {samples}, added up and applied on the next update
TELEPLOT.view.move = function(name, by){
    let g = TELEPLOT.view.ensureGroup(name);
    let pending = g.pending || (g.pending = { seconds: 0, samples: 0 });
    pending.seconds += by.seconds || 0;
    pending.samples += by.samples || 0;
}

// Every group of a dashboard (its own and its custom ones) live again
TELEPLOT.view.allLive = function(base){
    let changed = false;
    for(let name of Object.keys(TELEPLOT.view.groups)) {
        if(name === base || name.startsWith(base + TELEPLOT.view.TIME_GROUP_SEPARATOR)) changed = TELEPLOT.view.backToLive(name) || changed;
    }
    return changed;
}

// The pointer on a view of a group shows the time under it in the other views of the group (a preview), except while the group
// replays: then they show what is played, wherever the pointer is
TELEPLOT.view.preview = function(name, t){
    let g = TELEPLOT.view.ensureGroup(name);
    if(g.mode === "replay") return;
    g.cursorTimestamp = t;
}

// The pointer left a view of the group: the views show the group's moment again (the latest one when live)
TELEPLOT.view.pointerLeft = function(name){
    let g = TELEPLOT.view.ensureGroup(name);
    g.cursorTimestamp = g.mode === "live" ? -1 : g.at;
}

function _views_liveWindow(g, extent) {
    if(!extent) return;
    if(g.timestampTo === extent.to && g.cursorActive) return;
    g.timestampTo = extent.to;
    g.timestampFrom = extent.to - g.span;
    g.cursorActive = true;
}

// Once per update: replays move on (on performance.now(), so a slow update shows a later time instead of slowing down), moves asked
// are applied, a held moment older than the data moves with the oldest sample, and a live window of a span follows the newest one
TELEPLOT.view.__updateTime = function(now = (typeof performance !== "undefined" ? performance.now() : Date.now())){
    for(let name in TELEPLOT.view.groups) {
        let g = TELEPLOT.view.groups[name];
        if(g.mode === undefined) Object.assign(g, { mode: "live", at: -1, speed: 1, span: 0 });
        if(g.animation) {
            let a = g.animation;
            if(a.start === undefined) a.start = now;
            let done = Math.min(1, (now - a.start) / TELEPLOT.view.ANIMATION_MS), eased = 1 - Math.pow(1 - done, 3);
            g.timestampFrom = a.from + (a.targetFrom - a.from) * eased;
            g.timestampTo = a.to + (a.targetTo - a.to) * eased;
            if(done >= 1) g.animation = undefined;
        }
        if(g.mode === "live" && !g.pending && !(g.span > 0)) continue;
        let extent = TELEPLOT.view.groupExtent(name);
        if(extent === undefined) continue;
        if(g.pending) {
            let pending = g.pending;
            g.pending = undefined;
            let at = TELEPLOT.view.timeOf(name).at;
            for(let i = 0; i < Math.abs(pending.samples); i++) {
                let next = TELEPLOT.view.sampleNear(name, Math.sign(pending.samples), at);
                if(next === undefined) break;
                at = next;
            }
            at += pending.seconds;
            if(g.mode === "live" && at >= extent.to) {}
            else TELEPLOT.view.seek(name, at);
            continue;
        }
        if(g.mode === "live") { _views_liveWindow(g, extent); continue; }
        if(g.mode === "replay") {
            let last = g.lastTick;
            g.lastTick = now;
            if(last === undefined) continue;
            let at = g.at + (now - last) / 1000 * g.speed;
            if(g.moment) { // Stays in the moment shown, its window does not move
                let end = TELEPLOT.moments.end(g.moment);
                if(at >= end) {
                    if(g.loop) at = g.moment.from;
                    else { at = end; g.mode = "held"; g.resume = "replay"; }
                }
                g.at = at;
                g.cursorTimestamp = at; // (a replay shows its time, even under the pointer: see preview)
                continue;
            }
            if(at >= extent.to) { // Caught up: live again (with its span)
                let span = g.span;
                _views_live(g);
                g.span = span;
                if(span > 0) { g.cursorActive = false; _views_liveWindow(g, extent); }
                else { g.cursorActive = false; g.timestampFrom = -1; g.timestampTo = -1; }
                continue;
            }
            g.at = at;
            g.cursorTimestamp = at; // (a replay shows its time, even under the pointer: see preview)
            _views_follow(g, extent); // (the window moves only when the time played leaves it)
            continue;
        }
        if(g.at < extent.from) { // Held: older than the data window
            g.at = extent.from;
            g.movedWithWindow = true;
            if(TELEPLOT.view.hoveredGroup !== name) g.cursorTimestamp = g.at;
            _views_follow(g, extent);
        }
    }
}

TELEPLOT.view.updateViews = function(){
    for(let view of TELEPLOT.view.views) {
        try { view.update(); }
        catch(e) { console.error("Teleplot view update failed:", view.id, e); } // A failing view must not prevent the others from updating
    }
}

// Forget a view and everything it contains (it stops being updated and is unmounted). Detaching it from its parent layout is up to the caller.
TELEPLOT.view.removeView = function(view){
    TELEPLOT.view.disposeView(view, true);
    let unregister = (v) => {
        let idx = TELEPLOT.view.views.indexOf(v);
        if(idx >= 0) TELEPLOT.view.views.splice(idx, 1);
        if(Array.isArray(v.views)) v.views.forEach(unregister);
    };
    unregister(view);
}

// Unmount a view (and its children): used when it gets another place on the page
TELEPLOT.view.disposeView = function(view, recursive=true){
    view.dispose();
    if(recursive && Array.isArray(view.views)) view.views.forEach((child) => TELEPLOT.view.disposeView(child, true));
}
