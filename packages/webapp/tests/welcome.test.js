// components/welcome.js: the ways to use Teleplot (where the page runs, the same facts for each way)
const fs = require('node:fs');
const path = require('node:path');
const test = require('../../teleplot-js/tests/helpers/mini-test');
const assert = require('node:assert/strict');

const code = fs.readFileSync(path.join(__dirname, '..', 'components', 'welcome.js'), 'utf8');
const W = new Function(code + '\nreturn { WELCOME_WAYS, WELCOME_WAY_ICONS, WELCOME_FACT_ICONS, WELCOME_PLACE_ICONS, welcomeWhere, welcomeHere, welcomePathSvg };')();

test('welcome: where the page runs, and what the card of the way in use says', () => {
    const browser = { name: '', target: { host: '127.0.0.1', port: 47269, online: false } };
    assert.equal(W.welcomeWhere({ name: 'VS Code', target: browser.target }), 'vscode');
    assert.equal(W.welcomeWhere({ name: '', target: { host: 'teleplot.fr', port: 23456, online: true } }), 'online');
    assert.equal(W.welcomeWhere(browser), 'self', 'a page without a server (a file)');
    assert.equal(W.welcomeWhere(browser, { writes: false, nextRetryAt: 0 }), '', 'its server has not answered yet: nothing marked');
    assert.equal(W.welcomeWhere(browser, { writes: true }), 'self');
    assert.equal(W.welcomeWhere(browser, { writes: false, nextRetryAt: 123 }), 'self', 'its server does not answer');
    assert.equal(W.welcomeHere('online', { target: { host: 'teleplot.fr', port: 23456 } }), 'Your address: teleplot.fr:23456');
    assert.equal(W.welcomeHere('self', browser, { host: '192.168.1.10:8080' }), 'Served by 192.168.1.10:8080');
    assert.equal(W.welcomeHere('vscode', browser), 'This window');
});

test('welcome: the three ways have the same facts, an icon and a link', () => {
    assert.deepEqual(W.WELCOME_WAYS.map((w) => w.id), ['online', 'vscode', 'self']);
    const facts = (w) => w.facts.map((f) => f[0]);
    for (const way of W.WELCOME_WAYS) {
        assert.deepEqual(facts(way), facts(W.WELCOME_WAYS[0]), way.id);
        assert.ok(W.WELCOME_WAY_ICONS[way.id], way.id);
        assert.match(way.link, /^https:\/\//);
    }
});
