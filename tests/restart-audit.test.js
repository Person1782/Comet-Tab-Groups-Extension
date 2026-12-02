const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness } = require('./chrome-harness');

const group = { id: 10, title: 'Research', color: 'blue', collapsed: false, windowId: 1 };
const tab = (id, suffix, index = id - 1) => ({
  id, index, windowId: 1, groupId: 10,
  url: `https://example.com/${suffix}`, title: `Page ${suffix}`
});

function closeWithoutWaiting(harness) {
  for (const item of [...harness.liveTabs.values()]) {
    harness.liveTabs.delete(item.id);
    harness.chrome.tabs.onRemoved.emit(item.id, { windowId: item.windowId, isWindowClosing: false });
  }
  for (const item of [...harness.liveGroups.values()]) {
    harness.liveGroups.delete(item.id);
    harness.chrome.tabGroups.onRemoved.emit(structuredClone(item));
  }
}

test('a transient write failure cannot lose a final tab reorder before immediate closure', async () => {
  const harness = await createHarness({ groups: [group], tabs: [tab(1, 'one'), tab(2, 'two'), tab(3, 'three')] }).start();
  harness.failNext('storage.local.set', (values) => values.tabGroupSnapshots?.[10]?.tabs?.[0]?.id === 3);
  harness.liveTabs.get(1).index = 1;
  harness.liveTabs.get(2).index = 2;
  harness.liveTabs.get(3).index = 0;
  harness.chrome.tabs.onMoved.emit(3, { windowId: 1, fromIndex: 2, toIndex: 0 });
  closeWithoutWaiting(harness);
  await harness.flush();
  assert.deepEqual(harness.local.savedTabGroups.map((saved) => saved.tabs.map((item) => item.url)),
    [['https://example.com/three', 'https://example.com/one', 'https://example.com/two']]);
});

for (const change of ['page titles', 'collapsed state', 'group title', 'group color', 'page titles and collapsed state']) {
  test(`browser restart retains collection identity when restored ${change} change`, async () => {
    const source = { id: 'entry', title: 'Research', color: 'blue', collapsed: false,
      tabs: [tab(1, 'one'), tab(2, 'two')].map(({ url, title }) => ({ url, title })) };
    const first = await createHarness({ storage: { savedTabCollections: [
      { id: 'collection', title: 'Project', groups: [source] }
    ] } }).start();
    const opened = await first.command('openCollectionGroup', { collectionId: 'collection', groupId: 'entry', windowId: 1 });
    assert.equal(opened.ok, true, opened.error);
    const oldGroup = first.liveGroups.get(opened.result.groupId);
    const restoredGroup = { ...oldGroup, id: 900,
      title: change === 'group title' ? 'Renamed during session restore' : oldGroup.title,
      color: change === 'group color' ? 'orange' : oldGroup.color,
      collapsed: change.includes('collapsed') ? !oldGroup.collapsed : oldGroup.collapsed };
    const restoredTabs = [...first.liveTabs.values()].map((item, index) => ({
      ...item, id: 901 + index, groupId: 900,
      title: change.includes('titles') ? `Reloaded title ${index}` : item.title
    }));
    const restarted = await createHarness({
      storage: first.local, session: {}, groups: [restoredGroup], tabs: restoredTabs
    }).start();
    assert.equal(restarted.local.activeCollectionGroups[900]?.groupId, 'entry', 'same unique URL sequence should preserve its collection link');
    await restarted.chrome.tabs.update(restoredTabs[0].id, { url: 'https://example.com/after-restart' });
    await restarted.flush();
    await restarted.chrome.tabs.remove(restoredTabs.map((item) => item.id));
    await restarted.flush();
    assert.deepEqual(restarted.local.savedTabGroups, []);
    assert.equal(restarted.local.savedTabCollections[0].groups[0].tabs[0].url, 'https://example.com/after-restart');
  });
}

test('restart adoption refuses to assign a collection when two live groups have the same URL sequence', async () => {
  const source = { id: 'entry', title: 'Research', color: 'blue', collapsed: false,
    tabs: [{ title: 'Page one', url: 'https://example.com/one' }] };
  const harness = await createHarness({
    storage: {
      savedTabCollections: [{ id: 'collection', title: 'Project', groups: [source] }],
      activeCollectionGroups: { 10: { collectionId: 'collection', groupId: 'entry', sessionId: 'old' } },
      tabGroupSnapshots: { 10: { ...group, ...source, sessionId: 'old', tabs: [tab(1, 'one')] } }
    }, session: {},
    groups: [{ ...group, id: 900 }, { ...group, id: 901, title: 'Other copy' }],
    tabs: [{ ...tab(1, 'one'), groupId: 900 }, { ...tab(2, 'one'), groupId: 901 }]
  }).start();
  assert.deepEqual(harness.local.activeCollectionGroups, {}, 'no arbitrary copy may inherit an ambiguous link');
  assert.equal(harness.local.savedTabCollections[0].groups[0].id, 'entry');
});

