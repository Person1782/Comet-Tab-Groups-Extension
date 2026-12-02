const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness } = require('./chrome-harness');

// 10 families x 196 schedules = 1,960 new cases. The model owns its order;
// the Chrome simulation is updated separately so assertions do not echo queries.
const palette = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'];
function random(seed) {
  let value = (seed + 1) * 2654435761 >>> 0;
  return (max) => { value ^= value << 13; value ^= value >>> 17; value ^= value << 5; return (value >>> 0) % max; };
}
function fixture(seed, groupId = 10, firstId = 1, windowId = 1) {
  const count = 3 + seed % 7;
  const group = { id: groupId, title: `Lifecycle ${seed}`, windowId, color: palette[seed % 9], collapsed: Boolean(seed & 1) };
  const tabs = Array.from({ length: count }, (_, index) => ({
    id: firstId + index, groupId, windowId, index, title: `Page ${seed}:${index}`,
    url: `https://lifecycle.invalid/${seed}/page-${index}?view=${seed % 11}#part-${index % 3}`
  }));
  return { group, tabs };
}
const urls = (tabs) => tabs.map((tab) => tab.url);
const saved = (harness) => harness.local.savedTabGroups ?? [];
const content = ({ title, color, collapsed, tabs }) => ({ title, color, collapsed, tabs });
const snapshot = (group, tabs, sessionId = 'test-session') => ({ ...group, tabs, sessionId });
function reindex(harness, model) {
  for (let index = 0; index < model.length; index++) {
    model[index].index = index;
    const live = harness.liveTabs.get(model[index].id);
    if (live) live.index = index;
  }
}
function moveModel(harness, model, fromIndex, toIndex) {
  const [item] = model.splice(fromIndex, 1);
  model.splice(toIndex, 0, item);
  reindex(harness, model);
  harness.chrome.tabs.onMoved.emit(item.id, { windowId: item.windowId, fromIndex, toIndex });
}
function disappear(harness, groupId, windowClosing = false) {
  const group = structuredClone(harness.liveGroups.get(groupId));
  for (const tab of [...harness.liveTabs.values()].filter((item) => item.groupId === groupId)) {
    harness.liveTabs.delete(tab.id);
    harness.chrome.tabs.onRemoved.emit(tab.id, { windowId: tab.windowId, isWindowClosing: windowClosing });
  }
  harness.liveGroups.delete(groupId);
  harness.chrome.tabGroups.onRemoved.emit(group);
  if (windowClosing) harness.chrome.windows.onRemoved.emit(group.windowId);
}
async function success(harness, action, args) {
  const result = await harness.command(action, args);
  assert.equal(result.ok, true, result.error);
  return result.result;
}
async function makeLinked(seed, two = false) {
  const first = fixture(seed);
  const second = fixture(seed, 20, 101);
  second.tabs.at(-1).url += '&second-copy';
  const entries = [{ id: 'entry-a', ...content({ ...first.group, tabs: first.tabs }) }];
  if (two) entries.push({ id: 'entry-b', ...content({ ...second.group, tabs: second.tabs }) });
  const origins = { 10: { collectionId: 'collection', groupId: 'entry-a', sessionId: 'test-session' } };
  const snapshots = { 10: snapshot(first.group, first.tabs) };
  if (two) {
    origins[20] = { collectionId: 'collection', groupId: 'entry-b', sessionId: 'test-session' };
    snapshots[20] = snapshot(second.group, second.tabs);
  }
  const harness = await createHarness({
    groups: two ? [first.group, second.group] : [first.group], tabs: two ? [...first.tabs, ...second.tabs] : first.tabs,
    storage: { savedTabCollections: [{ id: 'collection', title: `Linked ${seed}`, groups: entries }],
      activeCollectionGroups: origins, tabGroupSnapshots: snapshots }
  }).start();
  return { harness, first, second };
}

