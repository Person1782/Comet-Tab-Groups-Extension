const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness } = require('./chrome-harness');

const activeGroup = { id: 10, title: 'Research', color: 'blue', collapsed: false, windowId: 1 };
const activeTab = { id: 1, groupId: 10, windowId: 1, title: 'Article', url: 'https://example.com/article' };

// A failed archive write must remain retryable after the removal callback ends.
test('a transient archive write failure recovers on later browser activity without restarting the worker', async () => {
  const harness = await createHarness({ groups: [activeGroup], tabs: [activeTab] }).start();
  harness.failNext('storage.local.set', (values) => Boolean(values.savedTabGroups?.length));
  await harness.chrome.tabs.remove(1);
  await harness.flush();
  await harness.chrome.tabs.create({ windowId: 1, url: 'https://example.com/unrelated' });
  await harness.flush();
  assert.deepEqual(harness.local.savedTabGroups.map((group) => group.tabs.map((tab) => tab.url)),
    [['https://example.com/article']]);
  assert.deepEqual(harness.local.tabGroupSnapshots, {});
});

for (const failedAPI of ['storage.local.get', 'tabGroups.query', 'tabs.query']) {
  test(`a transient ${failedAPI} failure during group removal recovers on later activity`, async () => {
    const harness = await createHarness({ groups: [activeGroup], tabs: [activeTab] }).start();
    harness.failNext(failedAPI);
    await harness.chrome.tabs.remove(1);
    await harness.flush();
    await harness.chrome.tabs.create({ windowId: 1, url: 'https://example.com/unrelated' });
    await harness.flush();
    assert.deepEqual(harness.local.savedTabGroups.map((group) => group.tabs.map((tab) => tab.url)),
      [['https://example.com/article']]);
    assert.deepEqual(harness.local.tabGroupSnapshots, {});
  });
}

test('existing archives stay readable when startup snapshot persistence fails', async () => {
  const source = { id: 'saved', title: 'Saved', color: 'blue', collapsed: false,
    tabs: [{ title: 'Saved', url: 'https://example.com/saved' }] };
  const storage = {
    savedTabGroups: [source], savedTabCollections: [],
    tabGroupSnapshots: {}, activeCollectionGroups: {}
  };
  const harness = createHarness({ storage, groups: [activeGroup], tabs: [activeTab] });
  // Simulate a full local-storage quota: extending snapshots fails consistently.
  // Reading and reducing the archive must still be possible to recover.
  const set = harness.chrome.storage.local.set;
  harness.chrome.storage.local.set = async (values) => {
    if (Object.keys(values.tabGroupSnapshots ?? {}).length) throw new Error('QUOTA_BYTES quota exceeded');
    return set(values);
  };
  await harness.start();
  const response = await harness.command('getState');
  assert.equal(response.ok, true, response.error);
  assert.deepEqual(response.result.savedGroups.map((group) => group.id), ['saved']);
  const removed = await harness.command('deleteSavedGroup', { groupId: 'saved' });
  assert.equal(removed.ok, true, removed.error);
  assert.deepEqual(harness.local.savedTabGroups, []);
});

test('slow window closure preserves every group tab after the removal debounce expires', async () => {
  const secondTab = { ...activeTab, id: 2, index: 1, url: 'https://example.com/second' };
  const harness = await createHarness({ groups: [activeGroup], tabs: [activeTab, secondTab] }).start();
  harness.liveTabs.delete(1);
  harness.chrome.tabs.onRemoved.emit(1, { windowId: 1, isWindowClosing: true });
  await harness.flush();
  harness.liveTabs.delete(2);
  harness.liveGroups.delete(10);
  harness.chrome.tabs.onRemoved.emit(2, { windowId: 1, isWindowClosing: true });
  harness.chrome.tabGroups.onRemoved.emit(activeGroup);
  harness.chrome.windows.onRemoved.emit(1);
  await harness.flush();
  assert.deepEqual(harness.local.savedTabGroups.map((group) => group.tabs.map((tab) => tab.url)),
    [['https://example.com/article', 'https://example.com/second']]);
});

test('tab replacement follows the replacement ID and latest URL through later group closure', async () => {
  const harness = await createHarness({ groups: [activeGroup], tabs: [activeTab] }).start();
  harness.liveTabs.delete(1);
  harness.liveTabs.set(2, { ...activeTab, id: 2, index: 0, url: 'https://example.com/replacement' });
  harness.chrome.tabs.onReplaced.emit(2, 1);
  await harness.flush();
  await harness.chrome.tabs.remove(2);
  await harness.flush();
  assert.deepEqual(harness.local.savedTabGroups.map((group) => group.tabs.map((tab) => tab.url)),
    [['https://example.com/replacement']]);
});

