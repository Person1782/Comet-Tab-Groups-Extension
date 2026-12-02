const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness } = require('./chrome-harness');

// Every seed produces a distinct reproducible fixture. Each named case drives
// the shipped worker through public Chrome events/commands, not private helpers.
const palette = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'];
function fixture(seed, { groupId = 10, firstId = 1, count = 2 + seed % 7, windowId = 1 + seed % 2 } = {}) {
  const titles = ['Research', 'Robotics', 'School notes', '旅行', '<Project>', ''];
  const group = {
    id: groupId, title: `${titles[seed % titles.length]}${seed % 6 === 5 ? '' : ` ${seed}`}`,
    color: palette[seed % palette.length], collapsed: Boolean(seed % 2), windowId
  };
  const tabs = Array.from({ length: count }, (_, index) => ({
    id: firstId + index, groupId, windowId, index, active: index === 0,
    title: `Page ${seed}:${index} ${seed % 3 === 0 ? '研究' : 'notes'}`,
    url: `https://matrix.invalid/project-${seed}/page-${index}${['', `?item=${seed}&sort=up`, `#section-${seed}`, '?q=a%20b', '?q=a+b'][seed % 5]}`
  }));
  return { group, tabs };
}
const urls = (tabs) => tabs.map((tab) => tab.url);
const archived = (harness) => harness.local.savedTabGroups ?? [];
const collections = (harness) => harness.local.savedTabCollections ?? [];
const groupedTabs = (harness, id) => [...harness.liveTabs.values()].filter((tab) => tab.groupId === id).sort((a, b) => a.index - b.index);
function savedEntry(seed) {
  const { group, tabs } = fixture(seed);
  return { id: `saved-${seed}`, title: group.title, color: group.color, collapsed: group.collapsed,
    tabs: tabs.map(({ title, url }) => ({ title, url })) };
}
function onlyCollectionGroup(harness) {
  assert.equal(collections(harness).length, 1, 'one collection remains');
  assert.equal(collections(harness)[0].groups.length, 1, 'one intended group remains');
  return collections(harness)[0].groups[0];
}
async function succeeds(harness, action, args) {
  const response = await harness.command(action, args);
  assert.equal(response.ok, true, `${action}: ${response.error ?? ''}`);
  return response.result;
}
async function closeGroup(harness, groupId) {
  const ids = groupedTabs(harness, groupId).map((tab) => tab.id);
  assert.ok(ids.length, 'a live group exists to close');
  await harness.chrome.tabs.remove(ids);
  await harness.flush();
}
function urlCounts(tabs) {
  const counts = {};
  for (const { url } of tabs) {
    const key = new URL(url).href;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}
function expectedUnion(left, right) {
  const counts = urlCounts(left);
  for (const [key, count] of Object.entries(urlCounts(right))) counts[key] = Math.max(counts[key] ?? 0, count);
  return counts;
}

const families = [
  ['autosave edits, additions, removals and closure', async (seed) => {
    const { group, tabs } = fixture(seed);
    const harness = await createHarness({ groups: [group], tabs }).start();
    const changed = `https://matrix.invalid/edited-${seed}?selection=${seed}#current`;
    await harness.chrome.tabs.update(tabs[0].id, { url: changed, title: `Edited ${seed}` });
    const added = await harness.chrome.tabs.create({ windowId: group.windowId, url: `https://matrix.invalid/added-${seed}` });
    await harness.chrome.tabs.group({ groupId: group.id, tabIds: [added.id] });
    if (seed % 2) {
      await harness.chrome.tabs.remove(tabs.at(-1).id);
      await harness.flush();
    }
    await harness.chrome.tabGroups.update(group.id, { title: `Updated ${seed}`, color: palette[(seed + 1) % palette.length] });
    await harness.flush();
    const expected = urls(groupedTabs(harness, group.id));
    assert.deepEqual(urls(harness.local.tabGroupSnapshots[group.id].tabs), expected, 'edits are durable before closure');
    await closeGroup(harness, group.id);
    assert.equal(archived(harness).length, 1);
    assert.deepEqual(urls(archived(harness)[0].tabs), expected);
    assert.equal(archived(harness)[0].title, `Updated ${seed}`);
    assert.deepEqual(harness.local.tabGroupSnapshots, {});
  }],
  ['save, reopen, reuse, edit and close a collection group', async (seed) => {
    const { group, tabs } = fixture(seed);
    const harness = await createHarness({ groups: [group], tabs }).start();
    await succeeds(harness, 'saveCollection', { name: `Project ${seed}`, windowId: group.windowId, selectedKeys: [`open-${group.id}`] });
    const saved = onlyCollectionGroup(harness);
    assert.deepEqual(urls(saved.tabs), urls(tabs));
    assert.equal(groupedTabs(harness, group.id).length, 0);
    assert.equal(archived(harness).length, 0);
    const collectionId = collections(harness)[0].id;
    const opened = await succeeds(harness, 'openCollectionGroup', { collectionId, groupId: saved.id, windowId: group.windowId });
    const reused = await succeeds(harness, 'openCollectionGroup', { collectionId, groupId: saved.id, windowId: 3 - group.windowId });
    assert.equal(reused.reused, true, 'opening an open entry focuses the same copy');
    assert.equal(harness.liveGroups.size, 1);
    const live = groupedTabs(harness, opened.groupId);
    await harness.chrome.tabs.update(live[seed % live.length].id, { url: `https://matrix.invalid/collection-edit-${seed}` });
    await harness.flush();
    const expected = urls(groupedTabs(harness, opened.groupId));
    assert.deepEqual(urls(onlyCollectionGroup(harness).tabs), expected, 'collection autosaves while still open');
    await closeGroup(harness, opened.groupId);
    assert.deepEqual(urls(onlyCollectionGroup(harness).tabs), expected);
    assert.equal(archived(harness).length, 0, 'closing a linked copy does not duplicate it');
  }],
  ['same-session worker restart preserves latest durable edits', async (seed) => {
    const { group, tabs } = fixture(seed);
    const first = await createHarness({ groups: [group], tabs }).start();
    await first.chrome.tabs.update(tabs[0].id, { url: `https://matrix.invalid/worker-edit-${seed}`, title: `Worker ${seed}` });
    await first.flush();
    const expected = urls(groupedTabs(first, group.id));
    const restarted = await createHarness({ storage: first.local, session: first.session,
      groups: [...first.liveGroups.values()], tabs: [...first.liveTabs.values()] }).start();
    assert.equal(archived(restarted).length, 0, 'still-open tabs are not archived by worker restart');
    assert.deepEqual(urls(restarted.local.tabGroupSnapshots[group.id].tabs), expected);
    await closeGroup(restarted, group.id);
    assert.equal(archived(restarted).length, 1);
    assert.deepEqual(urls(archived(restarted)[0].tabs), expected);
  }],
  ['computer-style restart recovers a missed close once despite transient failure', async (seed) => {
    const { group, tabs } = fixture(seed);
    const first = await createHarness({ groups: [group], tabs }).start();
    const restarted = createHarness({ storage: first.local, session: {} });
    restarted.failNext(['storage.local.get', 'storage.local.set', 'storage.session.set', 'tabs.query'][seed % 4]);
    await restarted.start();
    restarted.chrome.alarms.onAlarm.emit({ name: 'tab-archive-autosave' });
    await restarted.flush();
    const again = await createHarness({ storage: restarted.local, session: {} }).start();
    const third = await createHarness({ storage: again.local, session: {} }).start();
    assert.equal(archived(third).length, 1, 'repeated recovery must not create copies');
    assert.deepEqual(urls(archived(third)[0].tabs), urls(tabs));
    assert.deepEqual(third.local.tabGroupSnapshots, {});
  }],
  ['browser session restore adopts changed native IDs and collection identity', async (seed) => {
    const source = savedEntry(seed);
    const first = await createHarness({ storage: { savedTabCollections: [{ id: `collection-${seed}`, title: `Project ${seed}`, groups: [source] }] } }).start();
    const args = { collectionId: `collection-${seed}`, groupId: source.id, windowId: 1 + seed % 2 };
    const opened = await succeeds(first, 'openCollectionGroup', args);
    const restoredGroup = { ...first.liveGroups.get(opened.groupId), id: 900 + seed, title: `Restored ${seed}`, color: palette[(seed + 2) % palette.length] };
    const oldTabs = groupedTabs(first, opened.groupId);
    const restoredTabs = (seed % 2 ? oldTabs.slice().reverse() : oldTabs).map((tab, index) => ({
      ...tab, id: 2000 + index, groupId: restoredGroup.id, index, title: `Reloaded ${seed}:${index}`
    }));
    const restarted = await createHarness({ storage: first.local, session: {}, groups: [restoredGroup], tabs: restoredTabs }).start();
    assert.equal(restarted.local.activeCollectionGroups[restoredGroup.id]?.groupId, source.id);
    assert.equal(archived(restarted).length, 0);
    const reused = await succeeds(restarted, 'openCollectionGroup', args);
    assert.equal(reused.reused, true);
    await restarted.chrome.tabs.update(restoredTabs[seed % restoredTabs.length].id, { url: `https://matrix.invalid/after-browser-restart-${seed}` });
    await restarted.flush();
    const expected = urls(groupedTabs(restarted, restoredGroup.id));
    await closeGroup(restarted, restoredGroup.id);
    assert.deepEqual(urls(onlyCollectionGroup(restarted).tabs), expected);
    assert.equal(archived(restarted).length, 0);
  }],
  ['failed collection storage never closes tabs before a successful retry', async (seed) => {
    const { group, tabs } = fixture(seed);
    const harness = await createHarness({ groups: [group], tabs }).start();
    harness.failNext('storage.local.set', (values) => values.savedTabCollections?.length > 0, `Storage failure ${seed}`);
    const args = { name: `Safe project ${seed}`, windowId: group.windowId, selectedKeys: [`open-${group.id}`, `open-${group.id}`] };
    const failure = await harness.command('saveCollection', args);
    assert.equal(failure.ok, false);
    assert.match(failure.error, /Storage failure/);
    assert.deepEqual(urls(groupedTabs(harness, group.id)), urls(tabs));
    assert.equal(collections(harness).length, 0);
    assert.equal(harness.calls.some((call) => call.name === 'tabs.remove'), false);
    await succeeds(harness, 'saveCollection', args);
    assert.deepEqual(urls(onlyCollectionGroup(harness).tabs), urls(tabs));
    assert.equal(groupedTabs(harness, group.id).length, 0);
    assert.equal(archived(harness).length, 0);
  }],
  ['restore failure rolls back created tabs and retains a retryable archive', async (seed) => {
    const source = savedEntry(seed);
    const harness = await createHarness({ storage: { savedTabGroups: [source] } }).start();
    const failureAPI = ['tabs.create', 'tabs.group', 'tabGroups.update', 'storage.local.set'][seed % 4];
    harness.failNext(failureAPI, failureAPI === 'storage.local.set' ? (values) => values.savedTabGroups?.length === 0 : () => true);
    const args = { groupId: source.id, windowId: 1 + seed % 2 };
    const failure = await harness.command('restoreGroup', args);
    assert.equal(failure.ok, false);
    assert.equal(archived(harness).length, 1);
    assert.deepEqual(urls(archived(harness)[0].tabs), urls(source.tabs));
    assert.equal(harness.liveTabs.size, 0, 'rollback cleans up tabs created by failed restore');
    await succeeds(harness, 'restoreGroup', args);
    assert.equal(archived(harness).length, 0);
    assert.equal(harness.liveGroups.size, 1);
    assert.deepEqual(urls([...harness.liveTabs.values()]), urls(source.tabs));
  }],
  ['near-duplicate closures merge without losing differing tabs', async (seed) => {
    const left = fixture(seed, { count: 5 + seed % 5 });
    const right = fixture(seed, { groupId: 20, firstId: 101, count: left.tabs.length, windowId: left.group.windowId });
    right.group.title = left.group.title;
    if (seed % 4 === 0) right.tabs.reverse().forEach((tab, index) => { tab.index = index; });
    if (seed % 4 === 1) right.tabs.pop();
    if (seed % 4 === 2) right.tabs.push({ ...right.tabs[0], id: 150, index: right.tabs.length, url: `https://matrix.invalid/extra-${seed}` });
    if (seed % 4 === 3) right.tabs.at(-1).url = `https://matrix.invalid/replacement-${seed}`;
    const expected = expectedUnion(left.tabs, right.tabs);
    const harness = await createHarness({ groups: [left.group, right.group], tabs: [...left.tabs, ...right.tabs] }).start();
    await closeGroup(harness, left.group.id);
    await closeGroup(harness, right.group.id);
    assert.equal(archived(harness).length, 1, 'essentially matching groups become one archive');
    assert.deepEqual(urlCounts(archived(harness)[0].tabs), expected, 'all differing URLs are retained');
    const restarted = await createHarness({ storage: harness.local, session: {} }).start();
    assert.equal(archived(restarted).length, 1);
    assert.deepEqual(urlCounts(archived(restarted)[0].tabs), expected);
    await succeeds(restarted, 'restoreGroup', { groupId: archived(restarted)[0].id, windowId: 1 });
    assert.deepEqual(urlCounts([...restarted.liveTabs.values()]), expected, 'the complete merged union can be restored');
  }],
  ['unrelated groups retain meaningful URL differences despite matching names', async (seed) => {
    const left = fixture(seed);
    const right = fixture(seed, { groupId: 20, firstId: 101, count: left.tabs.length, windowId: left.group.windowId });
    right.tabs.forEach((tab, index) => {
      const variants = [
        `https://matrix.invalid/project-${seed}/page-${index}?account=other`,
        `${left.tabs[index].url.split('#')[0]}#different-${seed}`,
        `http://matrix.invalid/project-${seed}/page-${index}`,
        `https://matrix.invalid/project-${seed}/page-${index}/`
      ];
      tab.url = variants[seed % variants.length];
    });
    const harness = await createHarness({ groups: [left.group, right.group], tabs: [...left.tabs, ...right.tabs] }).start();
    await closeGroup(harness, left.group.id);
    await closeGroup(harness, right.group.id);
    assert.equal(archived(harness).length, 2, 'same titles alone must not merge different groups');
    assert.deepEqual(archived(harness).map((group) => urls(group.tabs)).sort(), [urls(left.tabs), urls(right.tabs)].sort());
    const restarted = await createHarness({ storage: harness.local, session: {} }).start();
    assert.equal(archived(restarted).length, 2);
    assert.deepEqual(archived(restarted).map((group) => urls(group.tabs)).sort(), [urls(left.tabs), urls(right.tabs)].sort());
  }],
  ['ungrouping or moving live tabs does not archive them as closed', async (seed) => {
    const linked = Boolean(seed % 2);
    let harness, groupId, windowId;
    if (linked) {
      const source = savedEntry(seed);
      harness = await createHarness({ storage: { savedTabCollections: [{ id: 'collection', title: `Live ${seed}`, groups: [source] }] } }).start();
      windowId = 1 + seed % 2;
      groupId = (await succeeds(harness, 'openCollectionGroup', { collectionId: 'collection', groupId: source.id, windowId })).groupId;
    } else {
      const fixtureData = fixture(seed);
      windowId = fixtureData.group.windowId;
      groupId = fixtureData.group.id;
      harness = await createHarness({ groups: [fixtureData.group], tabs: fixtureData.tabs }).start();
    }
    const live = groupedTabs(harness, groupId);
    await harness.chrome.tabs.update(live[0].id, { url: `https://matrix.invalid/still-live-${seed}` });
    await harness.flush();
    const expected = urls(groupedTabs(harness, groupId));
    if (seed % 4 < 2) await harness.chrome.tabs.ungroup(live.map((tab) => tab.id));
    else await harness.chrome.tabs.move(live.map((tab) => tab.id), { windowId: 3 - windowId, index: 0 });
    await harness.flush();
    assert.equal(archived(harness).length, 0, 'surviving ungrouped or moved tabs are not closed archives');
    assert.equal(harness.liveTabs.size, live.length);
    assert.deepEqual(urls([...harness.liveTabs.values()]), expected);
    if (linked) assert.deepEqual(urls(onlyCollectionGroup(harness).tabs), expected, 'detaching preserves latest collection edits');
    assert.deepEqual(harness.local.activeCollectionGroups, {});
  }]
];

for (const [family, scenario] of families) {
  for (let seed = 0; seed < 100; seed++) test(`phase 1 matrix: ${family} [seed ${seed}]`, () => scenario(seed));
}
