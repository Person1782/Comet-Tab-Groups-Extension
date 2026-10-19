const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness } = require('./chrome-harness');

const url = (name) => `https://example.com/${name}`;
const saved = (id, names = [id]) => ({
  id, title: `Saved ${id}`, color: 'purple', collapsed: true,
  tabs: names.map((name) => ({ title: name, url: url(name) })), savedAt: 1
});
const collection = (groups = [saved('entry', ['one', 'two'])]) => ({
  id: 'collection', title: 'Research', groups, savedAt: 1
});
const group = (id, options = {}) => ({ id, title: `Open ${id}`, color: 'blue', collapsed: false, windowId: 1, ...options });
const tab = (id, groupId, name, options = {}) => ({ id, groupId, title: name, url: url(name), windowId: 1, ...options });
const savedGroups = (harness) => harness.local.savedTabGroups ?? [];
const collections = (harness) => harness.local.savedTabCollections ?? [];
const tabURLs = (savedGroup) => savedGroup.tabs.map((item) => item.url);

test('saving a collection captures pending URLs and only closes selected tabs in its window after persisting', async () => {
  const harness = await createHarness({
    groups: [group(10), group(20), group(30, { windowId: 2 })],
    tabs: [
      tab(1, 10, 'old', { index: 1, pendingUrl: url('loading') }),
      tab(2, 10, 'first', { index: 0 }),
      tab(3, 20, 'untouched'),
      tab(4, 30, 'other-window', { windowId: 2 })
    ]
  }).start();

  const response = await harness.command('saveCollection', { windowId: 1, name: 'Work', selectedKeys: ['open-10'] });
  assert.equal(response.ok, true, response.error);
  assert.equal(collections(harness).length, 1);
  assert.equal(collections(harness)[0].title, 'Work');
  assert.deepEqual(tabURLs(collections(harness)[0].groups[0]), [url('first'), url('loading')]);
  assert.deepEqual([...harness.liveTabs.keys()], [3, 4]);
  assert.equal(savedGroups(harness).length, 0, 'intentional save-and-close must not archive a duplicate');
  const persistenceIndex = harness.calls.findIndex((call) => call.name === 'storage.local.set' && call.args[0].savedTabCollections?.length);
  const removalIndex = harness.calls.findIndex((call) => call.name === 'tabs.remove');
  assert.ok(persistenceIndex >= 0 && removalIndex > persistenceIndex);
});

test('a failed save leaves open tabs and saved source groups intact', async () => {
  const harness = await createHarness({
    groups: [group(10)], tabs: [tab(1, 10, 'live')], storage: { savedTabGroups: [saved('stored')] }
  }).start();
  harness.failNext('storage.local.set', (values) => values.savedTabCollections?.length > 0);

  const response = await harness.command('saveCollection', {
    windowId: 1, name: 'Work', selectedKeys: ['open-10', 'saved-stored']
  });
  assert.equal(response.ok, false);
  assert.deepEqual([...harness.liveTabs.keys()], [1]);
  assert.deepEqual(savedGroups(harness).map((item) => item.id), ['stored']);
  assert.equal(collections(harness).length, 0);
  assert.equal(harness.calls.some((call) => call.name === 'tabs.remove'), false);
});

test('a group in another window and a stale selection cannot be saved or closed', async () => {
  const harness = await createHarness({
    groups: [group(20, { windowId: 2 })], tabs: [tab(1, 20, 'other-window', { windowId: 2 })]
  }).start();
  for (const selectedKeys of [['open-20'], ['open-999']]) {
    const response = await harness.command('saveCollection', { windowId: 1, name: 'Work', selectedKeys });
    assert.equal(response.ok, false);
  }
  assert.deepEqual([...harness.liveTabs.keys()], [1]);
  assert.equal(collections(harness).length, 0);
});

test('concurrent saves preserve both collections and consume each saved source once', async () => {
  const harness = await createHarness({ storage: { savedTabGroups: [saved('a'), saved('b')] } }).start();
  const responses = await Promise.all([
    harness.command('saveCollection', { windowId: 1, name: 'A', selectedKeys: ['saved-a'] }),
    harness.command('saveCollection', { windowId: 1, name: 'B', selectedKeys: ['saved-b'] })
  ]);
  for (const response of responses) assert.equal(response.ok, true, response.error);
  assert.deepEqual(collections(harness).map((item) => item.title).sort(), ['A', 'B']);
  assert.deepEqual(savedGroups(harness), []);
});