const families = [
  ['model sequence with repeated edits additions deletions and reordered checkpoints', async (seed) => {
    const { group, tabs } = fixture(seed);
    const pick = random(seed);
    let harness = await createHarness({ groups: [group], tabs }).start();
    const model = structuredClone(tabs);
    for (let step = 0; step < 8 + seed % 8; step++) {
      const operation = pick(5);
      if (operation === 0) {
        const item = model[pick(model.length)];
        item.url = `https://lifecycle.invalid/${seed}/edit-${step}?token=${pick(10000)}`;
        item.title = `Edit ${step}`;
        await harness.chrome.tabs.update(item.id, { url: item.url, title: item.title });
      } else if (operation === 1) {
        moveModel(harness, model, pick(model.length), pick(model.length));
      } else if (operation === 2 && model.length > 2) {
        const [item] = model.splice(pick(model.length), 1);
        await harness.chrome.tabs.remove(item.id);
        reindex(harness, model);
      } else if (operation === 3) {
        const created = await harness.chrome.tabs.create({ windowId: 1, url: `https://lifecycle.invalid/${seed}/add-${step}` });
        await harness.chrome.tabs.group({ groupId: 10, tabIds: created.id });
        model.push({ ...created, groupId: 10 });
        reindex(harness, model);
      } else await harness.chrome.tabGroups.update(10, { title: `Model ${seed}:${step}`, color: palette[pick(9)] });
      await harness.flush();
      assert.deepEqual(urls(harness.local.tabGroupSnapshots[10].tabs), urls(model), `durable checkpoint ${step}`);
      if (step === 3 && seed % 3 === 0) harness = await createHarness({ storage: harness.local, session: harness.session,
        groups: [...harness.liveGroups.values()], tabs: [...harness.liveTabs.values()] }).start();
    }
    disappear(harness, 10);
    await harness.flush();
    assert.equal(saved(harness).length, 1);
    assert.deepEqual(urls(saved(harness)[0].tabs), urls(model));
  }],
  ['unflushed multi-move and navigation burst survives transient write then closure', async (seed) => {
    const { group, tabs } = fixture(seed);
    const harness = await createHarness({ groups: [group], tabs }).start();
    const model = structuredClone(tabs);
    const pick = random(seed + 700);
    if (seed % 3 === 0) harness.failNext('storage.local.set');
    for (let step = 0; step < 2 + seed % 6; step++) moveModel(harness, model, pick(model.length), pick(model.length));
    const changed = model[pick(model.length)];
    changed.url = `https://lifecycle.invalid/${seed}/burst-final`;
    Object.assign(harness.liveTabs.get(changed.id), { url: changed.url });
    harness.chrome.tabs.onUpdated.emit(changed.id, { url: changed.url }, structuredClone(harness.liveTabs.get(changed.id)));
    disappear(harness, 10, Boolean(seed & 1));
    await harness.flush();
    assert.deepEqual(saved(harness).map((item) => urls(item.tabs)), [urls(model)]);
  }],
  ['slow closing window interleaves removals metadata and navigation in another window', async (seed) => {
    const first = fixture(seed);
    const other = fixture(seed + 10000, 20, 101, 2);
    const harness = await createHarness({ groups: [first.group, other.group], tabs: [...first.tabs, ...other.tabs] }).start();
    const removed = first.tabs[seed % first.tabs.length];
    harness.liveTabs.delete(removed.id);
    harness.chrome.tabs.onRemoved.emit(removed.id, { windowId: 1, isWindowClosing: true });
    await harness.flush();
    const otherModel = structuredClone(other.tabs);
    const [individual] = otherModel.splice(seed % otherModel.length, 1);
    await harness.chrome.tabs.remove(individual.id);
    reindex(harness, otherModel);
    await harness.flush();
    otherModel[0].url = `https://lifecycle.invalid/${seed}/other-window-edit`;
    await harness.chrome.tabs.update(otherModel[0].id, { url: otherModel[0].url });
    await harness.chrome.tabGroups.update(20, { color: palette[(seed + 4) % 9] });
    disappear(harness, 10, true);
    await harness.flush();
    assert.deepEqual(urls(saved(harness)[0].tabs), urls(first.tabs), 'slow window closure preserves its whole pre-close group');
    disappear(harness, 20);
    await harness.flush();
    const otherArchive = saved(harness).find((item) => item.tabs.some((tab) => tab.url === otherModel[0].url));
    assert.deepEqual(urls(otherArchive.tabs), urls(otherModel));
  }],
  ['simultaneous partial ungroup and closed siblings keep only genuinely closed tabs', async (seed) => {
    const { group, tabs } = fixture(seed);
    const harness = await createHarness({ groups: [group], tabs }).start();
    const survivors = tabs.filter((_, index) => (index + seed) % 3 === 0);
    const survivorIds = new Set(survivors.map((item) => item.id));
    const closed = tabs.filter((item) => !survivorIds.has(item.id));
    for (const item of survivors) {
      const live = harness.liveTabs.get(item.id);
      live.groupId = -1;
      harness.chrome.tabs.onUpdated.emit(item.id, { groupId: -1 }, structuredClone(live));
    }
    for (const item of closed) {
      harness.liveTabs.delete(item.id);
      harness.chrome.tabs.onRemoved.emit(item.id, { windowId: 1, isWindowClosing: false });
    }
    harness.liveGroups.delete(10);
    harness.chrome.tabGroups.onRemoved.emit(group);
    await harness.flush();
    assert.deepEqual(saved(harness).map((item) => urls(item.tabs)), [urls(closed)]);
    assert.deepEqual([...harness.liveTabs.keys()].sort((a, b) => a - b), [...survivorIds].sort((a, b) => a - b));
    const restarted = await createHarness({ storage: harness.local, session: harness.session, tabs: [...harness.liveTabs.values()] }).start();
    assert.deepEqual(saved(restarted).map((item) => urls(item.tabs)), [urls(closed)]);
  }],
  ['partial cross-window transfer races sibling closures and removal reconciliation', async (seed) => {
    const { group, tabs } = fixture(seed);
    const harness = await createHarness({ groups: [group], tabs }).start();
    const survivors = tabs.filter((_, index) => (index + seed) % 2 === 0);
    const ids = new Set(survivors.map((item) => item.id));
    for (const item of survivors) {
      harness.chrome.tabs.onDetached.emit(item.id, { oldWindowId: 1, oldPosition: item.index });
      Object.assign(harness.liveTabs.get(item.id), { groupId: -1, windowId: 2, index: survivors.indexOf(item) });
      harness.chrome.tabs.onAttached.emit(item.id, { newWindowId: 2, newPosition: survivors.indexOf(item) });
    }
    const closed = tabs.filter((item) => !ids.has(item.id));
    for (const item of closed) {
      harness.liveTabs.delete(item.id);
      harness.chrome.tabs.onRemoved.emit(item.id, { windowId: 1, isWindowClosing: false });
    }
    harness.liveGroups.delete(10);
    harness.chrome.tabGroups.onRemoved.emit(group);
    await harness.flush();
    assert.deepEqual(saved(harness).map((item) => urls(item.tabs)), [urls(closed)]);
    assert.ok([...harness.liveTabs.values()].every((item) => item.windowId === 2 && item.groupId === -1));
  }],
  ['worker restart before removal debounce settles excludes deliberately closed individual tabs', async (seed) => {
    const { harness: first } = await makeLinked(seed);
    const original = [...first.liveTabs.values()].filter((item) => item.groupId === 10);
    const removed = original[seed % original.length];
    await first.chrome.tabs.remove(removed.id);
    const remaining = original.filter((item) => item.id !== removed.id);
    reindex(first, remaining);
    const edit = remaining[(seed + 1) % remaining.length];
    await first.chrome.tabs.update(edit.id, { url: `https://lifecycle.invalid/${seed}/before-debounce` });
    edit.url = `https://lifecycle.invalid/${seed}/before-debounce`;
    await first.flush({ runTimers: false });
    const restarted = await createHarness({ storage: first.local, session: first.session,
      groups: [...first.liveGroups.values()], tabs: [...first.liveTabs.values()] }).start();
    assert.deepEqual(urls(restarted.local.tabGroupSnapshots[10].tabs), urls(remaining));
    disappear(restarted, 10);
    await restarted.flush();
    assert.equal(saved(restarted).length, 0);
    assert.deepEqual(urls(restarted.local.savedTabCollections[0].groups[0].tabs), urls(remaining));
  }],
  ['query-time navigation and closure reconcile against a stale in-flight tab result', async (seed) => {
    const { group, tabs } = fixture(seed);
    const harness = await createHarness({ groups: [group], tabs }).start();
    const expected = structuredClone(tabs);
    const changed = expected[seed % expected.length];
    changed.url = `https://lifecycle.invalid/${seed}/query-interleave`;
    const query = harness.chrome.tabs.query;
    let armed = true;
    harness.chrome.tabs.query = async (options) => {
      const result = await query(options);
      if (armed && Object.keys(options ?? {}).length === 0) {
        armed = false;
        Object.assign(harness.liveTabs.get(changed.id), { url: changed.url });
        harness.chrome.tabs.onUpdated.emit(changed.id, { url: changed.url }, structuredClone(harness.liveTabs.get(changed.id)));
        disappear(harness, 10, seed % 3 === 0);
      }
      return result;
    };
    harness.chrome.alarms.onAlarm.emit({ name: 'tab-archive-autosave' });
    await harness.flush();
    assert.equal(armed, false);
    assert.deepEqual(saved(harness).map((item) => urls(item.tabs)), [urls(expected)]);
  }],
  ['whole linked group ID migration preserves identity through immediate metadata and navigation', async (seed) => {
    const { harness, first } = await makeLinked(seed);
    const old = structuredClone(harness.liveGroups.get(10));
    const migrated = { ...old, id: 400 + seed, windowId: 2, title: `Migrated ${seed}` };
    harness.liveGroups.delete(10);
    harness.liveGroups.set(migrated.id, migrated);
    const model = structuredClone(first.tabs);
    for (const item of model) {
      Object.assign(item, { groupId: migrated.id, windowId: 2 });
      Object.assign(harness.liveTabs.get(item.id), { groupId: migrated.id, windowId: 2 });
      harness.chrome.tabs.onDetached.emit(item.id, { oldWindowId: 1, oldPosition: item.index });
    }
    harness.chrome.tabGroups.onRemoved.emit(old);
    harness.chrome.tabGroups.onCreated.emit(structuredClone(migrated));
    for (const item of model) harness.chrome.tabs.onAttached.emit(item.id, { newWindowId: 2, newPosition: item.index });
    const changed = model[seed % model.length];
    changed.url = `https://lifecycle.invalid/${seed}/migrated-edit`;
    await harness.chrome.tabs.update(changed.id, { url: changed.url });
    await harness.flush();
    assert.equal(harness.local.activeCollectionGroups[migrated.id]?.groupId, 'entry-a');
    assert.equal(harness.local.activeCollectionGroups[10], undefined);
    disappear(harness, migrated.id);
    await harness.flush();
    assert.deepEqual(urls(harness.local.savedTabCollections[0].groups[0].tabs), urls(model));
    assert.equal(saved(harness).length, 0);
  }],
  ['merged sibling histories survive divergent edits staggered closures and an authoritative reopen', async (seed) => {
    const { harness } = await makeLinked(seed, true);
    assert.equal(harness.local.savedTabCollections[0].groups.length, 1);
    const originalURLs = new Set(harness.local.savedTabCollections[0].groups[0].tabs.map((item) => item.url));
    const copies = [10, 20];
    if (seed & 1) copies.reverse();
    for (const id of copies) {
      const members = [...harness.liveTabs.values()].filter((item) => item.groupId === id);
      const item = members[(seed + id) % members.length];
      const edited = `https://lifecycle.invalid/${seed}/copy-${id}-edit`;
      await harness.chrome.tabs.update(item.id, { url: edited });
      originalURLs.add(edited);
      await harness.flush();
      disappear(harness, id);
      await harness.flush();
    }
    assert.deepEqual(new Set(harness.local.savedTabCollections[0].groups[0].tabs.map((item) => item.url)), originalURLs);
    const entry = harness.local.savedTabCollections[0].groups[0];
    const opened = await success(harness, 'openCollectionGroup', { collectionId: 'collection', groupId: entry.id, windowId: 2 });
    const live = [...harness.liveTabs.values()].filter((item) => item.groupId === opened.groupId).sort((a, b) => a.index - b.index);
    const [removed] = live.splice(seed % live.length, 1);
    await harness.chrome.tabs.remove(removed.id);
    reindex(harness, live);
    await harness.flush();
    disappear(harness, opened.groupId);
    await harness.flush();
    assert.deepEqual(urls(harness.local.savedTabCollections[0].groups[0].tabs), urls(live));
  }],
  ['failed restore preserves a user-regrouped tab without archiving rolled-back siblings', async (seed) => {
    const { group, tabs } = fixture(seed);
    const source = { id: 'source', ...content({ ...group, tabs }) };
    const harness = await createHarness({ storage: { savedTabGroups: [source] } }).start();
    const update = harness.chrome.tabGroups.update;
    let adoptedId, adoptedGroup;
    harness.chrome.tabGroups.update = async (id, changes) => {
      await update(id, changes);
      const members = [...harness.liveTabs.values()].filter((item) => item.groupId === id);
      adoptedId = members[seed % members.length].id;
      adoptedGroup = await harness.chrome.tabs.group({ tabIds: [adoptedId], createProperties: { windowId: 1 } });
      throw new Error('Metadata step interrupted after user regrouping');
    };
    const response = await harness.command('restoreGroup', { groupId: 'source', windowId: 1 });
    assert.equal(response.ok, false);
    assert.match(response.error, /left open/);
    assert.deepEqual([...harness.liveTabs.keys()], [adoptedId]);
    assert.equal(harness.liveTabs.get(adoptedId).groupId, adoptedGroup);
    assert.deepEqual(saved(harness).map((item) => urls(item.tabs)), [urls(tabs)]);
    disappear(harness, adoptedGroup);
    await harness.flush();
    assert.equal(saved(harness).length, 2, 'only the user-adopted single-tab group becomes another archive');
  }]
];

for (const [family, scenario] of families) {
  for (let seed = 0; seed < 196; seed++) test(`new lifecycle adversary: ${family} [schedule ${seed}]`, () => scenario(seed));
}
