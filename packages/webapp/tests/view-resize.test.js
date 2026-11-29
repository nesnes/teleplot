// components/view-resize.js: what dragging an edge of a view does (the DOM part is checked in a browser)
const fs = require('node:fs');
const path = require('node:path');
const test = require('../../teleplot-js/tests/helpers/mini-test');
const assert = require('node:assert/strict');
const { loadTeleplot } = require('../../teleplot-js/tests/helpers/load');

const editorCode = fs.readFileSync(path.join(__dirname, '..', 'components', 'dashboard-editor.js'), 'utf8');
const code = fs.readFileSync(path.join(__dirname, '..', 'components', 'view-resize.js'), 'utf8');

// Dashboard: root column [ grid (4 columns) [A w2, B w1, C w1, D w4], row [E w2, column [F, G] w1, stack [H] w1] ]
function setup() {
    const T = loadTeleplot();
    globalThis.Vue = T.Vue;
    const editor = new Function(editorCode + '\nreturn initDashboardEditor;')()(T);
    const R = new Function(code + '\nreturn initViewResize;')()(T, editor);
    const layout = (type) => { const l = new T.view.ViewLayout('', 'g'); l.layout.type = type; return l; };
    const view = (w, h = 4) => { const v = new T.view.ViewLog('', [], 'g'); v.setSize(w, h); return v; };
    const root = layout('column'), grid = layout('grid'), row = layout('row'), column = layout('column'), stack = new T.view.ViewStack('', 'g');
    grid.grid.columns = 4;
    const [A, B, C, D, E, F, G, H] = [view(2), view(1), view(1), view(4), view(2), view(1), view(1), view(1)];
    root.addView(grid); root.addView(row);
    grid.addView(A); grid.addView(B); grid.addView(C); grid.addView(D);
    row.addView(E); row.addView(column); row.addView(stack);
    column.setSize(1); stack.setSize(1);
    column.addView(F); column.addView(G); stack.addView(H);
    T.view.addView(root);
    editor.setRoot(root);
    return { T, editor, R, root, grid, row, column, stack, A, B, C, D, E, F, G, H };
}
const ids = (views) => views.map((v) => v.id);

test('lines of a grid: views flow, a span that does not fit starts a line, spans are capped to the columns', () => {
    const { R, grid, A, B, C, D } = setup();
    assert.deepEqual(R.gridLines(grid).map(ids), [ids([A, B, C]), ids([D])]);
    A.setSize(3);
    assert.deepEqual(R.gridLines(grid).map(ids), [ids([A, B]), ids([C]), ids([D])]);
    grid.grid.columns = 2; D.setSize(9);
    assert.deepEqual(R.gridLines(grid).map(ids), [ids([A]), ids([B, C]), ids([D])]);
});

test('in a grid: the right edge is columns, the bottom edge is the height of the whole line', () => {
    const { R, grid, A, B, C } = setup();
    assert.deepEqual(R.plan(A, 'x'), { kind: 'columns', view: A, grid });
    const y = R.plan(A, 'y');
    assert.equal(y.kind, 'height');
    assert.deepEqual(ids(y.views), ids([A, B, C]));
    assert.equal(R.setHeight(y.views, 9), true);
    assert.deepEqual([A, B, C].map((v) => v.layout.height), [9, 9, 9]);
    assert.equal(R.setHeight(y.views, 9), false, 'nothing changed');
    R.setHeight(y.views, 99);
    assert.equal(A.layout.height, 99, 'no limit: a view can fill the screen');
    assert.equal(R.describe(R.plan(A, 'x')), '2 col');
    assert.equal(R.describe(y), 'h 99');
});

test('in a row: the right edge is the line with the next view, the last one resizes its layout; the bottom edge is the row', () => {
    const { R, root, row, E, stack, H } = setup();
    assert.deepEqual(R.plan(E, 'x'), { kind: 'split', container: row, index: 0, axis: 'x' });
    assert.deepEqual(ids(R.plan(E, 'y').views), ids(row.views));
    assert.equal(R.sized(H).id, stack.id, 'a view of a stack is sized through its stack');
    assert.equal(R.plan(R.sized(H), 'x'), undefined, 'the last of a row in the root column: no right edge to move');
    const y = R.plan(R.sized(H), 'y');
    assert.equal(y.view.id, stack.id);
    assert.ok(root);
});