test('archiving a closed group while saving a collection preserves both writes', async () => {
  const harness = await createHarness({
    groups: [group(10), group(20)], tabs: [tab(1, 10, 'archived'), tab(2, 20, 'collection')]
  }).start();
  await harness.chrome.tabs.remove(1);
  const response = await harness.command('saveCollection', { windowId: 1, name: 'Work', selectedKeys: ['open-20'] });
  assert.equal(response.ok, true, response.error);
  assert.deepEqual(savedGroups(harness).map(tabURLs), [[url('archived')]]);
  assert.deepEqual(collections(harness).flatMap((item) => item.groups).map(tabURLs), [[url('collection')]]);
});

for (const failure of ['tabs.create', 'tabs.group', 'tabGroups.update', 'storage.local.set']) {
  test(`restoring rolls back newly opened tabs and retains its saved source after ${failure} fails`, async () => {
    const harness = await createHarness({ storage: { savedTabGroups: [saved('source', ['one', 'two'])] } }).start();
    let createCount = 0;
    const predicate = failure === 'tabs.create'
      ? () => ++createCount === 2
      : failure === 'storage.local.set'
        ? (values) => Array.isArray(values.savedTabGroups) && values.savedTabGroups.length === 0
        : () => true;
    harness.failNext(failure, predicate);

    const response = await harness.command('restoreGroup', { windowId: 2, groupId: 'source' });
    assert.equal(response.ok, false);
    assert.equal(harness.liveTabs.size, 0, 'partially restored tabs must be removed');
    assert.deepEqual(savedGroups(harness).map((item) => item.id), ['source']);
    assert.equal(savedGroups(harness).length, 1, 'rollback must not create another saved group');
  });
}

test('a successful restore preserves order and group settings in the requested window', async () => {
  const source = saved('source', ['first', 'second']);
  const harness = await createHarness({ storage: { savedTabGroups: [source] } }).start();
  const response = await harness.command('restoreGroup', { windowId: 2, groupId: source.id });
  assert.equal(response.ok, true, response.error);
  assert.deepEqual(savedGroups(harness), []);
  const tabs = [...harness.liveTabs.values()];
  assert.deepEqual(tabs.map((item) => item.url), [url('first'), url('second')]);
  assert.ok(tabs.every((item) => item.windowId === 2 && item.groupId !== -1));
  assert.equal(new Set(tabs.map((item) => item.groupId)).size, 1);
  const opened = [...harness.liveGroups.values()][0];
  assert.equal(opened.title, source.title);
  assert.equal(opened.color, source.color);
  assert.equal(opened.collapsed, source.collapsed);
});

for (const tabs of [
  [],
  [{ title: 'Unsafe', url: 'javascript:alert(1)' }],
  [{ title: 'Missing URL' }],
  [{ title: 'Valid', url: url('valid') }, { title: 'Unsafe', url: 'javascript:alert(1)' }]
]) {
  test(`an unrestorable saved source is retained (${JSON.stringify(tabs)})`, async () => {
    const harness = await createHarness({ storage: { savedTabGroups: [{ ...saved('source'), tabs }] } }).start();
    const response = await harness.command('restoreGroup', { windowId: 1, groupId: 'source' });
    assert.equal(response.ok, false);
    assert.ok(savedGroups(harness).some((item) => item.id === 'source'));
    assert.equal(harness.liveTabs.size, 0);
  });
}

test('restore all retains failed and unattempted entries while keeping an earlier successful restore', async () => {
  const harness = await createHarness({ storage: {
    savedTabCollections: [collection([
      saved('first', ['first']), saved('second', ['second-a', 'second-b']), saved('third', ['third'])
    ])]
  } }).start();
  harness.failNext('tabs.create', (options) => options.url === url('second-b'));
  await harness.command('restoreCollection', { windowId: 2, collectionId: 'collection' });
  assert.deepEqual([...harness.liveTabs.values()].map((item) => item.url), [url('first')]);
  assert.deepEqual(collections(harness)[0].groups.map((item) => item.id), ['second', 'third']);
  assert.deepEqual(savedGroups(harness), []);
});

