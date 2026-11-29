# Dashboard editing

Arranging dashboards by hand in the webapp: the edit mode, its right panel, and what it needs from the library. Dashboards can also be written as text ([`dashboard-text.md`](dashboard-text.md)) or made by teleplot itself (the Live dashboard).

## Principles

- Dashboards keep their layouts: **row**, **column**, **grid** and **stack** containers. A view's **width** is its flex-grow weight among its siblings (1 to 24 with the steppers, one decimal down to 0.1 with a splitter), or the number of columns it takes in a grid; its **height** is a step: minimum height of `4 × h` em, linear (0 and up, no limit: a view can fill the screen). Containers have both too (height 0 = the content decides).
- **Grid** is what a new dashboard and the automatic one are made of: views flow line after line on columns of equal width, so they spread over the page without any arranging. The number of columns follows the width of the grid (`layout.columnWidth`, 8 em by default, is the minimum width of a column) and goes 1, 2, then by fours (4, 8, 12...), so that views four columns wide always fill the lines. A chart or a log starts 4 columns wide, a values view 2 (the columns were halved and the default widths doubled on 2026-11-29: the same look, finer steps for the resize handle); a view never takes more columns than there are. A line is as tall as its tallest view. Library feature (`ViewLayout`, `layout.type = "grid"`), demo in [`packages/teleplot-js/test.html`](../packages/teleplot-js/test.html).
- Edit mode is toggled with the **Edit** button of the top menu (see [`doc/top-menu.md`](top-menu.md); shortcut `E`) or the pencil of a dashboard in the dashboard list. Views are inert while editing (no cursor, zoom or hover) but keep showing live data, and still accept telemetries dropped from the Telemetries panel.
- **Pills** are the only selectors. Blue for views, orange for containers (purple when nested), at the top left of the element, labelled with the element type (Chart, Values, Log, Timeline, 2D, 3D, Image, Joystick, Row, Column, Grid, Stack - never the content title). Click selects, drag moves.
- The selected pill unfolds a connected second line `w - n +` / `h - n +`. Small views unfold it beside the pill.
- Every container reserves a band at its top while editing, so its pill never covers its children. The dashboard itself has no pill: nothing selected means "dashboard settings".
- Drag a pill: a blue insertion line shows where it lands in the hovered container (empty containers accept drops too, a container never goes into itself or its descendants). `Esc` cancels.
- Keyboard (an element selected): `Left`/`Right` width, `Up`/`Down` height, `Alt` + arrows move inside the parent, `Esc` deselects (then leaves edit mode).

## Resizing with the pointer

Like V1's corner handle, without edit mode (decided with the user 2026-11-29 over mock-ups: a corner inside the card, splitters in rows and columns, a grid line has one height, live while dragging). It only changes the sizes above, the ones the steppers and the `w=` / `h=` of `DASH|` lines hold.

