/*
 * Resizing views with the pointer (decided with the user 2026-11-29 over mock-ups, see doc/dashboard-editing.md "Resizing with the pointer").
 *
 * Lives in the webapp, next to the editor: it only changes the sizes the editor already edits (layout.width / layout.height, the w/h of
 * the pills and of DASH lines).
 * - A corner handle inside the bottom right of a view when the mouse comes near that corner, in every mode (like V1); in edit mode it
 *   also stays on the selected view after a touch, which is how a finger gets one (no handle for a finger outside edit mode: there is no hover). It
 *   moves the edges the view shows: its right edge and its bottom edge.
 * - A splitter on the line between two views of a row or a column once the pointer rests on it (outside edit mode: the "+" slots own
 *   those lines while editing). In a column as tall as its content it sets the height of the view above it (linePlan).
 * Both are quiet: passing over the dashboard shows nothing. They are put inside the element they act on, so they scroll with it and
 * the wheel scrolls the page through them.
 * What an edge does depends on the layout the view is in (plan()):
 *   - in a grid, the right edge is a number of columns (it snaps to them);
 *   - in a row (the right edge) or a column whose height is shared out (the bottom edge), it is the line between the view and the next
 *     one: their weights change, their total stays (only the two neighbours move). The last view of a row or of such a column has no next
 *     one: its edge is the edge of its layout, which is resized instead.
 *   - in a grid or a row, the bottom edge is the height of the whole line (every view of the line takes the same h: a line is as tall
 *     as its tallest view, so a view alone would often not move); in a column that is not stretched, the height of the view alone.
 * Live: the size is applied each time it snaps to another value, a chip says what it is. Esc during a drag puts every size back.
 *
 * Usage: const resize = initViewResize(TP, editor); and call resize.refresh() regularly (it follows the views as they move).
 */
