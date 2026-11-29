// 150-dashboards: dashboard listing helpers (stats, creation, unique names)
const test = require('./helpers/mini-test');
const assert = require('node:assert/strict');
const { loadTeleplot } = require('./helpers/load');

test('dashboard stats count views and distinct telemetries, createDashboard makes unique empty dashboards', () => {
    const T = loadTeleplot();
    const a = T.dashboards.createDashboard();
    const b = T.dashboards.createDashboard();
    assert.deepEqual([a.name, b.name], ['Dashboard 1', 'Dashboard 2']);
    assert.deepEqual(a.getStats(), { viewCount: 0, telemetryCount: 0 });
    assert.equal(T.dashboards.addDashboard('Dashboard 1').name, 'Dashboard 1 2', 'names stay unique');
    const t1 = T.datastore.getOrCreateTelemetry('x');
    T.datastore.getOrCreateTelemetry('y');
    const layout = a.getView();
    layout.addView(new T.view.ViewChart('', ['x', t1.id, 'y'], a.getGroupName()));
    layout.addView(new T.view.ViewCurrentValue('', ['y'], a.getGroupName()));
    assert.deepEqual(a.getStats(), { viewCount: 2, telemetryCount: 2 });
    assert.equal(a.isAuto, false);
});

test('renaming keeps names unique and leaves the auto dashboard alone', () => {
    const T = loadTeleplot();
    const a = T.dashboards.createDashboard('A'), b = T.dashboards.createDashboard('B');
    assert.equal(T.dashboards.renameDashboard('A', 'C'), 'C');
    assert.equal(a.name, 'C');
    assert.equal(T.dashboards.getDashboard('A'), undefined);
    assert.equal(T.dashboards.getDashboard('C'), a);
    assert.equal(T.dashboards.renameDashboard('B', 'C'), 'C 2');
    assert.equal(T.dashboards.renameDashboard('C 2', '  '), 'C 2');
    b.isAuto = true;
    assert.equal(T.dashboards.renameDashboard('C 2', 'Z'), 'C 2');
});

test('new dashboards and the auto dashboard are grids whose lines share their height', () => {
    const T = loadTeleplot();
    const created = T.dashboards.createDashboard().getView();
    assert.deepEqual([created.layout.type, created.layout.align], ['grid', 'stretch']);
    T.dashboards.enableAutoDashboard('Live');
    T.datastore.getOrCreateTelemetry('n').addData(T.protocol.SECTION_TYPE_TELEM_DATA_NUMBER, [Date.now() / 1000], [[1]]);
    T.__timers.run(); // hooks are delayed to let attributes and data arrive
    const live = T.dashboards.getDashboard('Live').getView();
    assert.deepEqual([live.layout.type, live.layout.align], ['grid', 'stretch']);
    assert.equal(live.views[0].layout.width, 4, 'a chart takes four columns');
});

test('removeDashboard forgets the dashboard and its views, and leaves the auto dashboard alone', () => {
    const T = loadTeleplot();
    const a = T.dashboards.createDashboard('A'), b = T.dashboards.createDashboard('B');
    const layout = a.getView();
    const chart = new T.view.ViewChart('', ['x'], a.getGroupName());
    layout.addView(chart);
    assert.equal(T.dashboards.removeDashboard('A'), true);
    assert.equal(T.dashboards.getDashboard('A'), undefined);
    assert.equal(a.getView(), undefined);
    assert.equal(T.view.views.some(v => v.id === layout.id || v.id === chart.id), false, 'views are not updated anymore');
    assert.ok(T.view.views.some(v => v.id === b.getView().id), 'other dashboards keep their views');
    assert.equal(T.dashboards.removeDashboard('A'), false, 'unknown name');
    b.isAuto = true;
    assert.equal(T.dashboards.removeDashboard('B'), false);
    assert.equal(T.dashboards.getDashboard('B'), b);
    assert.equal(T.dashboards.createDashboard('A').name, 'A', 'the name is free again');
});

test('suggestViewType: numbers are plotted, positions go on a map, everything else is shown as values, unknown or empty telemetries default to a chart', () => {
    const T = loadTeleplot();
    const now = Date.now() / 1000;
    T.datastore.addTelemetry('n').addData(T.protocol.SECTION_TYPE_TELEM_DATA_NUMBER, [now], [[1]]);
    T.datastore.addTelemetry('t').addData(T.protocol.SECTION_TYPE_TELEM_DATA_TEXT, [now], [['hi']]);
    T.datastore.addTelemetry('p').addData(T.protocol.SECTION_TYPE_TELEM_DATA_NUMBER_2D, [now], [[1], [2]]);
    T.datastore.addTelemetry('empty');
    assert.deepEqual(['n', 't', 'p', 'empty', 'unknown'].map(T.view.suggestViewType), ['chart', 'values', '2d', 'chart', 'chart']);
    assert.equal(T.view.suggestViewType(T.datastore.getTelemetry('t').id), 'values', 'ids work like names');
});