test('a whole linked group moved between windows retains its collection identity', async () => {
  const source = { id: 'entry', title: 'Research', color: 'blue', collapsed: false,
    tabs: [{ title: 'Article', url: 'https://example.com/article' }] };
  const harness = await createHarness({ storage: { savedTabCollections: [
    { id: 'collection', title: 'Research', groups: [source] }
  ] } }).start();
  const opened = await harness.command('openCollectionGroup', { windowId: 1, collectionId: 'collection', groupId: 'entry' });
  assert.equal(opened.ok, true, opened.error);
  const oldId = opened.result.groupId;
  const oldGroup = harness.liveGroups.get(oldId);
  const [tab] = harness.liveTabs.values();
  const movedGroup = { ...oldGroup, id: 999, windowId: 2 };
  harness.liveGroups.delete(oldId);
  harness.liveGroups.set(999, movedGroup);
  Object.assign(tab, { groupId: 999, windowId: 2 });
  harness.chrome.tabs.onDetached.emit(tab.id, { oldWindowId: 1, oldPosition: 0 });
  harness.chrome.tabGroups.onRemoved.emit(oldGroup);
  harness.chrome.tabGroups.onCreated.emit(movedGroup);
  harness.chrome.tabs.onAttached.emit(tab.id, { newWindowId: 2, newPosition: 0 });
  await harness.flush();
  assert.equal(harness.local.activeCollectionGroups[999].groupId, 'entry');
  assert.equal(harness.local.activeCollectionGroups[oldId], undefined);
  await harness.chrome.tabs.update(tab.id, { url: 'https://example.com/moved-edit' });
  await harness.flush();
  await harness.chrome.tabs.remove(tab.id);
  await harness.flush();
  assert.deepEqual(harness.local.savedTabGroups, []);
  assert.equal(harness.local.savedTabCollections[0].groups[0].tabs[0].url, 'https://example.com/moved-edit');
});

test('rollback removes its untouched tabs when Chrome canonicalizes the requested URL', async () => {
  const source = { id: 'entry', title: 'Research', color: 'blue', collapsed: false,
    tabs: [{ title: 'Article', url: 'https://example.com' }] };
  const harness = await createHarness({ storage: { savedTabGroups: [source] } }).start();
  const create = harness.chrome.tabs.create;
  harness.chrome.tabs.create = async (options) => create({ ...options, url: new URL(options.url).href });
  harness.failNext('tabGroups.update');
  const response = await harness.command('restoreGroup', { windowId: 1, groupId: 'entry' });
  assert.equal(response.ok, false);
  assert.equal(harness.liveTabs.size, 0, 'canonicalization must not be mistaken for user navigation');
  assert.deepEqual(harness.local.savedTabGroups.map((group) => group.id), ['entry']);
});

test('a group removal queued during initialization failure stays recoverable', async () => {
  const harness = createHarness({ groups: [activeGroup], tabs: [activeTab], storage: {
    savedTabGroups: [], savedTabCollections: [], activeCollectionGroups: {},
    tabGroupSnapshots: { 10: {
      ...activeGroup, sessionId: 'test-session', tabs: [{ ...activeTab, index: 0 }]
    } }
  } });
  harness.failNext('storage.local.get');
  harness.failNext('storage.local.get');
  await harness.chrome.tabs.remove(1);
  await harness.flush();
  await harness.chrome.tabs.create({ windowId: 1, url: 'https://example.com/recovery' });
  await harness.flush();
  const response = await harness.command('getState');
  assert.equal(response.ok, true, response.error);
  assert.deepEqual(response.result.savedGroups.map((group) => group.tabs.map((tab) => tab.url)),
    [['https://example.com/article']]);
});

test('a failed removal debounce does not preserve an individually closed tab forever', async () => {
  const secondTab = { ...activeTab, id: 2, index: 1, url: 'https://example.com/second' };
  const harness = await createHarness({ groups: [activeGroup], tabs: [activeTab, secondTab] }).start();
  harness.failNext('tabs.query');
  await harness.chrome.tabs.remove(1);
  await harness.flush();
  await harness.chrome.tabs.update(2, { title: 'Later activity' });
  await harness.flush();
  await harness.chrome.tabs.remove(2);
  await harness.flush();
  assert.deepEqual(harness.local.savedTabGroups.map((group) => group.tabs.map((tab) => tab.url)),
    [['https://example.com/second']]);
});