test('in a column: the bottom edge is the view alone, or the line with the next view when the column shares out its height', () => {
    const { R, row, column, F, G } = setup();
    assert.deepEqual(R.plan(F, 'y'), { kind: 'height', view: F, views: [F] });
    const stretched = (c) => c.id === column.id;
    assert.deepEqual(R.plan(F, 'y', stretched), { kind: 'split', container: column, index: 0, axis: 'y' });
    const y = R.plan(G, 'y', stretched);
    assert.equal(y.kind, 'height', 'the last view: the edge of its column, which is in a row');
    assert.equal(y.view.id, column.id);
    assert.deepEqual(ids(y.views), ids(row.views));
    assert.deepEqual(R.plan(F, 'x'), { kind: 'split', container: row, index: 1, axis: 'x' }, 'its right edge is the edge of its column');
});

test('a splitter shares out the total of the two weights, one decimal, never below the smallest weight', () => {
    const { R, editor, row, E, column, stack } = setup();
    assert.equal(R.split(row, 0, 0.8), true);
    assert.deepEqual([E.layout.width, column.layout.width, stack.layout.width], [2.4, 0.6, 1]);
    assert.equal(R.split(row, 0, 0.8), false, 'nothing changed');
    R.split(row, 0, 1);
    assert.deepEqual([E.layout.width, column.layout.width], [2.9, editor.WEIGHT_MIN]);
    assert.equal(R.describe({ kind: 'split', container: row, index: 0 }), '2.9 | 0.1');
    assert.equal(R.split(row, 2, 0.5), false, 'no view after the last one');
});

test('Esc puts every size back', () => {
    const { R, row, grid, A, E, column } = setup();
    const sizes = R.snapshot();
    R.split(row, 0, 0.9); R.setHeight(R.gridLines(grid)[0], 10);
    R.restore(sizes);
    assert.deepEqual([A.layout.height, E.layout.width, column.layout.width], [4, 2, 1]);
});

test('the line between two views of a column: their weights when the column shares out its height, else the height of the one above', () => {
    const { R, root, grid, row, column, F } = setup();
    assert.deepEqual(R.linePlan(root, 0, 'y'), { kind: 'height', view: grid, views: [grid] }, 'the root column is as tall as its content');
    assert.deepEqual(R.linePlan(column, 0, 'y', (c) => c.id === column.id), { kind: 'split', container: column, index: 0, axis: 'y' });
    assert.deepEqual(R.linePlan(column, 0, 'y'), { kind: 'height', view: F, views: [F] });
    assert.deepEqual(R.linePlan(row, 0, 'x'), { kind: 'split', container: row, index: 0, axis: 'x' }, 'a row: always its weights');
});

test('a column gets its height from outside only from a row or grid that stretches what it holds', () => {
    const { R, root, row, column } = setup();
    assert.equal(R.stretchedBy(root), false, 'the main column: as tall as its content');
    assert.equal(R.stretchedBy(column), false, 'a row aligned at the start');
    row.layout.align = 'stretch';
    assert.equal(R.stretchedBy(column), true);
});

test('a line moved in a column lowers the minimum height that is in its way, and gives it back as the line goes back', () => {
    const { R, column, F, G } = setup();
    F.setSize(3, 7); G.setSize(2, 2);
    assert.equal(R.giveWay(column, 0, [200, 300], 48, [7, 2]), true);
    assert.deepEqual([F.layout.height, G.layout.height], [4, 2], '7 steps of 48 px do not fit in 200 px: 4 do');
    R.giveWay(column, 0, [500, 60], 48, [7, 2]);
    assert.deepEqual([F.layout.height, G.layout.height], [7, 1], 'back to 7 at most, the other one gives way');
    assert.equal(R.giveWay(column, 0, [500, 60], 48, [7, 2]), false, 'nothing changed');
});
