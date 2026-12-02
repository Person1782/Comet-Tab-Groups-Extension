const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness } = require('./chrome-harness');
const { areDuplicateGroups } = require('../group-dedup');

const page = (name) => `https://example.com/${name}`;
const group = (id, names, title = 'Research') => ({
  id, title, color: 'blue', collapsed: false,
  tabs: names.map((name) => ({ title: name, url: page(name) }))
});

async function mergedCollection() {
  const core = Array.from({ length: 8 }, (_, index) => `core-${index}`);
  const extras = ['a1', 'a2', 'b1', 'b2', 'c1', 'c2'];
  const originals = ['a', 'b', 'c'].map((id, index) => group(id, core.concat(extras.slice(index * 2, index * 2 + 2))));
  const candidate = group('candidate', core.slice(0, 6).concat(extras));
  const harness = await createHarness({ storage: {
    savedTabCollections: [{ id: 'collection', title: 'Research', groups: originals }]
  } }).start();
  const entry = harness.local.savedTabCollections[0].groups[0];
  assert.equal(entry.tabs.length, 14);
  assert.ok(entry.dedupBasis);
  assert.equal(areDuplicateGroups(entry, candidate), false);
  assert.ok(originals.every((original) => !areDuplicateGroups(original, candidate)));
  return { harness, entry, candidate, basis: structuredClone(entry.dedupBasis) };
}

async function openMerged(harness, entry) {
  const response = await harness.command('openCollectionGroup', {
    windowId: 1, collectionId: 'collection', groupId: entry.id
  });
  assert.equal(response.ok, true, response.error);
  return response.result.groupId;
}

test('opening an unchanged combined entry preserves its conservative matching history', async () => {
  const { harness, entry, candidate, basis } = await mergedCollection();
  await openMerged(harness, entry);
  const stored = harness.local.savedTabCollections[0].groups[0];
  assert.deepEqual(stored.dedupBasis, basis);
  assert.equal(areDuplicateGroups(stored, candidate), false,
    'opening a saved union must not make it absorb a group unlike any original member');
});

test('renaming, recoloring, and collapsing an open combined entry retain matching history', async () => {
  const { harness, entry, basis } = await mergedCollection();
  const liveId = await openMerged(harness, entry);
  await harness.chrome.tabGroups.update(liveId, { title: 'Renamed', color: 'red', collapsed: true });
  await harness.flush();
  const stored = harness.local.savedTabCollections[0].groups[0];
  assert.equal(stored.title, 'Renamed');
  assert.equal(stored.color, 'red');
  assert.equal(stored.collapsed, true);
  assert.deepEqual(stored.dedupBasis, basis);
});

test('reordering an open combined entry updates tab order while retaining matching history', async () => {
  const { harness, entry, basis } = await mergedCollection();
  const liveId = await openMerged(harness, entry);
  const tabs = [...harness.liveTabs.values()].filter((tab) => tab.groupId === liveId).sort((a, b) => a.index - b.index);
  const expected = tabs.slice(1).concat(tabs[0]).map((tab) => tab.url);
  const oldPosition = tabs[0].index;
  for (let index = 1; index < tabs.length; index += 1) tabs[index].index--;
  tabs[0].index = tabs.length - 1;
  harness.chrome.tabs.onMoved.emit(tabs[0].id, { windowId: 1, fromIndex: oldPosition, toIndex: tabs.length - 1 });
  await harness.flush();
  const stored = harness.local.savedTabCollections[0].groups[0];
  assert.deepEqual(stored.tabs.map((tab) => tab.url), expected);
  assert.deepEqual(stored.dedupBasis, basis);
});

test('resaving an unchanged open combined copy preserves its matching history', async () => {
  const { harness, entry, basis } = await mergedCollection();
  const liveId = await openMerged(harness, entry);
  const response = await harness.command('saveCollection', {
    windowId: 1, collectionId: 'collection', name: 'Renamed collection',
    selectedKeys: [`collection-${entry.id}`, `open-${liveId}`]
  });
  assert.equal(response.ok, true, response.error);
  const stored = harness.local.savedTabCollections[0].groups[0];
  assert.equal(stored.tabs.length, 14);
  assert.deepEqual(stored.dedupBasis, basis);
});

test('moving an unchanged open combined copy into another collection preserves matching history in both scopes', async () => {
  const { harness, entry, basis } = await mergedCollection();
  const liveId = await openMerged(harness, entry);
  const response = await harness.command('saveCollection', {
    windowId: 1, name: 'New collection', selectedKeys: [`open-${liveId}`]
  });
  assert.equal(response.ok, true, response.error);
  assert.equal(harness.local.savedTabCollections.length, 2);
  for (const collection of harness.local.savedTabCollections) {
    assert.equal(collection.groups[0].tabs.length, 14);
    assert.deepEqual(collection.groups[0].dedupBasis, basis);
  }
});

test('an intentional URL edit to a fully opened combined group establishes a new authoritative tab list', async () => {
  const { harness, entry } = await mergedCollection();
  const liveId = await openMerged(harness, entry);
  const tab = [...harness.liveTabs.values()].find((tab) => tab.groupId === liveId);
  await harness.chrome.tabs.update(tab.id, { url: page('intentional-change') });
  await harness.flush();
  const stored = harness.local.savedTabCollections[0].groups[0];
  assert.equal(stored.dedupBasis, undefined);
  assert.ok(stored.tabs.some((saved) => saved.url === page('intentional-change')));
  assert.ok(!stored.tabs.some((saved) => saved.url === entry.tabs[0].url));
});