- **Quiet.** Moving the mouse over the dashboard shows nothing (the first version showed a handle on every view and a bar on every line passed over: the user found it a blinking mess). The handle and the splitter are put inside the element they act on, so they scroll with it and the wheel scrolls the page through them; a drag measures from where the view is now, so scrolling during a drag keeps the edge under the pointer.
- **Corner.** A view shows a small handle inside its bottom right corner when the mouse comes within 48 px of that corner, in every mode; it takes the pointer before the view (a chart zoom cannot start in those 14 px). It moves the two edges the view shows. In edit mode, after a touch, the selected view keeps it, larger (a finger gets none outside edit mode: there is no hover). Not shown while something else is dragged, nor when the corner is covered (a menu, a window) or out of sight.
- **Right edge.** In a grid: a number of columns, it snaps to them. In a row: the line with the next view, as a splitter. The last view of a row (or a view of a column) has no edge of its own there: the edge of its layout is moved instead (a view in a column of a row moves its column).
- **Bottom edge.** In a grid or a row: the height of the whole line, every view of it takes the same `h` (a line is as tall as its tallest view, so changing one view alone often showed nothing). In a column whose height is shared out (it gets its height from a row or grid that stretches what it holds, `align: stretch`, and that height is more than the minimum heights of its views), the line with the next view, as a splitter, and the last one moves the edge of its column; in a column that is as tall as its content, the height of the view alone. The height follows the pointer from what the view measures, in steps of 4 em, with no limit.
- **Splitters.** Outside edit mode, the line between two views of a row (or of a column) becomes a splitter once the pointer rests on it for 350 ms (passing over shows nothing): dragging it moves weight from one to the other, their total stays the same, so nothing else moves. In a column, the minimum heights (`h`) of the two views give way when the line goes past them (they come back up to what they were as it goes back), otherwise a view taller than its share would not move. In a column as tall as its content (the main column of a dashboard: its weights share out nothing), the line is the bottom edge of the element above it, whose height it sets (`linePlan`). In edit mode the "+" slots own those lines (the corner still does it).
- **While dragging** the size is applied each time it snaps to another value (views redraw a few times per drag, not on every move) and a chip says it: `3 col`, `h 8`, `4.6 | 1.4`. `Esc` puts every size back. No undo after that (see Known limits).
- Code: [`components/view-resize.js`](../packages/webapp/components/view-resize.js) (`initViewResize(TP, editor)`, `plan(view, axis, stretched)` says what an edge does, `split`, `setHeight`, `gridLines` are tested without DOM in [`tests/view-resize.test.js`](../packages/webapp/tests/view-resize.test.js)); `resize.refresh()` is called with `editor.refresh()` every 100 ms.

## Right panel (follows the selection)