test('opening the same collection group repeatedly reuses its live group and refreshes it on close', async () => {
  const harness = await createHarness({ storage: { savedTabCollections: [collection()] } }).start();
  const args = { windowId: 1, collectionId: 'collection', groupId: 'entry' };
  const first = await harness.command('openCollectionGroup', args);
  assert.equal(first.ok, true, first.error);
  const initialTabIds = [...harness.liveTabs.keys()];
  const second = await harness.command('openCollectionGroup', args);
  assert.equal(second.ok, true, second.error);
  assert.deepEqual([...harness.liveTabs.keys()], initialTabIds);
  assert.equal(harness.liveGroups.size, 1);
  const liveGroupId = [...harness.liveGroups.keys()][0];
  await harness.chrome.tabGroups.update(liveGroupId, { title: 'Edited live group', color: 'green' });
  await harness.chrome.tabs.update(initialTabIds[0], { url: url('changed'), title: 'Changed' });
  await harness.flush();
  await harness.chrome.tabs.remove(initialTabIds);
  await harness.flush();
  const stored = collections(harness)[0].groups[0];
  assert.equal(stored.title, 'Edited live group');
  assert.equal(stored.color, 'green');
  assert.deepEqual(tabURLs(stored), [url('changed'), url('two')]);
  assert.deepEqual(savedGroups(harness), []);
});

test('deleting a collection detaches its live group so closing it can be archived', async () => {
  const harness = await createHarness({ storage: { savedTabCollections: [collection()] } }).start();
  assert.equal((await harness.command('openCollectionGroup', { windowId: 1, collectionId: 'collection', groupId: 'entry' })).ok, true);
  assert.equal((await harness.command('deleteCollection', { collectionId: 'collection' })).ok, true);
  const liveIds = [...harness.liveTabs.keys()];
  assert.equal(liveIds.length, 2, 'deleting an archive must not close live tabs');
  await harness.chrome.tabs.remove(liveIds);
  await harness.flush();
  assert.deepEqual(collections(harness), []);
  assert.deepEqual(savedGroups(harness).map(tabURLs), [[url('one'), url('two')]]);
});

test('closing a group keeps its complete pre-close snapshot despite interleaved updates', async () => {
  const harness = await createHarness({
    groups: [group(10), group(20)],
    tabs: [tab(1, 10, 'first', { index: 0 }), tab(2, 10, 'second', { index: 1 }), tab(3, 20, 'other')]
  }).start();
  await harness.chrome.tabs.remove(1);
  await harness.chrome.tabGroups.update(20, { title: 'Unrelated update' });
  await harness.chrome.tabs.update(2, { title: 'Updated while closing' });
  await harness.flush({ runTimers: false });
  await harness.chrome.tabs.remove(2);
  await harness.flush();
  assert.deepEqual(savedGroups(harness).map(tabURLs), [[url('first'), url('second')]]);
});

test('ungrouping still-open tabs does not archive them as a closed group', async () => {
  const harness = await createHarness({ groups: [group(10)], tabs: [tab(1, 10, 'first'), tab(2, 10, 'second')] }).start();
  await harness.chrome.tabs.ungroup([1, 2]);
  await harness.flush();
  assert.equal(harness.liveTabs.size, 2);
  assert.deepEqual(savedGroups(harness), []);
});

test('moving the last group tab into another window does not archive a still-open tab', async () => {
  const harness = await createHarness({ groups: [group(10)], tabs: [tab(1, 10, 'moving')] }).start();
  await harness.chrome.tabs.move(1, { windowId: 2, index: 0 });
  await harness.flush();
  assert.equal(harness.liveTabs.get(1).windowId, 2);
  assert.deepEqual(savedGroups(harness), []);
});

test('tab reordering is reflected in the archived group', async () => {
  const harness = await createHarness({
    groups: [group(10)], tabs: [tab(1, 10, 'first', { index: 0 }), tab(2, 10, 'second', { index: 1 })]
  }).start();
  harness.liveTabs.get(1).index = 1;
  harness.liveTabs.get(2).index = 0;
  harness.chrome.tabs.onMoved.emit(2, { windowId: 1, fromIndex: 1, toIndex: 0 });
  await harness.flush();
  await harness.chrome.tabs.remove([1, 2]);
  await harness.flush();
  assert.deepEqual(savedGroups(harness).map(tabURLs), [[url('second'), url('first')]]);
});

test('reused numeric group IDs from an old browser session cannot overwrite a collection', async () => {
  const original = collection([saved('entry', ['previous-session'])]);
  const harness = await createHarness({
    groups: [group(10)], tabs: [tab(1, 10, 'new-session')],
    storage: {
      savedTabCollections: [original],
      activeCollectionGroups: { 10: { collectionId: 'collection', groupId: 'entry', sessionId: 'old-session' } },
      tabGroupSnapshots: { 10: { ...saved('old', ['previous-session']), sessionId: 'old-session', tabIds: [1], windowId: 1 } }
    }
  }).start();
  await harness.chrome.tabs.remove(1);
  await harness.flush();
  assert.deepEqual(tabURLs(collections(harness)[0].groups[0]), [url('previous-session')]);
  assert.deepEqual(savedGroups(harness).map(tabURLs), [[url('new-session')]]);
});

