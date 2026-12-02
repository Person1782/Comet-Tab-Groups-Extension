const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness } = require('./chrome-harness');

// Forty focused discovery cases complement the 1,960 state-machine schedules.
function fixture(seed, id = 10, offset = 0) {
  const group = { id, title: `Discovery ${seed}`, color: 'purple', collapsed: Boolean(seed & 1), windowId: 1 };
  const tabs = Array.from({ length: 3 + seed }, (_, index) => ({
    id: offset + index + 1, index: offset + index, groupId: id, windowId: 1,
    title: `Original ${id}:${index}`, url: `https://discovery.invalid/${seed}/group-${id}/tab-${index}`
  }));
  return { group, tabs };
}
const urls = (tabs) => tabs.map((item) => item.url);
const saved = (harness) => harness.local.savedTabGroups ?? [];
function close(harness, groupId) {
  const group = structuredClone(harness.liveGroups.get(groupId));
  for (const item of [...harness.liveTabs.values()].filter((tab) => tab.groupId === groupId)) {
    harness.liveTabs.delete(item.id);
    harness.chrome.tabs.onRemoved.emit(item.id, { windowId: item.windowId, isWindowClosing: false });
  }
  harness.liveGroups.delete(groupId);
  harness.chrome.tabGroups.onRemoved.emit(group);
}
function stored(group, tabs) {
  return { savedTabGroups: [], savedTabCollections: [], activeCollectionGroups: {},
    tabGroupSnapshots: { [group.id]: { ...group, tabs, sessionId: 'test-session' } } };
}
async function linked(seed) {
  const { group, tabs } = fixture(seed);
  const source = { ...group, id: 'entry', tabs };
  const harness = await createHarness({ groups: [group], tabs, storage: {
    ...stored(group, tabs), savedTabCollections: [{ id: 'collection', title: 'Project', groups: [source] }],
    activeCollectionGroups: { 10: { collectionId: 'collection', groupId: 'entry', sessionId: 'test-session' } }
  } }).start();
  return { harness, group, tabs };
}