| Selection | Panel |
|---|---|
| nothing | name (not for the automatic dashboard), time window (reset zoom), theme, layout of the dashboard (grid / row / column, column width of a grid), views appearance (cards / flat) and top color (on / off) for the whole dashboard, structure counts |
| container | direction (row / column / grid / stack), column width of a grid, align, gap, appearance (inherit / cards / flat) and top color (inherit / on / off) for everything inside, children list |
| view | header (duplicate, delete), breadcrumb (clickable ancestors), tab **Data** (title, telemetries with remove + add) and tab **Display** (the view's options, from `getOptionsSchema()`) |

## Time groups (library feature, edited here)

The views of a time group share their zoom and their cursor. A dashboard is one group by default; a view or a layout can say otherwise with its **Time group** (right panel: "Display" tab of a view, "Time group" section of a container).

- **Inherit** (default): the group of the container it is in.
- **Dashboard**: the main group of the dashboard, whatever its containers say (the way out of a custom container).
- **Custom**: a group of its own. Clicking "Custom" creates one, named "Time 2", "Time 3"... (the name can be changed, for every view that uses it); the list under it shows the custom groups of the dashboard, to join one that exists, and "New group". On a container, the views inside follow it as long as they are on "Inherit". A group goes away with its last user.
- Where a group starts, a tag in its color says so (name, period it is zoomed on, a button to go back to the latest data); a container also gets a tinted frame. Tags are shown all the time in edit mode, and only while their group (or the one around it) is zoomed otherwise. While the pointer is over a chart or a log line, the tags of the dashboard's groups also show (the tag alone, without the frame, after a short delay): they tell which views follow that cursor and which do not.
- `Esc` and the play button of the top menu release every group at once; the button of a tag, or a double click on a chart, only its own.
- A values, image or 3D view alone in a custom group has nothing that moves its cursor: it stays on the latest data while the rest is explored.

In the library: options `timeGroup` / `timeGroupName` on every view, `TELEPLOT.view.resolveTimeGroups(root, base)` (gives each view of a tree its `group`; dashboards do it in the update loop), `TELEPLOT.dashboards.setTimeGroup / getTimeGroups / renameTimeGroup`, `TELEPLOT.view.showTimeGroups`, `TELEPLOT.view.timeGroupColor(name)`.

## Adding views

- **"+" slots.** In edit mode a small "+" sits at every seam between two views, at both ends of every container and inside empty containers (a row that wraps gets them at the end of each line). Click one: a menu offers *Chart*, *Values*, *Log*, *Timeline*, *2D*, *3D*, *Image*, *Joystick* and the containers *Row*, *Column*, *Grid*, *Stack*; the new element is created right there and selected. With the keyboard: focus a slot, `Enter`, arrows, `Enter` (`Esc` closes).
- **Dragging a telemetry** from the Telemetries panel (a single tile, or a group header) shows the same slots, larger, even **outside** edit mode: they only exist while the drag lasts. Dropping on a slot creates the view(s) at that place, dropping on a view still adds the telemetry to it as a series, and dropping anywhere else on the dashboard (free room of a container, around or under the views) adds the view(s) at the end of the container under the pointer, so there is no need to aim. Numbers go together in one chart, flat shapes and 2D points in one 2D view, shapes and 3D points together in one 3D view, each image in its own image view (drop shapes on it to draw them over the picture, see [`doc/3d.md`](3d.md)), anything else together in one values view (`TELEPLOT.view.suggestViewType` / `createView`, also used by the automatic dashboard). Undo is the delete button of the panel. With a finger: press a tile for 300 ms, then drag it ([touch.md](touch.md) "Press, then drag"); the rows of the edit panel's list of telemetries reorder the same way. On a narrow screen the edit panel is a sheet at the bottom and the selected element is scrolled above it ([touch.md](touch.md)).
- **Dragging a label card** of the Telemetries panel (a view label, `name,label` in the text protocol) works the same with all the telemetries of the label, and the views that receive it **follow the label**: they are titled with it when they are created by the drop, and telemetries that show up later with that label are added to them (numbers to its charts, text to its values and log views, shapes to its 3D and image views). The Data tab of the edit panel lists the labels a view follows ("Follows labels"), with a button to stop each, and a field to follow another one on any view: it suggests the labels of the telemetries received (a search), Enter follows the first suggestion or the text typed (a label that no telemetry has yet). Following a label from there also adds the telemetries of that label already received that the view can display; stopping keeps the telemetries the view has. Library feature: `view.followLabel(label, existing)` (`existing`: also add those already received), `view.unfollowLabel(label)`, `ViewTelemetries.knownLabels()`, option `followLabels`.
- Code: `E.addView`, `E.dropTelemetries`, `E.slotLayout` (geometry, unit tested) and the slots layer in [`components/dashboard-editor.js`](../packages/webapp/components/dashboard-editor.js); the style is in [`css/editor.css`](../packages/webapp/css/editor.css) (`.tp-slot`, `.tp-menu`).

## Look of the views (library feature, edited here)

The library draws every view as an *instrument panel* card: thin border, rounded corners, a 2 px top edge in the color of the view's first telemetry (the "top color"), monospace numerals, colored log levels. Two settings live on layouts (`layout.appearance`, `layout.accent`) and are inherited by everything inside, a child layout can override them:

- `appearance`: `"card"` (default at the top), `"flat"` (no card, hairlines between views, no gap) or `"inherit"`.
- `accent`: `"on"`, `"off"` or `"inherit"`.

Colors come from CSS variables (`--teleplot-*`, see [`src/104-theme.js`](../packages/teleplot-js/src/104-theme.js)), so dark mode is a matter of `data-theme="dark"` on the page (or the OS preference). Views without anything to show explain why (no telemetry, waiting for data, not displayable by this view) instead of staying blank.

## Where the code lives

The edit mode is a GUI feature: [`packages/webapp/`](../packages/webapp/).

- `components/dashboard-editor.js`: `initDashboardEditor(TP)`. Structure commands (`select`, `setSize`/`resize`, `moveView`, `moveBy`, `duplicateView`, `removeView`, `setContainerType`), the chrome drawn over the dashboard (pills, shield over views, placeholder of empty containers), pointer drag and drop, keyboard. State in `editor.state` (`enabled`, `rootId`, `selectedId`, `dragging`, `revision`, reactive). `editor.refresh()` is called every 100 ms by `main.js`: the chrome is plain DOM added next to what each view's own Vue app renders, so it follows views as they mount, move and resize.
- [`components/panel-edit.js`](../packages/webapp/components/panel-edit.js): the right panel.
- `components/view-resize.js`: resizing with the pointer (see above).
- `css/editor.css`: style of both (`tp-` classes, `--tp-edit-*` variables, light and dark).
- [`tests/dashboard-editor.test.js`](../packages/webapp/tests/dashboard-editor.test.js): the structure commands ([`packages/webapp/test.sh`](../packages/webapp/test.sh)). The DOM part is checked in a browser.

What an application needs from the library to edit dashboards is generic and lives in [`packages/teleplot-js/`](../packages/teleplot-js/):

- `view.clone()` (layouts and stacks copy their children), `view.dispose()` (unmounts: the view mounts again by itself when it gets a new element, which is what happens when it moves to another parent or another stack tab), `TELEPLOT.view.removeView(view)` / `disposeView(view)`.
- `ViewTelemetries.addTelemetry()`, `removeTelemetry()`, a reactive `telemetryIdOrNameList`, the `title` option (written in a corner of the view, in every mode) and `getOptionsSchema()` (`[{key, label, type: "bool" | "int" | "number" | "choice", min, max, step, choices}]`) to build option forms.
- `TELEPLOT.dashboards.renameDashboard(old, new)`, `TELEPLOT.dashboards.removeDashboard(name)` (also forgets its views; the auto dashboard is kept).
- Containers have a minimum height (`layout.height`, default 0) like views; `setSize(width, height)` ignores `undefined`.

## Dashboards as text

A dashboard can be exported, imported and sent by a device as lines of text, one per view (`DASH|Robot/top/Motion:chart:speed|w=3`): see [`dashboard-text.md`](dashboard-text.md). What the user edits here stays when a device repeats the same lines; a line that changes updates its view.

## Known limits

- The pill covers the top left corner of a view (very small views unfold the size line beside the pill). Content there is still visible once the view is not selected, or by making the view bigger.
- No undo yet: delete is immediate (duplicate first when unsure).
- Chart axes cannot be set by hand: the y scale follows what is drawn, or the range of the telemetries (option `scale`, see [`time-views.md`](time-views.md)).

## Chart legend (library feature)

The legend of a chart is one row, entries start at the left. Each entry shows the series name and its value; the value has a fixed slot (it only grows), so entries never shake as values change. Entries that do not fit are folded behind a "+N" chip; the row is measured again whenever its room or an entry changes size (`ViewChart.watchLegend`, a `ResizeObserver`: a title that takes the left of the row, a font that loads, a layout that changes), not only when the view changes width. The chip opens a list of all the series: a regular Values view (`ViewCurrentValue`) in a popover, which scrolls when the chart is too short for it. Click an entry (or a row of the list) to hide or show its series, hover it to highlight the series; Esc or a click outside closes the list. Its Pin button (when the page registered `TELEPLOT.view.onPinLegendHooks`: `TELEPLOT.view.pinLegend(view, rect)`) hands it to the page, which keeps it in a window of its own (the webapp: see [webapp-layout.md](webapp-layout.md) "Telemetry cards"); `ViewChart.createLegendList(divId)` makes the same list anywhere and `syncLegendList(list)` keeps it in line with the chart. `ViewCurrentValue` has `rowHandlers` (`click/enter/leave`) and `dimmed` for this, usable by any view that embeds one. Hover highlighting replaces the old "closest series" highlight of the cursor. Demo: "Legend" views in `test.html`.

## Appending and tabs (webapp)

While a telemetry is dragged from the panel, a large dashed drop zone shows in the room always kept under the dashboard (`.dashboard-layout::after` in `dashboard.js`, so the layout never jumps): dropping there appends the view at the end of the root container. Views created by the editor start at height 6 (`NEW_VIEW_HEIGHT`, the library default is 4). In edit mode, clicking a tab of a stack selects the view that tab shows.

---

[All documentation](README.md) · [Teleplot](../README.md)