test('createView builds a view of a known type with its telemetries and a size that suits it', () => {
    const T = loadTeleplot();
    const chart = T.view.createView('chart', ['a', 'b'], 'g');
    assert.ok(chart instanceof T.view.ViewChart);
    assert.deepEqual(Array.from(chart.telemetryIdOrNameList), ['a', 'b']);
    assert.equal(chart.group, 'g');
    assert.deepEqual([chart.layout.width, chart.layout.height], [4, 4]);
    assert.ok(T.view.createView('values', ['a']) instanceof T.view.ViewCurrentValue);
    assert.ok(T.view.createView('log') instanceof T.view.ViewLog);
    assert.equal(T.view.createView('nope'), undefined);
    assert.ok(T.view.createView('3d', ['a']) instanceof T.view.ViewScene3D);
    assert.ok(T.view.createView('image', ['a']) instanceof T.view.ViewImage);
    assert.ok(T.view.createView('2d', ['a']) instanceof T.view.ViewScene2D);
    assert.ok(T.view.createView('timeline', ['a']) instanceof T.view.ViewTimeline);
    assert.ok(T.view.createView('joystick', ['a']) instanceof T.view.ViewJoystick);
    assert.deepEqual(T.view.VIEW_TYPES, ['chart', 'values', 'log', 'timeline', 'graph', '2d', '3d', 'image', 'joystick']);
});

test('auto dashboard: telemetries with the same view label share a view per kind of view, titled with the label', () => {
    const T = loadTeleplot();
    T.dashboards.enableAutoDashboard('Live');
    T.parseDataText({ data: 'speed,motors:1\nalone:2\ncurrent,motors:3\nstate,motors:on|t\n3D|arm,robot:S:cube\n3D|free:S:sphere\n3D|leg,robot:S:cube\nJPG|front,cams:1000:AAAA\nJPG|rear,cams:1000:BBBB', timestamp: 0 });
    T.__timers.run();
    const layout = T.dashboards.getDashboard('Live').getView();
    const id = (name) => T.datastore.getTelemetry(name).id;
    assert.deepEqual(layout.views.map(v => [v.type, v.getOption('title'), Array.from(v.telemetryIdOrNameList)]), [
        ['teleplot-chart', 'motors', [id('speed'), id('current')]],
        ['teleplot-chart', '', [id('alone')]],
        ['teleplot-current-value', 'motors', [id('state')]],     // same label, but text is not plotted
        ['teleplot-3d', 'robot', [id('arm'), id('leg')]],
        ['teleplot-3d', '', [id('free')]],                       // shapes without label keep sharing their scene
        ['teleplot-image', 'cams', [id('front'), id('rear')]],   // the pictures of a label share an image view (its filmstrip shows them all)
    ]);
    // The view of a label was removed by the user: the next telemetry of the label gets a new one
    layout.removeView(layout.views[0].id);
    T.parseDataText({ data: 'torque,motors:1', timestamp: 0 });
    T.__timers.run();
    assert.deepEqual([layout.views.at(-1).getOption('title'), Array.from(layout.views.at(-1).telemetryIdOrNameList)], ['motors', [id('torque')]]);
});