test('a missed close survives repeated computer-style restarts and transient first recovery writes', async () => {
  const first = await createHarness({ groups: [group], tabs: [tab(1, 'one'), tab(2, 'two')] }).start();
  const interrupted = createHarness({ storage: first.local, session: {} });
  interrupted.failNext('storage.local.set');
  await interrupted.start();
  const recovered = await createHarness({ storage: interrupted.local, session: {} }).start();
  const again = await createHarness({ storage: recovered.local, session: {} }).start();
  assert.deepEqual(again.local.savedTabGroups.map((item) => item.tabs.map((entry) => entry.url)),
    [['https://example.com/one', 'https://example.com/two']]);
  assert.deepEqual(again.local.tabGroupSnapshots, {});
});

async function mergedWithLiveSubset(withSibling = false) {
  const one = { id: 'entry-one', title: 'Research', color: 'blue', collapsed: false,
    tabs: ['one', 'two', 'only-first'].map((suffix, index) => tab(index + 1, suffix)) };
  const two = { id: 'entry-two', title: 'Research', color: 'blue', collapsed: false,
    tabs: ['one', 'two', 'only-second'].map((suffix, index) => ({ ...tab(index + 11, suffix, index), groupId: 20 })) };
  return createHarness({
    groups: withSibling ? [group, { ...group, id: 20 }] : [group],
    tabs: withSibling ? [...one.tabs, ...two.tabs] : one.tabs,
    storage: {
      savedTabCollections: [{ id: 'collection', title: 'Project', groups: [one, two] }],
      activeCollectionGroups: {
        10: { collectionId: 'collection', groupId: one.id, sessionId: 'test-session' },
        ...(withSibling ? { 20: { collectionId: 'collection', groupId: two.id, sessionId: 'test-session' } } : {})
      },
      tabGroupSnapshots: {
        10: { ...one, sessionId: 'test-session', windowId: 1 },
        ...(withSibling ? { 20: { ...two, sessionId: 'test-session', windowId: 1 } } : {})
      }
    }
  }).start();
}

test('resaving one live member of a merged collection preserves tabs unique to its other member', async () => {
  const harness = await mergedWithLiveSubset();
  assert.equal(harness.local.savedTabCollections[0].groups.length, 1);
  assert.equal(harness.local.activeCollectionGroups[10].mergeOnClose, true);
  const saved = await harness.command('saveCollection', {
    collectionId: 'collection', name: 'Project', windowId: 1,
    selectedKeys: ['collection-entry-one', 'open-10']
  });
  assert.equal(saved.ok, true, saved.error);
  assert.deepEqual(new Set(harness.local.savedTabCollections[0].groups[0].tabs.map((item) => item.url)),
    new Set(['one', 'two', 'only-first', 'only-second'].map((suffix) => `https://example.com/${suffix}`)));
});

test('restore all cannot consume tabs absent from the existing live subset of a merged collection', async () => {
  const harness = await mergedWithLiveSubset();
  const restored = await harness.command('restoreCollection', { collectionId: 'collection', windowId: 1 });
  assert.equal(restored.ok, true, restored.error);
  assert.equal(harness.local.savedTabCollections.length, 0);
  const liveURLs = new Set([...harness.liveTabs.values()].map((item) => item.url));
  assert.ok(liveURLs.has('https://example.com/only-second'), 'consumed archived tabs must be present in the live browser');
});

test('a crash immediately after consuming a completed live union retains every tab in durable recovery data', async () => {
  const harness = await mergedWithLiveSubset();
  let committed;
  const set = harness.chrome.storage.local.set;
  harness.chrome.storage.local.set = async (values) => {
    await set(values);
    if (values.savedTabCollections?.length === 0 && !committed) committed = structuredClone(harness.local);
  };
  const restored = await harness.command('restoreCollection', { collectionId: 'collection', windowId: 1 });
  assert.equal(restored.ok, true, restored.error);
  assert.ok(committed, 'capture the exact durable state when the source archive is consumed');
  const afterCrash = await createHarness({ storage: committed, session: {} }).start();
  const recoveredURLs = new Set(afterCrash.local.savedTabGroups.flatMap((item) => item.tabs.map((entry) => entry.url)));
  assert.ok(recoveredURLs.has('https://example.com/only-second'), 'queued tab events cannot be required to finish this durable commit');
});