test('closing an individual tab then later closing its group excludes the earlier closed tab', async () => {
  const harness = await createHarness({
    groups: [group(10)], tabs: [tab(1, 10, 'closed-earlier'), tab(2, 10, 'remaining')]
  }).start();
  await harness.chrome.tabs.remove(1);
  await harness.flush();
  await harness.chrome.tabs.remove(2);
  await harness.flush();
  assert.deepEqual(savedGroups(harness).map(tabURLs), [[url('remaining')]]);
});

test('a service-worker restart in the same browser session retains live collection associations', async () => {
  const first = await createHarness({ storage: { savedTabCollections: [collection()] } }).start();
  assert.equal((await first.command('openCollectionGroup', { windowId: 1, collectionId: 'collection', groupId: 'entry' })).ok, true);
  const restarted = await createHarness({
    storage: first.local, session: first.session,
    tabs: [...first.liveTabs.values()], groups: [...first.liveGroups.values()]
  }).start();
  const ids = [...restarted.liveTabs.keys()];
  await restarted.chrome.tabs.update(ids[0], { url: url('after-worker-restart') });
  await restarted.flush();
  await restarted.chrome.tabs.remove(ids);
  await restarted.flush();
  assert.deepEqual(tabURLs(collections(restarted)[0].groups[0]), [url('after-worker-restart'), url('two')]);
  assert.deepEqual(savedGroups(restarted), []);
});

test('a worker restart recovers a missed group close exactly once', async () => {
  const first = await createHarness({ groups: [group(10)], tabs: [tab(1, 10, 'recover')] }).start();
  const restarted = await createHarness({ storage: first.local, session: first.session }).start();
  assert.deepEqual(savedGroups(restarted).map(tabURLs), [[url('recover')]]);
  const restartedAgain = await createHarness({ storage: restarted.local, session: restarted.session }).start();
  assert.deepEqual(savedGroups(restartedAgain).map(tabURLs), [[url('recover')]]);
});

test('a new browser session recovers old snapshots before recording reused numeric group and tab IDs', async () => {
  const first = await createHarness({ groups: [group(10)], tabs: [tab(1, 10, 'previous-session')] }).start();
  const restarted = await createHarness({
    storage: first.local, session: {}, groups: [group(10)], tabs: [tab(1, 10, 'current-session')]
  }).start();
  assert.deepEqual(savedGroups(restarted).map(tabURLs), [[url('previous-session')]]);
  assert.notEqual(restarted.session.archiveSessionId, first.session.archiveSessionId);
  await restarted.chrome.tabs.remove(1);
  await restarted.flush();
  assert.deepEqual(savedGroups(restarted).map(tabURLs), [[url('current-session')], [url('previous-session')]]);
});

test('saving the last group in a window opens a replacement tab before closing its last tabs', async () => {
  const harness = await createHarness({ groups: [group(10)], tabs: [tab(1, 10, 'last')] }).start();
  const response = await harness.command('saveCollection', { windowId: 1, name: 'Last group', selectedKeys: ['open-10'] });
  assert.equal(response.ok, true, response.error);
  const tabs = [...harness.liveTabs.values()];
  assert.equal(tabs.length, 1);
  assert.equal(tabs[0].windowId, 1);
  assert.equal(tabs[0].groupId, -1);
  assert.equal(tabs[0].url, 'chrome://newtab/');
  const createIndex = harness.calls.findIndex((call) => call.name === 'tabs.create');
  const removeIndex = harness.calls.findIndex((call) => call.name === 'tabs.remove');
  assert.ok(createIndex >= 0 && createIndex < removeIndex);
  assert.deepEqual(collections(harness).flatMap((item) => item.groups).map(tabURLs), [[url('last')]]);
});

for (const mutation of ['navigate', 'move']) {
  test(`a tab that ${mutation === 'navigate' ? 'navigates' : 'moves'} after capture is left open when saving`, async () => {
    const harness = await createHarness({ groups: [group(10)], tabs: [tab(1, 10, 'captured')] }).start();
    let changed = false;
    harness.chrome.storage.onChanged.addListener((changes, area) => {
      if (changed || area !== 'local' || !changes.savedTabCollections?.newValue?.length) return;
      changed = true;
      if (mutation === 'navigate') {
        harness.liveTabs.get(1).url = url('navigated');
        harness.chrome.tabs.onUpdated.emit(1, { url: url('navigated') }, structuredClone(harness.liveTabs.get(1)));
      } else {
        const live = harness.liveTabs.get(1);
        live.windowId = 2;
        live.groupId = -1;
        harness.chrome.tabs.onDetached.emit(1, { oldWindowId: 1, oldPosition: 0 });
        harness.chrome.tabs.onAttached.emit(1, { newWindowId: 2, newPosition: 0 });
        const removed = harness.liveGroups.get(10);
        harness.liveGroups.delete(10);
        harness.chrome.tabGroups.onRemoved.emit(structuredClone(removed));
      }
    });
    const response = await harness.command('saveCollection', { windowId: 1, name: 'Captured', selectedKeys: ['open-10'] });
    assert.equal(response.ok, true, response.error);
    assert.ok(harness.liveTabs.has(1));
    assert.ok(response.result?.warning, 'the user should be told why some tabs remain open');
    assert.deepEqual(tabURLs(collections(harness)[0].groups[0]), [url('captured')]);
    assert.equal(harness.liveTabs.get(1)[mutation === 'navigate' ? 'url' : 'windowId'], mutation === 'navigate' ? url('navigated') : 2);
  });
}