test('time groups: views inherit the group of their layout; a view or a layout can follow the dashboard or a custom group', () => {
    const T = loadTeleplot();
    const dash = T.dashboards.createDashboard('Bench');
    const root = dash.getView();
    const row = new T.view.ViewLayout('', 'Bench');
    const top = new T.view.ViewCurrentValue('', [], 'Bench');
    const inRow = new T.view.ViewCurrentValue('', [], 'Bench');
    const out = new T.view.ViewCurrentValue('', [], 'Bench');
    root.addView(top); root.addView(row); row.addView(inRow); row.addView(out);
    const SEP = T.view.TIME_GROUP_SEPARATOR;

    assert.deepEqual(T.dashboards.getTimeGroups('Bench'), [], 'everything on inherit: one group, the one of the dashboard');
    assert.deepEqual([root, row, top, inRow, out].map(v => v.group), ['Bench', 'Bench', 'Bench', 'Bench', 'Bench']);

    // A custom group is created with a generated name; the views inside the layout inherit it
    assert.equal(T.dashboards.setTimeGroup('Bench', row, 'custom'), 'Time 2');
    assert.deepEqual([row.group, inRow.group, out.group, top.group], ['Bench' + SEP + 'Time 2', 'Bench' + SEP + 'Time 2', 'Bench' + SEP + 'Time 2', 'Bench']);
    assert.deepEqual([row.timeGroupMark.label, row.timeGroupMark.parent, inRow.timeGroupMark.label], ['Time 2', 'Bench', ''], 'only the layout where the group starts is marked');
    assert.ok(T.view.groups['Bench' + SEP + 'Time 2']);

    // "dashboard" inside it goes back to the main group; another view creates its own group, a third one joins an existing group
    T.dashboards.setTimeGroup('Bench', out, 'dashboard');
    assert.deepEqual([out.group, out.timeGroupMark.label], ['Bench', 'Dashboard']);
    assert.equal(T.dashboards.setTimeGroup('Bench', top, 'custom'), 'Time 3');
    assert.equal(T.dashboards.setTimeGroup('Bench', top, 'custom', 'Time 2'), 'Time 2');
    assert.deepEqual(T.dashboards.getTimeGroups('Bench').map(g => [g.name, g.views]), [['Time 2', 2]]);
    assert.equal(T.view.groups['Bench' + SEP + 'Time 3'], undefined, 'a group goes away with its last view');
    assert.notEqual(T.view.timeGroupColor('Time 2'), T.view.timeGroupColor('Time 3'));

    // Zoom of one group only; renaming keeps it; back to live releases everything
    Object.assign(T.view.groups[row.group], { cursorActive: true, timestampFrom: 5, timestampTo: 9 });
    assert.equal(T.view.isZoomed('Bench'), false);
    assert.equal(T.dashboards.renameTimeGroup('Bench', 'Time 2', 'Arm'), 'Arm');
    assert.deepEqual([row.group, top.group, T.view.groups[row.group].timestampTo], ['Bench' + SEP + 'Arm', 'Bench' + SEP + 'Arm', 9]);
    assert.equal(T.view.groups['Bench' + SEP + 'Time 2'], undefined);
    assert.equal(T.view.backToLive(), true);

    // Back to inherit, and a renamed dashboard: the groups follow
    T.dashboards.setTimeGroup('Bench', row, 'inherit');
    T.dashboards.setTimeGroup('Bench', top, 'inherit');
    assert.deepEqual(T.dashboards.getTimeGroups('Bench'), []);
    T.dashboards.renameDashboard('Bench', 'Rig');
    T.dashboards.resolveTimeGroups();
    assert.deepEqual([root.group, inRow.group, T.view.groups.Bench], ['Rig', 'Rig', undefined]);

    // Marks: nothing by default; the tag alone while the pointer is over a chart or a log of the dashboard; tag and frame while zoomed or with showTimeGroups
    assert.equal(top.getTimeGroupMarkState(), '', 'a view that follows its layout has no mark');
    T.dashboards.setTimeGroup('Rig', row, 'custom', 'Arm');
    assert.equal(row.getTimeGroupMarkState(), '');
    T.view.hoveredGroup = 'Rig';
    assert.deepEqual([row.getTimeGroupMarkState(), inRow.getTimeGroupMarkState()], ['tag', '']);
    T.view.hoveredGroup = 'Other dashboard';
    assert.equal(row.getTimeGroupMarkState(), '');
    T.view.groups[row.group].cursorActive = true;
    assert.equal(row.getTimeGroupMarkState(), 'frame');
    T.view.backToLive();
    T.view.showTimeGroups = true;
    assert.equal(row.getTimeGroupMarkState(), 'frame');
    T.view.showTimeGroups = false;
    const log = new T.view.ViewLog('', [], 'Rig');
    row.addView(log); T.dashboards.resolveTimeGroups();
    log.hoverRow({ t: 3 });
    assert.equal(T.view.hoveredGroup, row.group);
    log.hoverEnd();
    assert.equal(T.view.hoveredGroup, '');
    T.dashboards.setTimeGroup('Rig', row, 'inherit');

    // A copy keeps the choice of the view it was made from
    T.dashboards.setTimeGroup('Rig', top, 'custom', 'Arm');
    assert.deepEqual([top.clone().options.timeGroup, top.clone().options.timeGroupName], ['custom', 'Arm']);
});