test('opening a merged collection completes its existing live subset while retaining its saved union', async () => {
  const harness = await mergedWithLiveSubset();
  const opened = await harness.command('openCollectionGroup', {
    collectionId: 'collection', groupId: 'entry-one', windowId: 1
  });
  assert.equal(opened.ok, true, opened.error);
  assert.equal(harness.liveGroups.size, 1, 'complete the original group rather than opening a second copy');
  const expected = new Set(['one', 'two', 'only-first', 'only-second'].map((suffix) => `https://example.com/${suffix}`));
  assert.deepEqual(new Set([...harness.liveTabs.values()].filter((item) => item.groupId === 10).map((item) => item.url)), expected);
  assert.deepEqual(new Set(harness.local.savedTabCollections[0].groups[0].tabs.map((item) => item.url)), expected);
});

test('the sole completed live union can remove an individual tab from future automatic saves', async () => {
  const harness = await mergedWithLiveSubset();
  const opened = await harness.command('openCollectionGroup', {
    collectionId: 'collection', groupId: 'entry-one', windowId: 1
  });
  assert.equal(opened.ok, true, opened.error);
  const completed = [...harness.liveTabs.values()].find((item) => item.url === 'https://example.com/only-second');
  assert.ok(completed);
  await harness.chrome.tabs.remove(completed.id);
  await harness.flush();
  await harness.chrome.tabs.remove([...harness.liveTabs.keys()]);
  await harness.flush();
  assert.deepEqual(new Set(harness.local.savedTabCollections[0].groups[0].tabs.map((item) => item.url)),
    new Set(['one', 'two', 'only-first'].map((suffix) => `https://example.com/${suffix}`)));
});

for (const action of ['openCollectionGroup', 'restoreCollection']) {
  for (const failure of ['tabs.create', 'tabs.group']) {
    test(`completing a merged live subset keeps the saved union and original tabs after ${action} ${failure} failure`, async () => {
      const harness = await mergedWithLiveSubset();
      const originalTabs = structuredClone([...harness.liveTabs.values()]);
      const savedURLs = new Set(harness.local.savedTabCollections[0].groups[0].tabs.map((item) => item.url));
      harness.failNext(failure);
      const response = await harness.command(action, {
        collectionId: 'collection', groupId: 'entry-one', windowId: 1
      });
      assert.equal(response.ok, false, 'an incomplete union cannot be reported as restored');
      assert.deepEqual(new Set(harness.local.savedTabCollections[0].groups[0].tabs.map((item) => item.url)), savedURLs);
      assert.deepEqual([...harness.liveTabs.keys()], originalTabs.map((item) => item.id), 'cleanup removes only newly created tabs');
      assert.deepEqual([...harness.liveTabs.values()].map((item) => ({ id: item.id, url: item.url, groupId: item.groupId })),
        originalTabs.map((item) => ({ id: item.id, url: item.url, groupId: item.groupId })));
    });
  }
  for (const mutation of ['remove', 'navigate']) {
    test(`completing a merged group rejects ${action} when an original live tab changes by ${mutation}`, async () => {
      const harness = await mergedWithLiveSubset();
      const originalURLs = new Set(harness.local.savedTabCollections[0].groups[0].tabs.map((item) => item.url));
      const create = harness.chrome.tabs.create;
      let changed = false;
      harness.chrome.tabs.create = async (options) => {
        const result = await create(options);
        if (!changed) {
          changed = true;
          if (mutation === 'remove') await harness.chrome.tabs.remove(1);
          else await harness.chrome.tabs.update(1, { url: 'https://example.com/user-navigation' });
        }
        return result;
      };
      const response = await harness.command(action, {
        collectionId: 'collection', groupId: 'entry-one', windowId: 1
      });
      assert.equal(response.ok, false, 'an original tab changed while completing the archive');
      const saved = harness.local.savedTabCollections.find((item) => item.id === 'collection');
      assert.ok(saved, 'the source archive remains available');
      const savedURLs = new Set(saved.groups[0].tabs.map((item) => item.url));
      for (const url of originalURLs) assert.ok(savedURLs.has(url), `missing saved URL: ${url}`);
      assert.ok(![...harness.liveTabs.values()].some((item) => item.url === 'https://example.com/only-second'),
        'cleanup removes the added tab from the failed completion');
      if (mutation === 'navigate') assert.equal(harness.liveTabs.get(1).url, 'https://example.com/user-navigation');
    });
  }
}

test('completing one of two linked members preserves the union when its sibling later changes and closes', async () => {
  const harness = await mergedWithLiveSubset(true);
  const opened = await harness.command('openCollectionGroup', {
    collectionId: 'collection', groupId: 'entry-one', windowId: 1
  });
  assert.equal(opened.ok, true, opened.error);
  assert.equal(harness.local.activeCollectionGroups[10].mergeOnClose, true, 'a sibling still owns part of the saved union');
  const sibling = [...harness.liveTabs.values()].find((item) => item.groupId === 20 && item.url.endsWith('/only-second'));
  await harness.chrome.tabs.update(sibling.id, { url: 'https://example.com/sibling-edit' });
  await harness.flush();
  await harness.chrome.tabs.remove([...harness.liveTabs.values()].filter((item) => item.groupId === 20).map((item) => item.id));
  await harness.flush();
  const savedURLs = new Set(harness.local.savedTabCollections[0].groups[0].tabs.map((item) => item.url));
  for (const suffix of ['one', 'two', 'only-first', 'only-second', 'sibling-edit']) {
    assert.ok(savedURLs.has(`https://example.com/${suffix}`));
  }
});