for (const openFirst of [true, false]) {
  test(`selecting both a live linked group and its saved collection entry prefers live contents (${openFirst ? 'open first' : 'collection first'})`, async () => {
    const harness = await createHarness({ storage: { savedTabCollections: [collection()] } }).start();
    assert.equal((await harness.command('openCollectionGroup', { windowId: 1, collectionId: 'collection', groupId: 'entry' })).ok, true);
    const liveId = [...harness.liveGroups.keys()][0];
    const firstTab = [...harness.liveTabs.keys()][0];
    await harness.chrome.tabs.update(firstTab, { url: url('live-update') });
    await harness.flush();
    const selectedKeys = [`open-${liveId}`, 'collection-entry'];
    if (!openFirst) selectedKeys.reverse();
    const response = await harness.command('saveCollection', { windowId: 1, name: 'Updated', collectionId: 'collection', selectedKeys });
    assert.equal(response.ok, true, response.error);
    assert.equal(collections(harness)[0].groups.length, 1);
    assert.deepEqual(tabURLs(collections(harness)[0].groups[0]), [url('live-update'), url('two')]);
  });
}

for (const malformed of [
  { savedTabGroups: { unexpected: 'object' } },
  { savedTabCollections: 'invalid' },
  { tabGroupSnapshots: [] },
  { activeCollectionGroups: [] }
]) {
  test(`malformed top-level storage is reported without being overwritten (${Object.keys(malformed)[0]})`, async () => {
    const original = { savedTabGroups: [saved('safe')], savedTabCollections: [collection()], ...malformed };
    const harness = await createHarness({ storage: original }).start();
    const response = await harness.command('saveCollection', { windowId: 1, name: 'New', selectedKeys: ['saved-safe'] });
    assert.equal(response.ok, false);
    assert.deepEqual(harness.local, original);
  });
}

test('tab navigation and group metadata updates immediately before close are retained', async () => {
  const harness = await createHarness({ groups: [group(10)], tabs: [tab(1, 10, 'old')] }).start();
  const live = harness.liveTabs.get(1);
  live.url = url('last-moment');
  live.title = 'Last moment title';
  harness.chrome.tabs.onUpdated.emit(1, { url: live.url, title: live.title }, structuredClone(live));
  const liveGroup = harness.liveGroups.get(10);
  liveGroup.title = 'Last moment group';
  liveGroup.color = 'orange';
  harness.chrome.tabGroups.onUpdated.emit(structuredClone(liveGroup));
  harness.liveTabs.delete(1);
  harness.chrome.tabs.onRemoved.emit(1, { windowId: 1, isWindowClosing: false });
  harness.liveGroups.delete(10);
  harness.chrome.tabGroups.onRemoved.emit(structuredClone(liveGroup));
  await harness.flush();
  assert.equal(savedGroups(harness).length, 1);
  assert.equal(savedGroups(harness)[0].title, 'Last moment group');
  assert.equal(savedGroups(harness)[0].color, 'orange');
  assert.deepEqual(tabURLs(savedGroups(harness)[0]), [url('last-moment')]);
  assert.equal(savedGroups(harness)[0].tabs[0].title, 'Last moment title');
});