function initViewResize(TP, E) {
    const R = {};

    R.HANDLE = 14;     // px, side of the corner handle (a finger: HANDLE_TOUCH)
    R.HANDLE_TOUCH = 26;
    R.SPLIT_ZONE = 6;  // px on each side of the line between two views (more when their gap is wider)
    R.STEP_EM = 4;     // a height step is 4 em (E.getMinHeightEm)

    const same = (a, b) => !!a && !!b && a.id === b.id;
    const indexOf = (container, view) => container.views.findIndex((v) => v.id === view.id);
    const typeOf = (view) => view && view.layout ? view.layout.type : undefined;
    const round1 = (x) => Math.round(x * 10) / 10;

    // ------------------------------------------------------------------ Structure (no DOM: tested)

    // What is sized for a view: a view shown by a stack is sized through its stack
    R.sized = function(view) {
        for (let parent = E.getParent(view); parent && E.isStack(parent); parent = E.getParent(view)) view = parent;
        return view;
    };

    // Lines of a grid: the views flow line after line, a line ends when the next span does not fit (spans as ViewLayout.childStyle)
    R.gridLines = function(grid) {
        let columns = Math.max(1, grid.grid ? grid.grid.columns : 1);
        let lines = [], line = [], used = 0;
        for (let view of grid.views) {
            let span = Math.max(1, Math.min(columns, Math.round(view.layout.width) || 1));
            if (used + span > columns && line.length) { lines.push(line); line = []; used = 0; }
            line.push(view); used += span;
        }
        if (line.length) lines.push(line);
        return lines;
    };

    // The views that take the height of a view: its grid line, its row, or itself
    R.lineOf = function(view) {
        let parent = E.getParent(view);
        if (E.isGrid(parent)) return R.gridLines(parent).find((line) => line.some((v) => same(v, view))) || [view];
        if (typeOf(parent) === "row") return parent.views.slice();
        return [view];
    };

    // Does a column get its height from outside? Only from a row or a grid that stretches what it holds (align "stretch"): anywhere else
    // (the main column of a dashboard, a column in a column) it is as tall as its content
    R.stretchedBy = function(column) {
        let parent = E.getParent(column);
        return !!parent && (typeOf(parent) === "row" || typeOf(parent) === "grid") && parent.layout.align === "stretch";
    };

    // What dragging an edge of a view does. axis "x" (its right edge) or "y" (its bottom edge). stretched(column): is the height of this
    // column shared out between its views (measured on the page)? Returns undefined (nothing), {kind: "columns", view, grid},
    // {kind: "split", container, index, axis} (the line after container.views[index]) or {kind: "height", view, views}.
    R.plan = function(view, axis, stretched = () => false) {
        let root = E.getRoot();
        for (let v = view; v && !same(v, root); ) {
            let parent = E.getParent(v);
            if (!parent) return undefined;
            let type = typeOf(parent), at = indexOf(parent, v), last = at === parent.views.length - 1;
            if (E.isStack(parent)) { v = parent; continue; }
            if (axis === "x") {
                if (type === "grid") return { kind: "columns", view: v, grid: parent };
                if (type === "row" && !last) return { kind: "split", container: parent, index: at, axis };
            }
            else {
                if (type === "grid" || type === "row") return { kind: "height", view: v, views: R.lineOf(v) };
                if (type === "column") {
                    if (!stretched(parent)) return { kind: "height", view: v, views: [v] };
                    if (!last) return { kind: "split", container: parent, index: at, axis };
                }
            }
            v = parent; // the edge of the last one is the edge of its layout
        }
        return undefined;
    };

    // What dragging the line after container.views[index] does: in a row, or a column whose height is shared out, the two weights; in a
    // column as tall as its content (weights share out nothing there), the height of the view above the line
    R.linePlan = function(container, index, axis, stretched = () => false) {
        if (axis === "y" && !stretched(container)) { let v = container.views[index]; return { kind: "height", view: v, views: [v] }; }
        return { kind: "split", container, index, axis };
    };

    // Splitter: the first view of the pair gets "share" (0 to 1) of what the two weights share out, the total stays the same
    R.split = function(container, index, share) {
        let a = container.views[index], b = container.views[index + 1];
        if (!a || !b) return false;
        let pair = a.layout.width + b.layout.width;
        let wa = E.clamp(round1(pair * share), E.WEIGHT_MIN, round1(pair - E.WEIGHT_MIN));
        let wb = round1(pair - wa);
        if (a.layout.width === wa && b.layout.width === wb) return false;
        a.layout.width = wa; b.layout.width = wb;
        return true;
    };

    // A line moved in a column: a view whose minimum height (h steps of "step" px) is more than the size it gets has its h lowered so
    // that it can be that small, and gets back up to the h it had (heights) as the line goes back
    R.giveWay = function(container, index, sizes, step, heights) {
        let changed = false;
        [0, 1].forEach((i) => {
            let v = container.views[index + i];
            let h = Math.min(heights[i], Math.max(0, Math.floor(sizes[i] / step)));
            if (v.layout.height !== h) { v.layout.height = h; changed = true; }
        });
        return changed;
    };

    // Height of a line (or of one view): every view of it takes h
    R.setHeight = function(views, h) {
        let changed = false;
        for (let v of views) {
            let before = v.layout.height;
            E.setSize(v.id, "height", h);
            changed = changed || v.layout.height !== before;
        }
        return changed;
    };

    // Size of every view of the dashboard (Esc puts them back)
    R.snapshot = function() {
        let sizes = new Map();
        let visit = (view) => { sizes.set(view.id, { width: view.layout.width, height: view.layout.height }); if (E.isContainer(view)) view.views.forEach(visit); };
        let root = E.getRoot();
        if (root) visit(root);
        return sizes;
    };
    R.restore = function(sizes) {
        let visit = (view) => { let s = sizes.get(view.id); if (s) Object.assign(view.layout, s); if (E.isContainer(view)) view.views.forEach(visit); };
        let root = E.getRoot();
        if (root) visit(root);
    };

    // What the chip says
    R.describe = function(plan, view = plan && plan.view) {
        if (!plan) return "";
        if (plan.kind === "columns") return `${Math.max(1, Math.min(plan.grid.grid.columns, Math.round(plan.view.layout.width) || 1))} col`;
        if (plan.kind === "split") return `${plan.container.views[plan.index].layout.width} | ${plan.container.views[plan.index + 1].layout.width}`;
        return `h ${view.layout.height}`;
    };

    // ------------------------------------------------------------------ Page

    if (typeof document.addEventListener !== "function") return R; // No DOM (tests)

    R.CORNER_ZONE = 48;  // px from the corner of a view where its handle shows: the rest of the view stays quiet
    R.SPLIT_DELAY = 350; // ms the pointer rests on the line between two views before it shows as a splitter (passing over shows nothing)

    const coarse = typeof matchMedia === "function" ? matchMedia("(pointer: coarse)") : { matches: false };
    const elementOf = (view) => view && document.getElementById(view.divId);
    const px = (el, prop) => parseFloat(getComputedStyle(el)[prop]) || 0;
    const em = (el) => px(el, "fontSize") || 16;

    // A column shares out its height when it gets it from outside (R.stretchedBy) and has more than the minimum heights of its views:
    // the weights share out the rest. A column as tall as its content (the main column of a dashboard) has nothing to share.
    const stretched = (column) => {
        let el = elementOf(column);
        if (!R.stretchedBy(column) || !el || !column.views.length) return false;
        let box = el.querySelector(".teleplot-js-view-layout-container") || el, need = px(box, "rowGap") * (column.views.length - 1);
        for (let v of column.views) { let kid = elementOf(v); if (!kid) return false; need += Math.max(px(kid, "minHeight"), em(kid)); }
        return box.clientHeight > need + 2;
    };

    // The handle and the splitter live in the element they act on (they scroll with it, the wheel goes through them to the page); the
    // chip follows the pointer
    let handle, splitter, chip;
    const make = (cls, parent) => { let el = document.createElement("div"); el.className = cls; el.hidden = true; parent.appendChild(el); return el; };
    const ensure = () => {
        if (handle) return;
        handle = make("tp-rs-handle", document.body); splitter = make("tp-rs-split", document.body); chip = make("tp-rs-chip", document.body);
        handle.addEventListener("pointerdown", (e) => startCorner(e));
        splitter.addEventListener("pointerdown", (e) => startSplit(e));
        for (let el of [handle, splitter]) {
            el.addEventListener("pointermove", (e) => { if (drag && e.pointerId === drag.pointerId) moveDrag(e); });
            el.addEventListener("pointerup", (e) => { if (drag && e.pointerId === drag.pointerId) endDrag(true); });
            el.addEventListener("pointercancel", () => endDrag(false));
            el.addEventListener("lostpointercapture", () => { if (drag) endDrag(true); });
        }
    };
    // Only in an element whose view is mounted (it has v-pre, as for the editor's chrome), and taken out again when hidden: a view that
    // mounts on its element takes what is in it as its template, which would copy the handle into the view for good
    const mounted = (el) => !!el && el.hasAttribute("v-pre");
    const hostIn = (el, child, cls) => {
        if (child.parentElement !== el) { unhost(child, cls); el.appendChild(child); }
        el.classList.add(cls);
        child.hidden = false;
    };
    const unhost = (child, cls) => { child.hidden = true; if (child.parentElement) { child.parentElement.classList.remove(cls); child.remove(); } };

    let hover;     // { view } the (sized) view whose corner the mouse is near
    let split;     // { container, index, axis, shown } the line under the mouse (shown once the pointer rested on it)
    let drag;      // the drag in progress
    let lastTouch = false; // the last pointer was a finger
    let lastPointer;       // { clientX, clientY } of the drag: the page can scroll under a pointer that does not move

    const blocked = () => E.state.dragging || E.state.telemetryDrag || (E.isLifting && E.isLifting());

    // The views of the dashboard by element id
    function viewsById() {
        let map = new Map(), root = E.getRoot();
        let visit = (view) => { map.set(view.divId, view); if (E.isContainer(view)) view.views.forEach(visit); };
        if (root) visit(root);
        return map;
    }

    // Where the line between container.views[index] and the next one is now (client coordinates), undefined when they are not side by side
    function lineGeometry(container, index, axis) {
        let a = elementOf(container.views[index]), b = elementOf(container.views[index + 1]);
        if (!a || !b || !a.offsetWidth || !b.offsetWidth) return undefined;
        a = a.getBoundingClientRect(); b = b.getBoundingClientRect();
        let [aEnd, bStart, from, to] = axis === "x"
            ? [a.right, b.left, Math.max(a.top, b.top), Math.min(a.bottom, b.bottom)]
            : [a.bottom, b.top, Math.max(a.left, b.left), Math.min(a.right, b.right)];
        if (bStart < aEnd - 1 || to <= from) return undefined; // not side by side (a row wraps)
        return { at: (aEnd + bStart) / 2, gap: bStart - aEnd, from, to };
    }

    // Under the pointer: the innermost view of the dashboard and the line between two views of a row or column, if any
    function lookUnder(target, x, y) {
        let root = E.getRoot(), rootEl = elementOf(root);
        if (!root || !rootEl || !target || !rootEl.contains(target)) return {};
        let byId = viewsById(), chain = [];
        for (let el = target; el && el !== rootEl.parentElement; el = el.parentElement) { let v = el.id && byId.get(el.id); if (v) chain.push(v); }
        let leaf = chain[0] && (!E.isContainer(chain[0]) || E.isStack(chain[0])) ? R.sized(chain[0]) : undefined;
        let line;
        if (!E.state.enabled) for (let container of chain) {
            let axis = typeOf(container) === "row" ? "x" : (typeOf(container) === "column" ? "y" : "");
            for (let i = 0; axis && i < container.views.length - 1 && !line; i++) {
                let g = lineGeometry(container, i, axis);
                if (!g) continue;
                let [along, across] = axis === "x" ? [x, y] : [y, x];
                if (Math.abs(along - g.at) <= Math.max(R.SPLIT_ZONE, g.gap / 2 + 2) && across >= g.from && across <= g.to) line = { container, index: i, axis };
            }
            if (line) break;
        }
        return { leaf, line };
    }

    // Is the corner of this element really visible (not under a menu, a window, a popover)?
    function cornerFree(el, size) {
        let r = el.getBoundingClientRect(), x = r.right - size / 2, y = r.bottom - size / 2;
        if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return false;
        let top = document.elementFromPoint(x, y);
        return !!top && (top === handle || el.contains(top));
    }

    // Which edges of a view can be dragged: "both", "x", "y" (the cursor of its corner)
    function cursorOf(view) {
        let x = R.plan(view, "x", stretched), y = R.plan(view, "y", stretched);
        return x && y ? "both" : (x ? "x" : "y");
    }

    function place() {
        if (!handle) return;
        // Corner: the view the mouse is near, else (edit mode) the selected one
        let view = drag ? drag.view : (hover && hover.view), big = false;
        if (!view && lastTouch && E.state.enabled && E.state.selectedId && !blocked()) { // a finger has no hover: the selected view keeps it
            let selected = E.getSelected();
            if (selected && !same(selected, E.getRoot())) { view = R.sized(selected); big = true; }
        }
        let el = view && elementOf(view), size = big ? R.HANDLE_TOUCH : R.HANDLE;
        if (mounted(el) && el.offsetWidth && (drag ? drag.kind === "corner" : !blocked()) && (drag || cornerFree(el, size))) {
            hostIn(el, handle, "tp-rs-host-h");
            handle.style.width = handle.style.height = size + "px";
            handle.classList.toggle("tp-rs-active", !!drag);
            handle.dataset.cursor = drag ? drag.cursor : cursorOf(view);
        } else unhost(handle, "tp-rs-host-h");
        // Splitter
        let line = drag ? (drag.kind === "split" ? drag.line : undefined) : (split && split.shown ? split : undefined);
        let hostEl = line && !blocked() && elementOf(line.container), g = mounted(hostEl) && lineGeometry(line.container, line.index, line.axis);
        if (g) {
            hostIn(hostEl, splitter, "tp-rs-host-s");
            let r = hostEl.getBoundingClientRect(), left = r.left + hostEl.clientLeft, top = r.top + hostEl.clientTop;
            let box = line.axis === "x" ? { left: g.at - 6 - left, top: g.from - top, width: 12, height: g.to - g.from } : { left: g.from - left, top: g.at - 6 - top, width: g.to - g.from, height: 12 };
            Object.assign(splitter.style, { left: box.left + "px", top: box.top + "px", width: box.width + "px", height: box.height + "px" });
            splitter.classList.toggle("tp-rs-y", line.axis === "y");
            splitter.classList.toggle("tp-rs-active", !!drag);
        } else unhost(splitter, "tp-rs-host-s");
    }

    function setSplit(line) {
        if (line && split && same(line.container, split.container) && line.index === split.index) return; // still on the same line
        if (split) clearTimeout(split.timer);
        split = line;
        if (line) line.timer = setTimeout(() => { if (split === line) { line.shown = true; place(); } }, R.SPLIT_DELAY);
    }

    function hide() { hover = undefined; setSplit(undefined); place(); }

    function onPointerMove(event) {
        if (drag) return;
        ensure();
        lastTouch = event.pointerType === "touch";
        if (event.target === handle || event.target === splitter) return;
        // Not for a finger outside edit mode, nor while something else is dragged (a zoom on a chart, a pill, a telemetry)
        if (lastTouch || event.buttons || blocked() || (coarse.matches && !E.state.enabled)) { if (hover || split) hide(); return; }
        let { leaf, line } = lookUnder(event.target, event.clientX, event.clientY);
        // The corner shows only when the mouse is near it
        let corner;
        if (leaf) {
            let r = elementOf(leaf).getBoundingClientRect();
            if (r.right - event.clientX <= R.CORNER_ZONE && r.bottom - event.clientY <= R.CORNER_ZONE && (R.plan(leaf, "x", stretched) || R.plan(leaf, "y", stretched))) corner = leaf;
        }
        hover = corner ? { view: corner } : undefined;
        setSplit(corner ? undefined : line);
        place();
    }

    // ------------------------------------------------------------------ Drag

    // What a drag needs to know of an edge, measured once at its start. Sizes are then taken from where the element is now (the page may
    // scroll during the drag) and from where it was grabbed ("grab": the edge is that far from the pointer)
    function measure(plan, event) {
        if (!plan) return undefined;
        if (plan.kind === "columns") {
            let el = elementOf(plan.view), box = el.parentElement;
            let gap = px(box, "columnGap"), columns = Math.max(1, plan.grid.grid.columns);
            return { plan, columns, pitch: (box.clientWidth + gap) / columns, start: Math.max(1, Math.min(columns, Math.round(plan.view.layout.width) || 1)) };
        }
        if (plan.kind === "split") {
            let a = elementOf(plan.container.views[plan.index]), b = elementOf(plan.container.views[plan.index + 1]);
            let x = plan.axis === "x", size = x ? "offsetWidth" : "offsetHeight", min = x ? "minWidth" : "minHeight";
            let basis = em(a); // flex basis 1em (ViewLayout.childStyle): what grows past it is shared out by the weights
            let r = a.getBoundingClientRect();
            let m = { plan, a: a[size], b: b[size], basis, minA: Math.max(px(a, min), basis), minB: Math.max(px(b, min), basis), grab: x ? r.right - event.clientX : r.bottom - event.clientY };
            if (!x) { // In a column the minimum heights (h) of the two views give way: the line can go anywhere
                let va = plan.container.views[plan.index], vb = plan.container.views[plan.index + 1];
                Object.assign(m, { step: R.STEP_EM * em(a), heights: [va.layout.height, vb.layout.height], minA: 1.5 * basis, minB: 1.5 * basis });
            }
            return m;
        }
        let el = elementOf(plan.view);
        return { plan, step: R.STEP_EM * em(el), grab: el.getBoundingClientRect().bottom - event.clientY };
    }

    // dx: how far the pointer went sideways (the page never scrolls sideways); pointer: where it is now
    function apply(m, dx, pointer) {
        if (!m) return false;
        let plan = m.plan;
        if (plan.kind === "columns") return E.setSize(plan.view.id, "width", E.clamp(Math.round(m.start + dx / m.pitch), 1, m.columns));
        if (plan.kind === "split") {
            let a = elementOf(plan.container.views[plan.index]);
            if (!a) return false;
            let r = a.getBoundingClientRect(), total = m.a + m.b;
            let size = plan.axis === "x" ? m.a + dx : pointer.clientY + m.grab - r.top; // the top of the first view stays where it is
            size = E.clamp(size, m.minA, total - m.minB);
            let lowered = m.heights ? R.giveWay(plan.container, plan.index, [size, total - size], m.step, m.heights) : false;
            return R.split(plan.container, plan.index, (size - m.basis) / (total - 2 * m.basis)) || lowered;
        }
        let el = elementOf(plan.view);
        if (!el) return false;
        let height = pointer.clientY + m.grab - el.getBoundingClientRect().top; // its top stays where it is
        return R.setHeight(plan.views, E.clamp(Math.round(height / m.step), 1, E.HEIGHT_MAX));
    }

    function begin(event, kind, extra) {
        event.preventDefault();
        event.stopPropagation();
        event.target.setPointerCapture(event.pointerId);
        drag = Object.assign({ kind, pointerId: event.pointerId, x0: event.clientX, sizes: R.snapshot() }, extra);
        document.body.classList.add("tp-resizing", "tp-resizing-" + drag.cursor);
        moveDrag(event);
    }

    function startCorner(event) {
        if (drag || event.button !== 0) return;
        let view = (hover && hover.view) || (E.state.enabled && E.getSelected() && R.sized(E.getSelected()));
        if (!view) return;
        let x = measure(R.plan(view, "x", stretched), event), y = measure(R.plan(view, "y", stretched), event);
        begin(event, "corner", { view, x, y, cursor: x && y ? "both" : (x ? "x" : "y") });
    }

    function startSplit(event) {
        if (drag || event.button !== 0 || !split) return;
        let line = { container: split.container, index: split.index, axis: split.axis };
        let m = measure(R.linePlan(line.container, line.index, line.axis, stretched), event);
        begin(event, "split", { line, x: line.axis === "x" ? m : undefined, y: line.axis === "y" ? m : undefined, cursor: line.axis });
    }

    function moveDrag(event) {
        lastPointer = { clientX: event.clientX, clientY: event.clientY };
        let dx = event.clientX - drag.x0;
        apply(drag.x, dx, lastPointer);
        apply(drag.y, dx, lastPointer);
        let text = [drag.x && R.describe(drag.x.plan), drag.y && R.describe(drag.y.plan)].filter((t, i, all) => t && all.indexOf(t) === i).join(" · ");
        chip.textContent = text;
        chip.hidden = !text;
        Object.assign(chip.style, { left: event.clientX + "px", top: event.clientY + "px" });
        place();
        requestAnimationFrame(() => { if (drag) place(); }); // the views have moved once Vue has rendered the sizes
    }

    function endDrag(commit) {
        if (!drag) return;
        let d = drag;
        drag = undefined;
        if (!commit) R.restore(d.sizes);
        document.body.classList.remove("tp-resizing", "tp-resizing-" + d.cursor);
        if (chip) chip.hidden = true;
        if (d.kind === "split") setSplit(undefined);
        E.refresh();
        place();
    }

    document.addEventListener("pointermove", onPointerMove, { passive: true });
    document.addEventListener("pointerdown", (e) => { lastTouch = e.pointerType === "touch"; }, true);
    document.addEventListener("pointerout", (e) => { if (!drag && !e.relatedTarget) hide(); }); // the mouse left the page
    window.addEventListener("blur", () => { if (!drag) hide(); });
    document.addEventListener("scroll", (e) => {
        if (drag) { if (lastPointer) moveDrag(lastPointer); return; } // the edge stays under the pointer
        // The dashboard scrolled (not a view scrolling its own content, like a log as lines come): the pointer is over something else now
        let rootEl = elementOf(E.getRoot());
        if (e.target === document || (rootEl && e.target.contains && e.target.contains(rootEl))) hide();
    }, true);
    document.addEventListener("keydown", (e) => { if (drag && e.key === "Escape") { e.stopPropagation(); e.preventDefault(); endDrag(false); } }, true);

    // The views move (data, panels, edits): the handle follows them
    R.refresh = function() {
        ensure();
        if (hover && !elementOf(hover.view)) hover = undefined;
        place();
        for (let el of document.querySelectorAll(".tp-rs-handle, .tp-rs-split")) if (el !== handle && el !== splitter) el.remove(); // (a copy a view took)
    };

    return R;
}