test('consuming a union with two linked live members retains the complete recovery snapshot', async () => {
  const harness = await mergedWithLiveSubset(true);
  let committed;
  const set = harness.chrome.storage.local.set;
  harness.chrome.storage.local.set = async (values) => {
    await set(values);
    if (values.savedTabCollections?.length === 0 && !committed) committed = structuredClone(harness.local);
  };
  const restored = await harness.command('restoreCollection', { collectionId: 'collection', windowId: 1 });
  assert.equal(restored.ok, true, restored.error);
  const afterCrash = await createHarness({ storage: committed, session: {} }).start();
  const urls = new Set(afterCrash.local.savedTabGroups.flatMap((item) => item.tabs.map((entry) => entry.url)));
  for (const suffix of ['one', 'two', 'only-first', 'only-second']) {
    assert.ok(urls.has(`https://example.com/${suffix}`));
  }
});

test('renaming a collection retains merge provenance and cannot bridge unrelated groups later', async () => {
  const entry = (id, suffixes) => ({ id, title: 'Research', color: 'blue', collapsed: false,
    tabs: suffixes.map((suffix) => ({ title: suffix, url: `https://example.com/${suffix}` })) });
  const harness = await createHarness({ storage: {
    savedTabCollections: [{ id: 'collection', title: 'Project', groups: [
      entry('first', ['a', 'b', 'x']), entry('second', ['a', 'b', 'y'])
    ] }], savedTabGroups: [entry('third', ['a', 'b', 'x', 'z'])]
  } }).start();
  assert.equal(harness.local.savedTabCollections[0].groups.length, 1);
  const provenance = structuredClone(harness.local.savedTabCollections[0].groups[0].dedupBasis);
  const renamed = await harness.command('saveCollection', {
    collectionId: 'collection', name: 'Renamed project', windowId: 1, selectedKeys: ['collection-first']
  });
  assert.equal(renamed.ok, true, renamed.error);
  assert.deepEqual(harness.local.savedTabCollections[0].groups[0].dedupBasis, provenance);
  const appended = await harness.command('saveCollection', {
    collectionId: 'collection', name: 'Renamed project', windowId: 1,
    selectedKeys: ['collection-first', 'saved-third']
  });
  assert.equal(appended.ok, true, appended.error);
  assert.equal(harness.local.savedTabCollections[0].groups.length, 2,
    'the union must remain close to both original groups before absorbing another');
});

test('periodic autosave recovers a missed removal event without other browser activity', async () => {
  const harness = await createHarness({ groups: [group], tabs: [tab(1, 'one')] }).start();
  harness.liveTabs.delete(1);
  harness.liveGroups.delete(10);
  harness.chrome.alarms.onAlarm.emit({ name: 'tab-archive-autosave' });
  await harness.flush();
  assert.deepEqual(harness.local.savedTabGroups.map((saved) => saved.tabs.map((item) => item.url)),
    [['https://example.com/one']]);
  harness.chrome.alarms.onAlarm.emit({ name: 'tab-archive-autosave' });
  await harness.flush();
  assert.equal(harness.local.savedTabGroups.length, 1, 'another alarm must not duplicate the recovered group');
});

test('a failed autosave reports a warning until a later alarm saves the pending live edit', async () => {
  const harness = await createHarness({ groups: [group], tabs: [tab(1, 'one')] }).start();
  const changed = { ...harness.liveTabs.get(1), title: 'Changed', url: 'https://example.com/changed' };
  harness.liveTabs.set(1, changed);
  for (let attempt = 0; attempt < 2; attempt++) {
    harness.failNext('storage.local.set', (values) => values.tabGroupSnapshots?.[10]?.tabs?.[0]?.url === changed.url);
  }
  harness.chrome.tabs.onUpdated.emit(1, { url: changed.url }, structuredClone(changed));
  await harness.flush();
  const before = await harness.command('getState');
  assert.equal(before.ok, true, before.error);
  assert.match(before.result.warning, /Automatic saving could not finish/);
  assert.equal(harness.local.tabGroupSnapshots[10].tabs[0].url, 'https://example.com/one');
  harness.chrome.alarms.onAlarm.emit({ name: 'tab-archive-autosave' });
  await harness.flush();
  const after = await harness.command('getState');
  assert.equal(after.result.warning, '');
  assert.equal(harness.local.tabGroupSnapshots[10].tabs[0].url, changed.url);
});