test('a tab move immediately followed by group close retains the moved order', async () => {
  const harness = await createHarness({
    groups: [group(10)],
    tabs: [tab(1, 10, 'first', { index: 0 }), tab(2, 10, 'second', { index: 1 }), tab(3, 10, 'third', { index: 2 })]
  }).start();
  harness.liveTabs.get(1).index = 1;
  harness.liveTabs.get(2).index = 2;
  harness.liveTabs.get(3).index = 0;
  harness.chrome.tabs.onMoved.emit(3, { windowId: 1, fromIndex: 2, toIndex: 0 });
  for (const id of [1, 2, 3]) {
    harness.liveTabs.delete(id);
    harness.chrome.tabs.onRemoved.emit(id, { windowId: 1, isWindowClosing: false });
  }
  const removedGroup = harness.liveGroups.get(10);
  harness.liveGroups.delete(10);
  harness.chrome.tabGroups.onRemoved.emit(structuredClone(removedGroup));
  await harness.flush();
  assert.deepEqual(savedGroups(harness).map(tabURLs), [[url('third'), url('first'), url('second')]]);
});

test('moving part of a linked group into another linked group cannot transfer or overwrite its collection association', async () => {
  const unrelatedCollection = { id: 'other-collection', title: 'Other', groups: [saved('other-entry', ['unrelated'])] };
  const harness = await createHarness({ storage: { savedTabCollections: [collection(), unrelatedCollection] } }).start();
  assert.equal((await harness.command('openCollectionGroup', { windowId: 1, collectionId: 'collection', groupId: 'entry' })).ok, true);
  const sourceGroupId = [...harness.liveGroups.keys()][0];
  const sourceTabIds = [...harness.liveTabs.keys()];
  assert.equal((await harness.command('openCollectionGroup', {
    windowId: 1, collectionId: 'other-collection', groupId: 'other-entry'
  })).ok, true);
  const otherGroupId = [...harness.liveGroups.keys()].find((id) => id !== sourceGroupId);
  const otherTabId = [...harness.liveTabs.values()].find((item) => item.groupId === otherGroupId).id;

  // Deliver the move and final source-group closure together, before queued queries run.
  const moved = harness.liveTabs.get(sourceTabIds[0]);
  moved.groupId = otherGroupId;
  harness.chrome.tabs.onUpdated.emit(moved.id, { groupId: otherGroupId }, structuredClone(moved));
  harness.liveTabs.delete(sourceTabIds[1]);
  harness.chrome.tabs.onRemoved.emit(sourceTabIds[1], { windowId: 1, isWindowClosing: false });
  const removedGroup = harness.liveGroups.get(sourceGroupId);
  harness.liveGroups.delete(sourceGroupId);
  harness.chrome.tabGroups.onRemoved.emit(structuredClone(removedGroup));
  await harness.flush();
  assert.equal(harness.local.activeCollectionGroups[otherGroupId].collectionId, 'other-collection');
  assert.equal(harness.local.activeCollectionGroups[otherGroupId].groupId, 'other-entry');
  assert.equal(harness.local.activeCollectionGroups[sourceGroupId], undefined);
  const sourceBeforeOtherClosure = structuredClone(collections(harness).find((item) => item.id === 'collection'));
  await harness.chrome.tabs.remove([sourceTabIds[0], otherTabId]);
  await harness.flush();
  assert.deepEqual(collections(harness).find((item) => item.id === 'collection'), sourceBeforeOtherClosure);
  const unrelatedEntry = collections(harness).find((item) => item.id === 'other-collection').groups[0];
  assert.deepEqual(new Set(tabURLs(unrelatedEntry)), new Set([url('one'), url('unrelated')]));
});

test('a new browser session adopts a unique exact live copy despite changed group and tab IDs', async () => {
  const first = await createHarness({ storage: { savedTabCollections: [collection()] } }).start();
  assert.equal((await first.command('openCollectionGroup', { windowId: 1, collectionId: 'collection', groupId: 'entry' })).ok, true);
  const previousGroup = [...first.liveGroups.values()][0];
  const nextGroupId = previousGroup.id + 1000;
  const restoredTabs = [...first.liveTabs.values()].map((item) => ({ ...item, id: item.id + 1000, groupId: nextGroupId }));
  const restarted = await createHarness({
    storage: first.local, session: {},
    groups: [{ ...previousGroup, id: nextGroupId }], tabs: restoredTabs
  }).start();
  assert.notEqual(restarted.session.archiveSessionId, first.session.archiveSessionId);
  assert.deepEqual(savedGroups(restarted), []);
  assert.equal(restarted.local.activeCollectionGroups[previousGroup.id], undefined);
  assert.equal(restarted.local.activeCollectionGroups[nextGroupId].collectionId, 'collection');
  assert.equal(restarted.local.activeCollectionGroups[nextGroupId].groupId, 'entry');
  assert.equal(restarted.local.activeCollectionGroups[nextGroupId].sessionId, restarted.session.archiveSessionId);
  assert.deepEqual(restarted.local.tabGroupSnapshots[nextGroupId].tabs.map((item) => item.id), restoredTabs.map((item) => item.id));
  await restarted.chrome.tabs.update(restoredTabs[0].id, { url: url('after-session-restore') });
  await restarted.flush();
  await restarted.chrome.tabs.remove(restoredTabs.map((item) => item.id));
  await restarted.flush();
  assert.deepEqual(tabURLs(collections(restarted)[0].groups[0]), [url('after-session-restore'), url('two')]);
  assert.deepEqual(savedGroups(restarted), []);
});

