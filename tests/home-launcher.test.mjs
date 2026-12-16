import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HomeLauncher } from '../web/core/home-launcher.js';

function element() {
  const classes = new Set();
  return {
    classList: {
      contains: name => classes.has(name),
      toggle: (name, value) => value ? classes.add(name) : classes.delete(name),
    },
    setAttribute(name, value) { this[name] = value; },
  };
}

function setup({ readRecents, hasProject = () => true }) {
  const home = element(), editor = element(), toolbar = element();
  const homeButton = element(), editorButton = element(), recentList = element();
  const calls = [];
  const launcher = new HomeLauncher({
    home, editor, toolbar, homeButton, editorButton, recentList, hasProject, readRecents,
    renderRecents(list, entries, open) { list.entries = entries; list.open = open; },
    openRecent: entry => calls.push(['open', entry]),
    focusEditor: () => calls.push(['focus']),
    focusHome: () => calls.push(['home focus']),
    notify: message => calls.push(['error', message]),
  });
  return { launcher, home, editor, toolbar, homeButton, editorButton, recentList, calls };
}

test('Home can show recents and keep the editor closed before any project opens', async () => {
  const entry = { name: 'Article', main: 'main.tex', path: 'project/main.tex' };
  const app = setup({ readRecents: async () => [entry], hasProject: () => false });
  await app.launcher.show();
  assert.equal(app.home.classList.contains('hidden'), false);
  assert.equal(app.editor.classList.contains('home-parked'), true);
  assert.equal(app.editor.inert, true);
  assert.equal(app.toolbar.classList.contains('hidden'), true);
  assert.equal(app.homeButton['aria-pressed'], 'true');
  assert.equal(app.editorButton.disabled, true);
  assert.equal(app.editorButton.classList.contains('hidden'), true);
  app.editorButton.onclick();
  assert.deepEqual(app.calls, []);
  await app.recentList.open(entry);
  assert.deepEqual(app.calls, [['open', entry]]);
});

test('a Home request resolves only while the same Home view is current', async () => {
  let finish;
  const app = setup({ readRecents: () => new Promise(resolve => { finish = resolve; }) });
  const late = app.launcher.show();
  app.editorButton.onclick();
  finish([{ name: 'Old project' }]);
  await late;
  assert.equal(app.editor.classList.contains('home-parked'), false);
  assert.equal(app.editor.inert, false);
  assert.equal(app.home.classList.contains('hidden'), true);
  assert.equal(app.editorButton['aria-pressed'], 'true');
  assert.equal(app.recentList.entries, undefined);
  assert.deepEqual(app.calls, [['focus']]);
});

test('only the current recent-project request can publish an error', async () => {
  const requests = [];
  const app = setup({
    readRecents: () => new Promise((_, reject) => requests.push(reject)),
  });
  const old = app.launcher.show();
  const current = app.launcher.show();
  requests[0](new Error('Old error'));
  await old;
  assert.deepEqual(app.calls, []);
  requests[1](new Error('Recent files could not be read'));
  await current;
  assert.deepEqual(app.calls, [['error', 'Recent files could not be read']]);
  assert.equal(app.recentList.textContent, 'Recent projects are unavailable.');
});

test('the Home control moves focus before the recent projects finish loading', async () => {
  let resolveRecents;
  const app = setup({ readRecents: () => new Promise(resolve => { resolveRecents = resolve; }) });
  const pending = app.homeButton.onclick();
  assert.equal(app.editor.inert, true);
  assert.deepEqual(app.calls, [['home focus']]);
  resolveRecents([]);
  await pending;
  assert.deepEqual(app.recentList.entries, []);
});

test('a new tab parks the editor and closes back to its unchanged project or Home', async () => {
  for (const hasProject of [true, false]) {
    const app = setup({readRecents: async () => [], hasProject: () => hasProject});
    if (hasProject) app.launcher.showEditor();
    await app.launcher.openTab();
    assert.equal(app.launcher.newTab, true);
    assert.equal(app.editor.inert, true);
    assert.equal(app.homeButton['aria-pressed'], 'false');
    assert.equal(app.launcher.closeTab(), true);
    assert.equal(app.launcher.newTab, false);
    assert.equal(app.editor.inert, !hasProject);
    assert.equal(app.launcher.closeTab(), false);
  }
});