test('auto dashboard: texts emitted as states get values, texts emitted as logs share one log view', () => {
    const T = loadTeleplot();
    T.dashboards.enableAutoDashboard('Live');
    T.parseDataText({ data: 'state:forward|t\nnav:Path clear|log\n>:Battery low\nmode:auto|t\nmotor:Spike on the left|log\njournal,arm:Homing done|log', timestamp: 0 });
    T.__timers.run();
    const layout = T.dashboards.getDashboard('Live').getView();
    const id = (name) => T.datastore.getTelemetry(name).id;
    const lines = Object.values(T.datastore.telemetries).find(t => !['state', 'nav', 'mode', 'motor', 'journal'].includes(t.getAttribute(T.protocol.TELEM_ATTR_NAME)));
    assert.deepEqual(layout.views.map(v => [v.type, v.getOption('title'), Array.from(v.telemetryIdOrNameList)]), [
        ['teleplot-current-value', '', [id('state')]],
        ['teleplot-log', '', [id('nav'), lines.id, id('motor')]], // one place to read every log, in order
        ['teleplot-current-value', '', [id('mode')]],
        ['teleplot-log', 'arm', [id('journal')]],                 // a label keeps its own view, as for the other kinds
    ]);
});


test('auto dashboard: a label ties a camera to its scene, whichever comes first', () => {
    const shapes = '3D|box,scene:S:cube:P:1:0:0.5\n3D|ball,scene:S:sphere:P:0:1:0.3';
    const camera = 'PNG|camera,scene:AAAA\n3D|camera:K:554:554:320:240:640:480:P:0:0:1';
    for (const order of [[shapes, camera], [camera, shapes], [shapes + '\n' + camera]]) {
        const T = loadTeleplot();
        T.dashboards.enableAutoDashboard('Live');
        for (const lines of order) { T.parseDataText({ data: lines, timestamp: 0 }); T.__timers.run(); }
        const names = (view) => view.telemetryIdOrNameList.map(id => T.datastore.getTelemetry(id).getAttribute(T.protocol.TELEM_ATTR_NAME)).sort().join(',');
        const views = T.dashboards.getDashboard('Live').getView().views;
        assert.deepEqual(views.map(v => v.type + ' ' + names(v)).sort(), ['teleplot-3d ball,box,camera', 'teleplot-image ball,box,camera'], 'order ' + order.length);
        const scene = views.find(v => v.type == 'teleplot-3d');
        assert.deepEqual(scene.__collectSources(-1).sources.map(s => s.kind).sort(), ['camera', 'shape', 'shape'], 'the camera is drawn in the scene');
    }
    // Without a label nothing is tied: the image has its view, the shape the common scene
    const T = loadTeleplot();
    T.dashboards.enableAutoDashboard('Live');
    T.parseDataText({ data: '3D|box:S:cube\nPNG|camera:AAAA', timestamp: 0 }); T.__timers.run();
    assert.deepEqual(T.dashboards.getDashboard('Live').getView().views.map(v => v.telemetryIdOrNameList.length), [1, 1]);
});

test('clearDashboard empties a dashboard and keeps it; the auto dashboard goes on with what shows up next', () => {
    const T = loadTeleplot();
    T.dashboards.enableAutoDashboard('Live');
    T.parseDataText('a:1\nb,pair:1\nc,pair:2\n3D|box:P:1:2:3');
    T.__timers.run();
    const live = T.dashboards.getDashboard('Live');
    const mine = T.dashboards.createDashboard('Mine');
    const row = new T.view.ViewLayout('', 'Mine');
    row.addView(T.view.createView('chart', ['a'], 'Mine'));
    mine.getView().addView(row);
    const registered = T.view.views.length;
    assert.equal(T.dashboards.clearDashboard('Mine'), 1);
    assert.deepEqual([mine.getView().views.length, T.dashboards.getDashboard('Mine') === mine, T.view.views.length], [0, true, registered - 2], 'the layout stays, what was in it (and inside that) is forgotten');
    assert.equal(T.dashboards.clearDashboard('Live'), 3);
    assert.deepEqual([live.getView().views.length, live.isAuto], [0, true]);
    assert.equal(Object.keys(T.datastore.telemetries).length, 4, 'data and telemetries are not concerned');
    T.parseDataText('d,pair:3\n3D|ball:S:sphere');
    T.__timers.run();
    assert.deepEqual(live.getView().views.map((v) => v.type + ':' + v.telemetryIdOrNameList.length), ['teleplot-chart:1', 'teleplot-3d:1'], 'new telemetries get new views');
    assert.equal(T.dashboards.clearDashboard('Nope'), 0);
});