for (const address of ['mailto:person@example.com', 'tel:1234567', 'custom-app://open/item', 'javascript:alert(1)', 'blob:https://example.com/expired']) {
  test(`nonrestorable addresses cannot consume saved groups or close live tabs (${address})`, async () => {
    const source = { ...saved('source'), tabs: [{ title: 'Unsupported', url: address }] };
    const harness = await createHarness({
      groups: [group(10)], tabs: [tab(1, 10, 'unsupported', { url: address })],
      storage: { savedTabGroups: [source] }
    }).start();
    const restored = await harness.command('restoreGroup', { windowId: 1, groupId: 'source' });
    assert.equal(restored.ok, false);
    const savedResult = await harness.command('saveCollection', { windowId: 1, name: 'Unsupported', selectedKeys: ['open-10'] });
    assert.equal(savedResult.ok, false);
    assert.equal(harness.liveTabs.size, 1);
    assert.equal(harness.liveTabs.get(1).url, address);
    assert.deepEqual(savedGroups(harness), [source]);
    assert.deepEqual(collections(harness), []);
  });
}

for (const address of ['https://example.com/page', 'http://localhost:3000/', 'file:///tmp/document.html', 'chrome://newtab/', 'about:blank', 'view-source:https://example.com/', 'data:text/plain,hello']) {
  test(`ordinary browser addresses remain restorable (${address})`, async () => {
    const harness = await createHarness({ storage: { savedTabGroups: [{
      ...saved('source'), tabs: [{ title: 'Address', url: address }]
    }] } }).start();
    const response = await harness.command('restoreGroup', { windowId: 1, groupId: 'source' });
    assert.equal(response.ok, true, response.error);
    assert.deepEqual([...harness.liveTabs.values()].map((item) => item.url), [address]);
  });
}

for (const mutation of ['move', 'navigate', 'ungroup']) {
  test(`failed restore cleanup retains newly opened tabs the user changes (${mutation})`, async () => {
    const harness = await createHarness({ storage: { savedTabGroups: [saved('source', ['one', 'two'])] } }).start();
    const update = harness.chrome.tabGroups.update;
    harness.chrome.tabGroups.update = async (id, changes) => {
      const result = await update(id, changes);
      const firstId = [...harness.liveTabs.keys()][0];
      if (mutation === 'move') await harness.chrome.tabs.move(firstId, { windowId: 2, index: 0 });
      if (mutation === 'navigate') await harness.chrome.tabs.update(firstId, { url: url('user-changed') });
      if (mutation === 'ungroup') await harness.chrome.tabs.ungroup(firstId);
      throw new Error('Group setup failed after user changed a tab');
    };
    const response = await harness.command('restoreGroup', { windowId: 1, groupId: 'source' });
    assert.equal(response.ok, false);
    assert.equal(harness.liveTabs.size, 1, 'only unchanged tabs belong to rollback');
    assert.equal([...harness.liveTabs.values()][0].url, mutation === 'navigate' ? url('user-changed') : url('one'));
    assert.deepEqual(savedGroups(harness).map((item) => item.id), ['source'], 'rollback must not archive a duplicate of the saved source');
    assert.match(response.error, /left open/);
  });
}

test('saved tab metadata cannot override the actual restored tab IDs or positions', async () => {
  const harness = await createHarness({ storage: { savedTabGroups: [{
    ...saved('source', ['one', 'two']), tabs: [
      { id: 9998, index: 9998, title: 'one', url: url('one') },
      { id: 9999, index: 9999, title: 'two', url: url('two') }
    ]
  }] } }).start();
  let persisted;
  harness.chrome.storage.onChanged.addListener((changes) => {
    if (changes.savedTabGroups?.newValue?.length === 0) persisted = structuredClone(harness.local.tabGroupSnapshots);
  });
  const response = await harness.command('restoreGroup', { windowId: 1, groupId: 'source' });
  assert.equal(response.ok, true, response.error);
  const liveTabs = [...harness.liveTabs.values()];
  assert.deepEqual(Object.values(persisted)[0].tabs.map((item) => item.id), liveTabs.map((item) => item.id));
  assert.deepEqual(Object.values(persisted)[0].tabs.map((item) => item.index), liveTabs.map((item) => item.index));
});