test('restoring and closing an unchanged individual combined saved group preserves matching history', async () => {
  const { harness: source, candidate, basis } = await mergedCollection();
  const saved = structuredClone(source.local.savedTabCollections[0].groups[0]);
  const harness = await createHarness({ storage: { savedTabGroups: [saved] } }).start();
  const restored = await harness.command('restoreGroup', { windowId: 1, groupId: saved.id });
  assert.equal(restored.ok, true, restored.error);
  const liveTabs = [...harness.liveTabs.values()].filter((tab) => tab.groupId === restored.result.groupId);
  await harness.chrome.tabs.remove(liveTabs.map((tab) => tab.id));
  await harness.flush();
  assert.equal(harness.local.savedTabGroups.length, 1);
  const archived = harness.local.savedTabGroups[0];
  assert.deepEqual(archived.dedupBasis, basis);
  assert.equal(areDuplicateGroups(archived, candidate), false);
});

test('an unchanged restored combined saved group retains matching history through a browser restart', async () => {
  const { harness: source, candidate, basis } = await mergedCollection();
  const saved = structuredClone(source.local.savedTabCollections[0].groups[0]);
  const first = await createHarness({ storage: { savedTabGroups: [saved] } }).start();
  const restored = await first.command('restoreGroup', { windowId: 1, groupId: saved.id });
  assert.equal(restored.ok, true, restored.error);
  const originalGroup = first.liveGroups.get(restored.result.groupId);
  const groups = [{ ...originalGroup, id: 666 }];
  const tabs = [...first.liveTabs.values()].map((tab, index) => ({ ...tab, id: 1000 + index, groupId: 666 }));
  const restarted = await createHarness({ storage: first.local, session: {}, groups, tabs }).start();
  await restarted.chrome.tabs.remove(tabs.map((tab) => tab.id));
  await restarted.flush();
  assert.equal(restarted.local.savedTabGroups.length, 1);
  const archived = restarted.local.savedTabGroups[0];
  assert.deepEqual(archived.dedupBasis, basis);
  assert.equal(areDuplicateGroups(archived, candidate), false);
});

test('editing a restored individual combined saved group clears its old matching history', async () => {
  const { harness: source } = await mergedCollection();
  const saved = structuredClone(source.local.savedTabCollections[0].groups[0]);
  const harness = await createHarness({ storage: { savedTabGroups: [saved] } }).start();
  const restored = await harness.command('restoreGroup', { windowId: 1, groupId: saved.id });
  assert.equal(restored.ok, true, restored.error);
  const liveTabs = [...harness.liveTabs.values()].filter((tab) => tab.groupId === restored.result.groupId);
  await harness.chrome.tabs.update(liveTabs[0].id, { url: page('intentional-individual-edit') });
  await harness.flush();
  await harness.chrome.tabs.remove(liveTabs.map((tab) => tab.id));
  await harness.flush();
  const archived = harness.local.savedTabGroups[0];
  assert.equal(archived.dedupBasis, undefined);
  assert.ok(archived.tabs.some((tab) => tab.url === page('intentional-individual-edit')));
});

function interruptedMergedClose({ extra = false, repeat = false } = {}) {
  const target = group('entry', ['one', 'two', 'three', 'four', 'five']);
  const names = ['five', 'four', 'three', 'two', 'one'];
  if (extra) names.push('new-after-save');
  if (repeat) names.push('one');
  const snapshot = {
    ...group('ignored', names, 'Secondary source'), color: 'red',
    sessionId: 'previous-browser-session', windowId: 1,
    tabs: names.map((name, index) => ({ id: index + 1, index, url: page(name), title: name }))
  };
  return {
    savedTabCollections: [{ id: 'collection', title: 'Research', groups: [target] }],
    tabGroupSnapshots: { 10: snapshot },
    activeCollectionGroups: { 10: {
      collectionId: 'collection', groupId: 'entry', sessionId: 'previous-browser-session',
      closing: true, mergeOnClose: true
    } }
  };
}

test('restart after saving combined sources does not archive a second copy solely due to metadata or order differences', async () => {
  const harness = await createHarness({ storage: interruptedMergedClose() }).start();
  assert.deepEqual(harness.local.savedTabGroups, []);
  assert.equal(harness.local.savedTabCollections[0].groups[0].tabs.length, 5);
  assert.deepEqual(harness.local.tabGroupSnapshots, {});
});

test('restart after an interrupted combined close preserves a newly added address', async () => {
  const harness = await createHarness({ storage: interruptedMergedClose({ extra: true }) }).start();
  assert.ok(harness.local.savedTabGroups.some((entry) => entry.tabs.some((tab) => tab.url === page('new-after-save'))));
  assert.equal(harness.local.savedTabCollections[0].groups[0].tabs.length, 5);
});

test('restart after an interrupted combined close preserves an extra occurrence of an existing address', async () => {
  const harness = await createHarness({ storage: interruptedMergedClose({ repeat: true }) }).start();
  const saved = harness.local.savedTabGroups.find((entry) => entry.tabs.filter((tab) => tab.url === page('one')).length === 2);
  assert.ok(saved, 'coverage must account for repeated tab occurrences');
});