test('auto dashboard: a telemetry described before its data (range, thresholds) is displayed when its data comes: a number with a whole range as a gauge; thresholds do not change its view', () => {
    const T = loadTeleplot();
    T.dashboards.enableAutoDashboard('Live');
    T.parseDataText({ data: 'ATTR|battery|min=9|max=12.6\nTH|battery:low<10.5\nTH|mode.limits:x<1', timestamp: 0 });
    T.__timers.run();
    assert.equal(T.dashboards.getDashboard('Live'), undefined, 'nothing to display yet');
    T.parseDataText({ data: 'battery:11.4\nstate:on|t\nTH|state:odd<1', timestamp: 1000 });
    T.__timers.run();
    const views = T.dashboards.getDashboard('Live').getView().views.map((v) => v.type.replace('teleplot-', '') + ':' + v.telemetryIdOrNameList.length);
    assert.deepEqual(views, ['current-value:1', 'current-value:1'], 'battery is expected between two values: its value with a bar');
    assert.equal(T.view.suggestViewType('battery'), 'values');
    assert.equal(T.view.suggestViewType('state'), 'values');
    assert.equal(T.view.suggestViewType('mode.limits'), 'chart', 'limits are about numbers');
    // Sent the other way round, or again later: nothing moves
    T.parseDataText({ data: 'ATTR|battery|min=8\nbattery:11.3', timestamp: 2000 });
    T.__timers.run();
    assert.equal(T.dashboards.getDashboard('Live').getView().views.length, 2);
    T.parseDataText({ data: 'ATTR|load|max=100\nload:40\nTH|temp:hot>70\ntemp:20\nATTR|level|min=0|max=1\nlevel:0.3', timestamp: 3000 });
    assert.deepEqual(['load', 'temp', 'level'].map(T.view.suggestViewType), ['chart', 'chart', 'values']);
});

test('auto dashboard: a stack gets a timeline; stacks without label share one, a label gives its own', () => {
    const T = loadTeleplot();
    T.dashboards.enableAutoDashboard('Live');
    T.parseDataText({ data: 'main:loop/plan|stack\nworker:job/parse|stack\nstate:on|t\nnav:started|log\ncam,vision:frame/expose|stack\nfps,vision:5', timestamp: 1000 });
    T.__timers.run();
    const views = T.dashboards.getDashboard('Live').getView().views;
    const names = (view) => Array.from(view.telemetryIdOrNameList).map((id) => T.datastore.getTelemetry(id).getAttribute(T.protocol.TELEM_ATTR_NAME));
    assert.deepEqual(views.map((v) => v.type.replace('teleplot-', '') + ':' + (v.getOption('title') || '') + ':' + names(v).join(',')),
        ['timeline::main,worker', 'current-value::state', 'log::nav', 'timeline:vision:cam', 'chart:vision:fps']);
    views[0].update();
    assert.deepEqual(views[0].lanes.map((l) => [l.name, l.kind, l.rows.length]), [['main', 'stack', 2], ['worker', 'stack', 2]]);
    // One that comes later joins the timeline of the others
    T.parseDataText({ data: 'late:a/b/c|stack', timestamp: 2000 });
    T.__timers.run();
    assert.deepEqual(names(T.dashboards.getDashboard('Live').getView().views[0]), ['main', 'worker', 'late']);
    assert.equal(T.dashboards.getDashboard('Live').getView().views.length, 5);
    // A stack of a group goes to the timeline of a view that follows the group
    T.parseDataText('DASH|Robot/Tasks:timeline|follow=tasks');
    T.parseDataText({ data: 'job,tasks:a/b|stack', timestamp: 3000 });
    T.__timers.run();
    assert.deepEqual(names(T.dashboards.getDashboard('Robot').getView().views[0]), ['job']);
});

test('a file that holds the automatic dashboard, opened in a fresh page: each telemetry is shown once', () => {
    const T = loadTeleplot();
    T.dashboards.enableAutoDashboard('Live');
    T.parseDataText('3D|pawn:1000:S:cube:P:1:0:0\nspeed:1000:4.5\nspeed:2000:5');
    T.__timers.run();
    const views = (U) => U.dashboards.getDashboard('Live').getView().views.map((v) => v.type.replace('teleplot-', ''));
    assert.deepEqual(views(T), ['3d', 'chart']);
    for (const format of ['text', 'binary']) {
        const out = format === 'text' ? T.files.exportText() : T.files.exportBinary();
        const U = loadTeleplot();
        U.dashboards.enableAutoDashboard('Live');
        U.files.importData(Buffer.concat(out.parts.map((p) => Buffer.from(p))));
        U.__timers.run();
        assert.deepEqual(views(U), ['3d', 'chart'], format + ': not twice');
    }
});