test('restored snapshots map original content by tab identity after tabs reorder during setup', async () => {
  const harness = await createHarness({ storage: { savedTabGroups: [saved('source', ['one', 'two'])] } }).start();
  const update = harness.chrome.tabGroups.update;
  harness.chrome.tabGroups.update = async (id, changes) => {
    const result = await update(id, changes);
    const tabs = [...harness.liveTabs.values()];
    tabs[0].index = 1;
    tabs[1].index = 0;
    return result;
  };
  let persisted;
  harness.chrome.storage.onChanged.addListener((changes) => {
    if (changes.savedTabGroups?.newValue?.length === 0) persisted = structuredClone(harness.local.tabGroupSnapshots);
  });
  const response = await harness.command('restoreGroup', { windowId: 1, groupId: 'source' });
  assert.equal(response.ok, true, response.error);
  assert.deepEqual(Object.values(persisted)[0].tabs.map((item) => item.url), [url('two'), url('one')]);
});

for (const mutation of ['move', 'ungroup']) {
  test(`closing some group tabs while others ${mutation} preserves the closed siblings`, async () => {
    const harness = await createHarness({
      groups: [group(10)], tabs: [tab(1, 10, 'survives'), tab(2, 10, 'closed')]
    }).start();
    if (mutation === 'move') await harness.chrome.tabs.move(1, { windowId: 2, index: 0 });
    else await harness.chrome.tabs.ungroup(1);
    await harness.chrome.tabs.remove(2);
    await harness.flush();
    assert.equal(harness.liveTabs.has(1), true);
    assert.deepEqual(savedGroups(harness).map(tabURLs), [[url('closed')]]);
  });
}

for (const change of ['navigation', 'group metadata']) {
  test(`a transient snapshot write failure preserves the final ${change} before closure`, async () => {
    const harness = await createHarness({ groups: [group(10)], tabs: [tab(1, 10, 'original')] }).start();
    if (change === 'navigation') {
      harness.failNext('storage.local.set', (values) => values.tabGroupSnapshots?.[10]?.tabs?.[0]?.url === url('final'));
      await harness.chrome.tabs.update(1, { url: url('final'), title: 'Final tab' });
    } else {
      harness.failNext('storage.local.set', (values) => values.tabGroupSnapshots?.[10]?.title === 'Final group');
      await harness.chrome.tabGroups.update(10, { title: 'Final group', color: 'green' });
    }
    await harness.chrome.tabs.remove(1);
    await harness.flush();
    assert.equal(savedGroups(harness).length, 1);
    if (change === 'navigation') assert.deepEqual(tabURLs(savedGroups(harness)[0]), [url('final')]);
    else assert.equal(savedGroups(harness)[0].title, 'Final group');
  });
}

test('capture retries are bounded when storage remains unavailable', async () => {
  const harness = await createHarness({ groups: [group(10)], tabs: [tab(1, 10, 'original')] }).start();
  const set = harness.chrome.storage.local.set;
  let failedWrites = 0;
  harness.chrome.storage.local.set = async (values) => {
    if (values.tabGroupSnapshots?.[10]?.tabs?.[0]?.url === url('final')) {
      failedWrites++;
      throw new Error('Storage remains unavailable');
    }
    return set(values);
  };
  await harness.chrome.tabs.update(1, { url: url('final') });
  await harness.flush();
  assert.equal(failedWrites, 2);
  const state = await harness.command('getState');
  assert.equal(state.ok, true, 'a failed capture must not poison the command queue');
});

for (const malformed of [
  { tabGroupSnapshots: { 10: { sessionId: 'test-session', tabs: 'invalid' } } },
  { tabGroupSnapshots: { 10: { sessionId: 'test-session', tabs: [null] } } },
  { tabGroupSnapshots: { 10: null } },
  { activeCollectionGroups: { 10: null } },
  { activeCollectionGroups: { 10: { collectionId: 'collection', groupId: 'entry', closing: 'false' } } }
]) {
  test(`invalid tracking internals are preserved while archived groups remain accessible (${JSON.stringify(malformed)})`, async () => {
    const original = { savedTabGroups: [saved('safe')], savedTabCollections: [collection()], ...malformed };
    const harness = await createHarness({ storage: original }).start();
    const response = await harness.command('getState');
    assert.equal(response.ok, true, response.error);
    assert.match(response.result.warning, /tracking data is invalid/);
    assert.equal(response.result.savedGroups[0].id, 'safe');
    assert.deepEqual(harness.local, original);
    assert.equal(harness.calls.some((call) => call.name === 'storage.local.set'), false);
  });
}