const discoveries = [
  ['initialization query returns after final navigation and whole-group removal', async (seed) => {
    const { group, tabs } = fixture(seed);
    const expected = structuredClone(tabs);
    expected[seed].url = `https://discovery.invalid/${seed}/last-before-startup-close`;
    let harness, once = true;
    harness = createHarness({ groups: [group], tabs, storage: stored(group, tabs), configureChrome(chrome) {
      const query = chrome.tabs.query;
      chrome.tabs.query = async (...args) => {
        const result = await query(...args);
        if (once) {
          once = false;
          Object.assign(harness.liveTabs.get(expected[seed].id), { url: expected[seed].url });
          chrome.tabs.onUpdated.emit(expected[seed].id, { url: expected[seed].url }, structuredClone(harness.liveTabs.get(expected[seed].id)));
          close(harness, 10);
        }
        return result;
      };
    } });
    await harness.start();
    assert.deepEqual(saved(harness).map((item) => urls(item.tabs)), [urls(expected)]);
  }],
  ['replacement event transient write failure followed by navigation and immediate closure', async (seed) => {
    const { group, tabs } = fixture(seed);
    const harness = await createHarness({ groups: [group], tabs }).start();
    const previous = tabs[seed];
    const replacement = { ...previous, id: 500 + seed, url: `https://discovery.invalid/${seed}/replacement` };
    const expected = structuredClone(tabs);
    expected[seed] = replacement;
    harness.failNext('storage.local.set', (values) => values.tabGroupSnapshots?.[10]?.tabs?.some((item) => item.id === replacement.id));
    harness.liveTabs.delete(previous.id);
    harness.liveTabs.set(replacement.id, replacement);
    harness.chrome.tabs.onReplaced.emit(replacement.id, previous.id);
    harness.chrome.tabs.onUpdated.emit(replacement.id, { url: replacement.url }, structuredClone(replacement));
    close(harness, 10);
    await harness.flush();
    assert.deepEqual(saved(harness).map((item) => urls(item.tabs)), [urls(expected)]);
  }],
  ['membership transfer then immediate closure retains exact tabs and linked identity', async (seed) => {
    if (seed >= 3) {
      const { harness, group, tabs } = await linked(seed);
      const migrated = { ...group, id: 900 + seed, windowId: 2, title: `Migrated before close ${seed}` };
      const model = structuredClone(seed % 2 ? tabs : tabs.slice().reverse());
      harness.liveGroups.delete(10);
      harness.liveGroups.set(migrated.id, migrated);
      harness.chrome.tabGroups.onCreated.emit(structuredClone(migrated));
      for (let index = 0; index < model.length; index++) {
        const item = model[index];
        const live = harness.liveTabs.get(item.id);
        harness.chrome.tabs.onDetached.emit(item.id, { oldWindowId: 1, oldPosition: live.index });
        Object.assign(item, { groupId: migrated.id, windowId: 2, index });
        Object.assign(live, { groupId: migrated.id, windowId: 2, index });
        harness.chrome.tabs.onUpdated.emit(item.id, { groupId: migrated.id }, structuredClone(live));
        harness.chrome.tabs.onAttached.emit(item.id, { newWindowId: 2, newPosition: index });
      }
      harness.chrome.tabGroups.onRemoved.emit(group);
      model[seed].url = `https://discovery.invalid/${seed}/migrated-before-close`;
      Object.assign(harness.liveTabs.get(model[seed].id), { url: model[seed].url });
      harness.chrome.tabs.onUpdated.emit(model[seed].id, { url: model[seed].url }, structuredClone(harness.liveTabs.get(model[seed].id)));
      close(harness, migrated.id);
      await harness.flush();
      assert.equal(saved(harness).length, 0, 'whole-group migration keeps its collection association through closure');
      assert.deepEqual(urls(harness.local.savedTabCollections[0].groups[0].tabs), urls(model));
      assert.equal(harness.local.savedTabCollections[0].groups[0].title, migrated.title);
      return;
    }
    const a = fixture(seed), b = fixture(seed, 20, 100);
    const harness = await createHarness({ groups: [a.group, b.group], tabs: [...a.tabs, ...b.tabs] }).start();
    const aItem = harness.liveTabs.get(a.tabs[seed].id), bItem = harness.liveTabs.get(b.tabs[seed].id);
    const fromA = { ...aItem }, fromB = { ...bItem };
    Object.assign(aItem, { groupId: 20, index: fromB.index });
    Object.assign(bItem, { groupId: 10, index: fromA.index });
    harness.chrome.tabs.onUpdated.emit(aItem.id, { groupId: 20 }, structuredClone(aItem));
    harness.chrome.tabs.onUpdated.emit(bItem.id, { groupId: 10 }, structuredClone(bItem));
    const expectedA = a.tabs.map((item) => item.id === fromA.id ? { ...fromB, index: item.index } : item);
    const expectedB = b.tabs.map((item) => item.id === fromB.id ? { ...fromA, index: item.index } : item);
    close(harness, seed & 1 ? 20 : 10);
    close(harness, seed & 1 ? 10 : 20);
    await harness.flush();
    assert.deepEqual(saved(harness).map((item) => urls(item.tabs)).sort(), [urls(expectedA), urls(expectedB)].sort());
  }],
  ['live group closes while its edited snapshot write is suspended', async (seed) => {
    const { group, tabs } = fixture(seed);
    const harness = await createHarness({ groups: [group], tabs }).start();
    const expected = structuredClone(tabs);
    expected[seed].url = `https://discovery.invalid/${seed}/suspended-write`;
    const set = harness.chrome.storage.local.set;
    let once = true;
    harness.chrome.storage.local.set = async (values) => {
      if (once && values.tabGroupSnapshots?.[10]?.tabs?.some((item) => item.url === expected[seed].url)) {
        once = false;
        close(harness, 10);
      }
      return set(values);
    };
    await harness.chrome.tabs.update(expected[seed].id, { url: expected[seed].url });
    await harness.flush();
    assert.equal(once, false);
    assert.deepEqual(saved(harness).map((item) => urls(item.tabs)), [urls(expected)]);
  }],
  ['deleting an origin target immediately before live navigation and closure retains the new work', async (seed) => {
    const { harness, tabs } = await linked(seed);
    const remove = harness.command('deleteCollection', { collectionId: 'collection' });
    const expected = structuredClone(tabs);
    expected[seed].url = `https://discovery.invalid/${seed}/after-delete`;
    await harness.chrome.tabs.update(expected[seed].id, { url: expected[seed].url });
    close(harness, 10);
    assert.equal((await remove).ok, true);
    await harness.flush();
    assert.deepEqual(harness.local.savedTabCollections, []);
    assert.deepEqual(saved(harness).map((item) => urls(item.tabs)), [urls(expected)]);
  }],
  ['partial restore creation failure preserves a tab adopted into another window', async (seed) => {
    const { group, tabs } = fixture(seed);
    const source = { id: 'source', title: group.title, color: group.color, collapsed: false, tabs };
    const harness = await createHarness({ storage: { savedTabGroups: [source] } }).start();
    const create = harness.chrome.tabs.create;
    let count = 0, adopted;
    harness.chrome.tabs.create = async (options) => {
      if (count++ === 2 + seed % 2) {
        adopted = [...harness.liveTabs.values()][seed % harness.liveTabs.size];
        await harness.chrome.tabs.move(adopted.id, { windowId: 2, index: 0 });
        throw new Error('Creation interrupted');
      }
      return create(options);
    };
    const restored = await harness.command('restoreGroup', { windowId: 1, groupId: 'source' });
    assert.equal(restored.ok, false);
    assert.deepEqual([...harness.liveTabs.keys()], [adopted.id]);
    assert.equal(harness.liveTabs.get(adopted.id).windowId, 2);
    assert.deepEqual(saved(harness).map((item) => urls(item.tabs)), [urls(tabs)]);
  }],
  ['query ordering and durable migration handoff recover without depending on native group IDs', async (seed) => {
    if (seed >= 2) {
      const { group: original, tabs } = fixture(seed, 900);
      const sessionId = seed === 2 ? 'test-session' : 'previous-browser-session';
      const source = { ...original, sessionId, tabs: tabs.map((item) => ({ ...item, movedToGroupId: 10 })) };
      const finalTabs = tabs.map((item, index) => ({ ...item, groupId: 10, windowId: 2, index,
        url: index === seed ? `https://discovery.invalid/${seed}/latest-durable-migration` : item.url }));
      const destination = { ...original, id: 10, title: `Final durable destination ${seed}`, windowId: 2,
        sessionId, tabs: finalTabs };
      const snapshots = { 900: source, 10: destination };
      const restoredGroup = { ...destination, id: 700, title: 'Reloaded browser group', tabs: undefined };
      const restoredTabs = finalTabs.map((item, index) => ({ ...item, id: 2000 + index, groupId: 700, title: `Reloaded page ${index}` }));
      const harness = await createHarness({ session: seed === 2 ? { archiveSessionId: sessionId } : {},
        groups: seed === 4 ? [restoredGroup] : [], tabs: seed === 4 ? restoredTabs : [], storage: {
        savedTabCollections: [{ id: 'collection', title: 'Original project', groups: [{ ...original, id: 'entry', tabs }] }],
        tabGroupSnapshots: snapshots,
        activeCollectionGroups: { 900: { collectionId: 'collection', groupId: 'entry', sessionId } }
      } }).start();
      assert.deepEqual(saved(harness), [], 'the latest destination must update its collection instead of becoming a detached archive');
      assert.deepEqual(urls(harness.local.savedTabCollections[0].groups[0].tabs), urls(finalTabs));
      assert.equal(harness.local.savedTabCollections[0].groups[0].title, seed === 4 ? restoredGroup.title : destination.title);
      if (seed === 4) {
        assert.equal(harness.local.activeCollectionGroups[700]?.groupId, 'entry', 'live adoption receives the migrated collection identity');
        assert.deepEqual(urls(harness.local.tabGroupSnapshots[700].tabs), urls(finalTabs));
      } else assert.deepEqual(harness.local.tabGroupSnapshots, {});
      return;
    }
    const { group, tabs } = fixture(seed);
    const harness = await createHarness({ groups: [group], tabs }).start();
    const query = harness.chrome.tabs.query;
    let calls = 0;
    harness.chrome.tabs.query = async (...args) => {
      const result = await query(...args);
      calls++;
      const position = (seed + calls) % Math.max(1, result.length);
      return result.slice(position).reverse().concat(result.slice(0, position).reverse());
    };
    const expected = structuredClone(tabs);
    expected[seed].url = `https://discovery.invalid/${seed}/unordered-query`;
    await harness.chrome.tabs.update(expected[seed].id, { url: expected[seed].url });
    await harness.flush();
    assert.deepEqual(urls(harness.local.tabGroupSnapshots[10].tabs), urls(expected));
    close(harness, 10);
    await harness.flush();
    assert.deepEqual(saved(harness).map((item) => urls(item.tabs)), [urls(expected)]);
  }],
  ['repeated runtime startup signals during a save cannot duplicate or consume its archive twice', async (seed) => {
    const { group, tabs } = fixture(seed);
    const harness = await createHarness({ groups: [group], tabs }).start();
    const set = harness.chrome.storage.local.set;
    let startupCount = 0;
    harness.chrome.storage.local.set = async (values) => {
      if (values.savedTabCollections?.length && !startupCount) {
        for (let index = 0; index < 2 + seed; index++) { startupCount++; harness.chrome.runtime.onStartup.emit(); }
      }
      return set(values);
    };
    const result = await harness.command('saveCollection', { name: `Startup race ${seed}`, windowId: 1, selectedKeys: ['open-10'] });
    assert.equal(result.ok, true, result.error);
    assert.equal(startupCount, 2 + seed);
    assert.equal(harness.local.savedTabCollections.length, 1);
    assert.deepEqual(urls(harness.local.savedTabCollections[0].groups[0].tabs), urls(tabs));
    assert.equal(saved(harness).length, 0);
  }]
];

for (const [name, scenario] of discoveries) {
  for (let seed = 0; seed < 5; seed++) test(`new lifecycle discovery: ${name} [schedule ${seed}]`, () => scenario(seed));
}
