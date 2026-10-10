const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness } = require('./chrome-harness');

const savedGroup = (id, name = id) => ({
  id, title: name, color: 'blue', collapsed: false,
  tabs: [{ title: name, url: `https://example.com/${name}` }]
});
const collection = (id = 'collection', groups = [savedGroup('entry', 'original')]) => ({
  id, title: 'Research', groups
});

test('ungrouping a linked live group preserves its latest edits before detaching it', async () => {
  const harness = await createHarness({ storage: { savedTabCollections: [collection()] } }).start();
  const opened = await harness.command('openCollectionGroup', {
    windowId: 1, collectionId: 'collection', groupId: 'entry'
  });
  assert.equal(opened.ok, true, opened.error);
  const tabId = [...harness.liveTabs.keys()][0];
  await harness.chrome.tabs.update(tabId, { url: 'https://example.com/edited', title: 'Edited' });
  await harness.flush();
  await harness.chrome.tabs.ungroup(tabId);
  await harness.flush();
  await harness.chrome.tabs.remove(tabId);
  await harness.flush();

  assert.equal(harness.local.savedTabCollections[0].groups[0].tabs[0].url, 'https://example.com/edited');
  assert.deepEqual(harness.local.activeCollectionGroups, {});
  assert.deepEqual(harness.local.savedTabGroups, []);
});

const malformedArchives = [
  ['duplicate saved group IDs', { savedTabGroups: [savedGroup('same', 'one'), savedGroup('same', 'two')] }],
  ['missing saved group ID', { savedTabGroups: [{ ...savedGroup('entry'), id: undefined }] }],
  ['duplicate collection IDs', { savedTabCollections: [collection('same'), collection('same')] }],
  ['missing collection ID', { savedTabCollections: [{ ...collection(), id: undefined }] }],
  ['duplicate IDs within one collection', { savedTabCollections: [collection('collection', [savedGroup('same', 'one'), savedGroup('same', 'two')])] }],
  ['missing collection group ID', { savedTabCollections: [collection('collection', [{ ...savedGroup('entry'), id: undefined }])] }]
];

for (const [description, storage] of malformedArchives) {
  test(`ambiguous archive identity is rejected without consuming data: ${description}`, async () => {
    const harness = await createHarness({ storage }).start();
    const response = await harness.command('restoreGroup', { windowId: 1, groupId: 'same' });
    assert.equal(response.ok, false);
    assert.deepEqual(harness.local, storage, 'invalid archive must be preserved exactly');
    assert.equal(harness.liveTabs.size, 0, 'invalid archive must not partially restore');
    assert.equal(harness.calls.some((call) => call.name === 'storage.local.set'), false);
  });
}

test('a failure while keeping the saved window open does not leave future edits suppressed', async () => {
  const harness = await createHarness({
    groups: [{ id: 10, title: 'Open group', color: 'blue', collapsed: false, windowId: 1 }],
    tabs: [{ id: 1, groupId: 10, windowId: 1, title: 'Original', url: 'https://example.com/original' }]
  }).start();
  harness.failNext('tabs.create');
  const response = await harness.command('saveCollection', {
    windowId: 1, name: 'Saved before closing', selectedKeys: ['open-10']
  });
  assert.equal(response.ok, true, response.error);
  assert.ok(response.result.warning);
  assert.equal(harness.liveTabs.has(1), true);

  await harness.chrome.tabs.update(1, { url: 'https://example.com/edited', title: 'Edited' });
  await harness.flush();
  await harness.chrome.tabs.remove(1);
  await harness.flush();
  const archivedGroups = [
    ...(harness.local.savedTabGroups ?? []),
    ...(harness.local.savedTabCollections ?? []).flatMap((item) => item.groups)
  ];
  assert.ok(archivedGroups.some((item) => item.tabs.some((tab) => tab.url === 'https://example.com/edited')),
    'the later edit must remain recoverable when the live group is finally closed');
});
