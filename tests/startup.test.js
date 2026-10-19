const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness } = require('./chrome-harness');

const saved = {
  id: 'saved', title: 'Saved before failure', color: 'blue', collapsed: false,
  tabs: [{ title: 'Example', url: 'https://example.com/' }]
};

for (const [name, remove] of [
  ['tabGroups namespace', (chrome) => { delete chrome.tabGroups; }],
  ['session storage', (chrome) => { delete chrome.storage.session; }],
  ['group removal event', (chrome) => { delete chrome.tabGroups.onRemoved; }],
  ['tabs.group method', (chrome) => { delete chrome.tabs.group; }]
]) {
  test(`missing ${name} keeps the worker reachable and the archive readable`, async () => {
    const harness = await createHarness({
      storage: { savedTabGroups: [saved] }, configureChrome: remove
    }).start();
    const response = await harness.command('getState');
    assert.equal(response.ok, true, response.error);
    assert.equal(response.result.savedGroups[0].id, saved.id);
    assert.match(response.result.warning, /Update to Chrome 114/);
    const restore = await harness.command('restoreGroup', { windowId: 1, groupId: saved.id });
    assert.equal(restore.ok, false);
    assert.match(restore.error, /Update to Chrome 114/);
    assert.equal(harness.liveTabs.size, 0);
    assert.deepEqual(harness.local, { savedTabGroups: [saved] });
  });
}

for (const [name, configureChrome] of [
  ['missing API', (chrome) => { delete chrome.sidePanel; }],
  ['synchronous exception', (chrome) => {
    chrome.sidePanel.setPanelBehavior = () => { throw new Error('Panel unavailable'); };
  }],
  ['rejected promise', (chrome) => {
    chrome.sidePanel.setPanelBehavior = async () => { throw new Error('Panel unavailable'); };
  }],
  ['callback-only implementation', (chrome) => {
    chrome.sidePanel.setPanelBehavior = () => undefined;
  }]
]) {
  test(`side-panel configuration ${name} does not prevent archiving or commands`, async () => {
    const harness = await createHarness({ storage: { savedTabGroups: [saved] }, configureChrome }).start();
    harness.chrome.runtime.onInstalled.emit({ reason: 'update' });
    harness.chrome.runtime.onStartup.emit();
    await harness.flush();
    const response = await harness.command('getState');
    assert.equal(response.ok, true, response.error);
    assert.equal(response.result.warning, '');
    const restore = await harness.command('restoreGroup', { windowId: 1, groupId: saved.id });
    assert.equal(restore.ok, true, restore.error);
    assert.equal(harness.liveTabs.size, 1);
  });
}

test('a worker restart configures the toolbar without startup/install events', async () => {
  const harness = await createHarness().start();
  assert.ok(harness.calls.some((call) => call.name === 'sidePanel.setPanelBehavior' &&
    call.args[0].openPanelOnActionClick === true));
  assert.equal((await harness.command('getState')).ok, true);
});

test('transient session startup failure recovers on the next command', async () => {
  let failed = false;
  const harness = await createHarness({
    storage: { savedTabGroups: [saved] },
    configureChrome(chrome) {
      const get = chrome.storage.session.get;
      chrome.storage.session.get = async (...args) => {
        if (!failed) { failed = true; throw new Error('Session storage temporarily unavailable'); }
        return get(...args);
      };
    }
  }).start();
  const response = await harness.command('getState');
  assert.equal(response.ok, true, response.error);
  assert.equal(response.result.warning, '');
  assert.equal(response.result.savedGroups[0].id, saved.id);
});

test('unknown and foreign messages cannot mutate the archive or break subsequent commands', async () => {
  const harness = await createHarness({ storage: { savedTabGroups: [saved] } }).start();
  const [listener] = harness.chrome.runtime.onMessage.listeners;
  let replies = 0;
  assert.equal(listener(null, { id: harness.chrome.runtime.id }, () => replies++), false);
  assert.equal(listener({ type: 'tab-archive', action: 'deleteSavedGroup', groupId: saved.id },
    { id: 'unrelated-extension' }, () => replies++), false);
  assert.equal(replies, 0);
  const unknown = await harness.command('nonexistent-command');
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /Unknown archive command/);
  const state = await harness.command('getState');
  assert.equal(state.ok, true, state.error);
  assert.equal(state.result.savedGroups[0].id, saved.id);
});
