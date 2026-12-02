const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness } = require('./chrome-harness');

const colors = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'];
function entry(seed, id = 'a', count = 2 + seed % 5) {
  const suffixes = ['', `?account=${seed}&q=a+b`, `#section-${seed}`, '?q=a%20b', '/'];
  return { id, title: `${['Research', 'Robotics', '旅行', '<Notes>'][seed % 4]} ${seed} ${id}`,
    color: colors[seed % colors.length], collapsed: Boolean(seed % 2),
    tabs: Array.from({ length: count }, (_, index) => ({ title: `Page ${seed}:${id}:${index}`,
      url: `https://transactions.invalid/${seed}/${id}/${index}${suffixes[seed % suffixes.length]}` })) };
}
function liveFixture(seed, source = entry(seed), id = 10) {
  const windowId = 1 + seed % 2;
  return { group: { id, windowId, title: source.title, color: source.color, collapsed: source.collapsed },
    tabs: source.tabs.map((tab, index) => ({ ...tab, id: id * 100 + index, groupId: id, windowId, index })) };
}
const groupsSaved = (h) => h.local.savedTabGroups ?? [];
const collections = (h) => h.local.savedTabCollections ?? [];
const liveInGroup = (h, id) => [...h.liveTabs.values()].filter((tab) => tab.groupId === id).sort((a, b) => a.index - b.index);
const urls = (tabs) => tabs.map((tab) => tab.pendingUrl || tab.url);
function archiveEntries(h) {
  return [...groupsSaved(h), ...collections(h).flatMap((collection) => collection.groups), ...Object.values(h.local.tabGroupSnapshots ?? {})];
}
function allRecoverableURLs(h) { return archiveEntries(h).flatMap((group) => urls(group.tabs)).concat(urls([...h.liveTabs.values()])); }
function retained(h, expected, message = 'original tab addresses remain durable or live') {
  const available = new Set(allRecoverableURLs(h));
  for (const url of expected) assert.ok(available.has(url), `${message}: ${url}`);
}
async function ok(h, action, args = {}) {
  const result = await h.command(action, args);
  assert.equal(result.ok, true, `${action}: ${result.error ?? ''}`);
  return result.result;
}
async function close(h, id) {
  const ids = liveInGroup(h, id).map((tab) => tab.id);
  if (ids.length) await h.chrome.tabs.remove(ids);
  await h.flush();
}
function intercept(h, path, callback, { nth = 1, after = false } = {}) {
  const segments = path.split('.');
  const name = segments.pop();
  const owner = segments.reduce((object, key) => object[key], h.chrome);
  const original = owner[name];
  let calls = 0, fired = false;
  owner[name] = async (...args) => {
    const selected = ++calls === nth;
    if (selected && !after) { fired = true; await callback(args); }
    const result = await original(...args);
    if (selected && after) { fired = true; await callback(args, result); }
    return result;
  };
  return () => assert.equal(fired, true, `the ${path} boundary was exercised`);
}
async function openSource(seed, source = entry(seed)) {
  const h = await createHarness({ storage: { savedTabCollections: [{ id: 'collection', title: `Project ${seed}`, groups: [source] }] } }).start();
  const opened = await ok(h, 'openCollectionGroup', { collectionId: 'collection', groupId: source.id, windowId: 1 + seed % 2 });
  return { h, source, groupId: opened.groupId };
}
function collectionSource(h) {
  assert.equal(collections(h).length, 1);
  assert.equal(collections(h)[0].groups.length, 1);
  return collections(h)[0].groups[0];
}

const families = [
  ['save rejects precommit API failures without closing a tab', async (seed) => {
    const source = entry(seed), live = liveFixture(seed, source);
    const h = await createHarness({ groups: [live.group], tabs: live.tabs }).start();
    const path = ['storage.local.get', 'windows.get', 'tabs.query', 'tabGroups.query', 'storage.local.set'][seed % 5];
    const hit = intercept(h, path, () => { throw new Error(`Before commit ${seed}`); });
    const response = await h.command('saveCollection', { name: `Safe ${seed}`, windowId: live.group.windowId, selectedKeys: ['open-10'] });
    hit();
    assert.equal(response.ok, false);
    assert.equal(h.calls.some((call) => call.name === 'tabs.remove'), false);
    assert.deepEqual(urls(liveInGroup(h, 10)), urls(source.tabs));
    assert.equal(collections(h).length, 0);
    retained(h, urls(source.tabs));
  }],
  ['save survives each postcommit failure with the complete archive durable', async (seed) => {
    const source = entry(seed), live = liveFixture(seed, source);
    const h = await createHarness({ groups: [live.group], tabs: live.tabs }).start();
    const boundaries = [['tabs.query', 2], ['tabs.create', 1], ['tabs.get', 1 + seed % source.tabs.length], ['tabs.remove', 1 + seed % source.tabs.length],
      ['storage.local.get', 2], ['tabs.query', 3], ['tabGroups.query', 2], ['storage.local.set', 2]];
    const [path, nth] = boundaries[seed % boundaries.length];
    const hit = intercept(h, path, () => { throw new Error(`After commit ${seed}`); }, { nth });
    const response = await h.command('saveCollection', { name: `Committed ${seed}`, windowId: live.group.windowId, selectedKeys: ['open-10'] });
    hit();
    assert.equal(response.ok, true, response.error);
    assert.deepEqual(urls(collectionSource(h).tabs), urls(source.tabs));
    retained(h, urls(source.tabs));
    const write = h.calls.findIndex((call) => call.name === 'storage.local.set' && call.args[0].savedTabCollections?.length);
    const remove = h.calls.findIndex((call) => call.name === 'tabs.remove');
    if (remove >= 0) assert.ok(write >= 0 && write < remove, 'archive write precedes every intentional close');
  }],
  ['navigation during collection capture or commit preserves both addresses', async (seed) => {
    const source = entry(seed), live = liveFixture(seed, source), target = live.tabs[seed % live.tabs.length];
    const h = await createHarness({ groups: [live.group], tabs: live.tabs }).start();
    const changed = `https://transactions.invalid/user-navigation/${seed}`;
    const points = [['tabs.query', true], ['storage.local.set', false], ['storage.local.set', true], ['tabs.get', false]];
    const [path, after] = points[seed % points.length];
    const hit = intercept(h, path, () => h.chrome.tabs.update(target.id, { url: changed, title: `User ${seed}` }), { after,
      nth: path === 'tabs.get' ? 1 + seed % live.tabs.length : 1 });
    await ok(h, 'saveCollection', { name: `Navigation ${seed}`, windowId: live.group.windowId, selectedKeys: ['open-10'] });
    hit();
    retained(h, urls(source.tabs));
    assert.equal(h.liveTabs.get(target.id)?.url, changed, 'navigated tab stays open');
    assert.deepEqual(urls(collectionSource(h).tabs), urls(source.tabs));
    await close(h, 10);
    retained(h, [changed, ...urls(source.tabs)]);
  }],
  ['moving a tab during collection commit leaves moved work open', async (seed) => {
    const source = entry(seed), live = liveFixture(seed, source), target = live.tabs[seed % live.tabs.length];
    const h = await createHarness({ groups: [live.group], tabs: live.tabs }).start();
    const points = [['tabs.query', true], ['storage.local.set', false], ['storage.local.set', true], ['tabs.get', false]];
    const [path, after] = points[seed % points.length];
    const hit = intercept(h, path, () => h.chrome.tabs.move(target.id, { windowId: 3 - live.group.windowId, index: seed % 3 }), { after,
      nth: path === 'tabs.get' ? 1 + seed % live.tabs.length : 1 });
    await ok(h, 'saveCollection', { name: `Moving ${seed}`, windowId: live.group.windowId, selectedKeys: ['open-10'] });
    hit();
    assert.equal(h.liveTabs.get(target.id)?.windowId, 3 - live.group.windowId);
    retained(h, urls(source.tabs));
    assert.deepEqual(urls(collectionSource(h).tabs), urls(source.tabs));
  }],
  ['user closure during collection setup cannot drop captured pages', async (seed) => {
    const source = entry(seed), live = liveFixture(seed, source), target = live.tabs[seed % live.tabs.length];
    const h = await createHarness({ groups: [live.group], tabs: live.tabs }).start();
    const points = [['tabs.query', true], ['storage.local.set', false], ['storage.local.set', true]];
    const [path, after] = points[seed % points.length];
    const hit = intercept(h, path, () => h.chrome.tabs.remove(target.id), { after });
    await ok(h, 'saveCollection', { name: `Closing ${seed}`, windowId: live.group.windowId, selectedKeys: ['open-10'] });
    hit();
    assert.deepEqual(urls(collectionSource(h).tabs), urls(source.tabs));
    assert.equal(liveInGroup(h, 10).length, 0);
    retained(h, urls(source.tabs));
  }],
  ['restore faults at setup and commit boundaries retain a complete source', async (seed) => {
    const source = entry(seed);
    const h = await createHarness({ storage: { savedTabGroups: [source] } }).start();
    const boundaries = [['storage.local.get', 1], ['windows.get', 1], ['tabs.create', 1 + seed % source.tabs.length],
      ['tabs.group', 1], ['tabGroups.update', 1], ['tabs.query', 1], ['storage.local.set', 1]];
    const [path, nth] = boundaries[seed % boundaries.length];
    const hit = intercept(h, path, () => { throw new Error(`Restore boundary ${seed}`); }, { nth });
    const response = await h.command('restoreGroup', { groupId: source.id, windowId: 1 + seed % 2 });
    hit();
    assert.equal(response.ok, false);
    retained(h, urls(source.tabs));
    assert.equal(groupsSaved(h).some((group) => group.id === source.id), true);
    assert.equal(h.liveTabs.size, 0, 'unadopted partially created tabs are rolled back');
  }],
  ['opening collection copies under API faults keeps source identity', async (seed) => {
    const source = entry(seed);
    const h = await createHarness({ storage: { savedTabCollections: [{ id: 'collection', title: 'Open', groups: [source] }] } }).start();
    const boundaries = [['storage.local.get', 1], ['tabGroups.query', 1], ['windows.get', 1], ['tabs.create', 1 + seed % source.tabs.length],
      ['tabs.group', 1], ['tabGroups.update', 1], ['tabs.query', 1], ['storage.local.set', 1]];
    const [path, nth] = boundaries[seed % boundaries.length];
    const hit = intercept(h, path, () => { throw new Error(`Open boundary ${seed}`); }, { nth });
    const response = await h.command('openCollectionGroup', { collectionId: 'collection', groupId: source.id, windowId: 1 + seed % 2 });
    hit();
    assert.equal(response.ok, false);
    assert.equal(collectionSource(h).id, source.id);
    assert.deepEqual(urls(collectionSource(h).tabs), urls(source.tabs));
    assert.equal(h.liveTabs.size, 0);
    retained(h, urls(source.tabs));
  }],
  ['restore all keeps earlier successes and retryable remaining members', async (seed) => {
    const sources = ['a', 'b', 'c'].map((id, index) => entry(seed, id, 2 + (seed + index) % 4));
    const h = await createHarness({ storage: { savedTabCollections: [{ id: 'collection', title: 'All', groups: sources }] } }).start();
    const failMember = seed % sources.length;
    const nth = sources.slice(0, failMember).reduce((sum, source) => sum + source.tabs.length, 0) + 1 + seed % sources[failMember].tabs.length;
    const hit = intercept(h, 'tabs.create', () => { throw new Error(`Member ${failMember}`); }, { nth });
    const response = await h.command('restoreCollection', { collectionId: 'collection', windowId: 1 + seed % 2 });
    hit();
    assert.equal(response.ok, false);
    assert.match(response.error, new RegExp(`^${failMember} group`));
    assert.equal(h.liveGroups.size, failMember);
    assert.equal(collections(h)[0].groups.length, sources.length - failMember);
    retained(h, sources.flatMap((source) => urls(source.tabs)));
    await ok(h, 'restoreCollection', { collectionId: 'collection', windowId: 1 + seed % 2 });
    assert.equal(collections(h).length, 0);
    assert.equal(h.liveGroups.size, 3);
    assert.equal(h.liveTabs.size, sources.reduce((sum, source) => sum + source.tabs.length, 0));
    retained(h, sources.flatMap((source) => urls(source.tabs)));
  }],
  ['failed restoration leaves user-moved partial tabs untouched', async (seed) => {
    const source = entry(seed);
    const h = await createHarness({ storage: { savedTabGroups: [source] } }).start();
    let adopted;
    const hit = intercept(h, 'tabGroups.update', async () => {
      adopted = [...h.liveTabs.values()][seed % source.tabs.length];
      await h.chrome.tabs.move(adopted.id, { windowId: 2, index: seed % 4 });
      throw new Error('Later setup failed');
    });
    const response = await h.command('restoreGroup', { groupId: source.id, windowId: 1 });
    hit();
    assert.equal(response.ok, false);
    assert.equal(h.liveTabs.size, 1);
    assert.equal(h.liveTabs.get(adopted.id)?.windowId, 2);
    assert.equal(groupsSaved(h).some((group) => group.id === source.id), true);
    retained(h, urls(source.tabs));
  }],
  ['failed restoration preserves user-navigated tabs and all saved addresses', async (seed) => {
    const source = entry(seed);
    const h = await createHarness({ storage: { savedTabGroups: [source] } }).start();
    const changed = `https://transactions.invalid/adopted/${seed}`;
    let adopted;
    const hit = intercept(h, 'tabGroups.update', async () => {
      adopted = [...h.liveTabs.values()][seed % source.tabs.length];
      await h.chrome.tabs.update(adopted.id, { url: changed });
      throw new Error('Setup failed after user navigation');
    });
    const response = await h.command('restoreGroup', { groupId: source.id, windowId: 1 + seed % 2 });
    hit();
    assert.equal(response.ok, false);
    assert.equal(h.liveTabs.get(adopted.id)?.url, changed);
    retained(h, [...urls(source.tabs), changed]);
    assert.equal(groupsSaved(h).some((group) => group.id === source.id), true);
  }],
  ['incomplete rollback reports surviving created tabs without losing the source', async (seed) => {
    const source = entry(seed);
    const h = await createHarness({ storage: { savedTabGroups: [source] } }).start();
    const hit = intercept(h, 'tabGroups.update', () => { throw new Error('Setup failed'); });
    h.failNext('tabs.remove', (id) => id === 101 + seed % source.tabs.length);
    const response = await h.command('restoreGroup', { groupId: source.id, windowId: 1 + seed % 2 });
    hit();
    assert.equal(response.ok, false);
    assert.match(response.error, /left open/);
    assert.equal(h.liveTabs.size, 1);
    retained(h, urls(source.tabs));
    assert.equal(groupsSaved(h).some((group) => group.id === source.id), true);
  }],
  ['simultaneous restores of disjoint entries serialize without overwrite', async (seed) => {
    const sources = [entry(seed, 'a'), entry(seed, 'b', 2 + (seed + 1) % 5)];
    const h = await createHarness({ storage: { savedTabGroups: sources } }).start();
    const results = await Promise.all(sources.map((source, index) => h.command('restoreGroup', { groupId: source.id, windowId: 1 + (seed + index) % 2 })));
    assert.ok(results.every((result) => result.ok), JSON.stringify(results));
    assert.equal(groupsSaved(h).length, 0);
    assert.equal(h.liveGroups.size, 2);
    assert.equal(h.liveTabs.size, sources.reduce((sum, source) => sum + source.tabs.length, 0));
    retained(h, sources.flatMap((source) => urls(source.tabs)));
  }],
  ['simultaneous restores of one entry produce one live copy', async (seed) => {
    const source = entry(seed);
    const h = await createHarness({ storage: { savedTabGroups: [source] } }).start();
    const results = await Promise.all([1, 2].map((windowId) => h.command('restoreGroup', { groupId: source.id, windowId })));
    assert.equal(results.filter((result) => result.ok).length, 1);
    assert.equal(h.liveGroups.size, 1);
    assert.equal(h.liveTabs.size, source.tabs.length);
    assert.equal(groupsSaved(h).length, 0);
    retained(h, urls(source.tabs));
  }],
  ['simultaneous archive moves create both destination collections safely', async (seed) => {
    const sources = [entry(seed, 'a'), entry(seed, 'b', 2 + (seed + 1) % 5)];
    const h = await createHarness({ storage: { savedTabGroups: sources } }).start();
    const results = await Promise.all(sources.map((source, index) => h.command('saveCollection', {
      name: `Destination ${seed}:${index}`, windowId: 1 + index, selectedKeys: [`saved-${source.id}`]
    })));
    assert.ok(results.every((result) => result.ok), JSON.stringify(results));
    assert.equal(groupsSaved(h).length, 0);
    assert.equal(collections(h).length, 2);
    assert.equal(h.liveTabs.size, 0);
    retained(h, sources.flatMap((source) => urls(source.tabs)));
    assert.deepEqual(collections(h).flatMap((collection) => collection.groups.flatMap((source) => urls(source.tabs))).sort(), sources.flatMap((source) => urls(source.tabs)).sort());
  }],
  ['delete and restore racing on one entry follow their serialized order', async (seed) => {
    const source = entry(seed);
    const h = await createHarness({ storage: { savedTabGroups: [source] } }).start();
    const requests = seed % 2 ? ['deleteSavedGroup', 'restoreGroup'] : ['restoreGroup', 'deleteSavedGroup'];
    const results = await Promise.all(requests.map((action) => h.command(action, { groupId: source.id, windowId: 1 + seed % 2 })));
    assert.equal(results[0].ok, true);
    assert.equal(groupsSaved(h).length, 0);
    if (seed % 2) {
      assert.equal(results[1].ok, false);
      assert.equal(h.liveTabs.size, 0, 'explicit deletion wins before the later restore');
    } else {
      assert.equal(results[1].ok, true);
      assert.equal(h.liveTabs.size, source.tabs.length, 'deletion of consumed archive must not close restored tabs');
      retained(h, urls(source.tabs));
    }
  }],
  ['deleting an open collection does not suppress later live autosave', async (seed) => {
    const { h, source, groupId } = await openSource(seed);
    const changed = `https://transactions.invalid/after-deletion/${seed}`;
    const live = liveInGroup(h, groupId);
    await ok(h, 'deleteCollection', { collectionId: 'collection' });
    assert.equal(h.liveTabs.size, source.tabs.length);
    await h.chrome.tabs.update(live[seed % live.length].id, { url: changed });
    await h.flush();
    const expected = urls(liveInGroup(h, groupId));
    await close(h, groupId);
    assert.equal(collections(h).length, 0);
    assert.equal(groupsSaved(h).length, 1);
    assert.deepEqual(urls(groupsSaved(h)[0].tabs), expected);
    retained(h, [changed, ...expected]);
  }],
  ['removing one linked entry preserves sibling links and future autosave', async (seed) => {
    const sources = [entry(seed, 'a'), entry(seed, 'b')];
    const h = await createHarness({ storage: { savedTabCollections: [{ id: 'collection', title: 'Two', groups: sources }] } }).start();
    const liveIds = [];
    for (const source of sources) liveIds.push((await ok(h, 'openCollectionGroup', { collectionId: 'collection', groupId: source.id, windowId: 1 + seed % 2 })).groupId);
    const removed = seed % 2, kept = 1 - removed;
    await ok(h, 'deleteCollectionGroup', { collectionId: 'collection', groupId: sources[removed].id });
    for (const id of liveIds) await close(h, id);
    assert.equal(collectionSource(h).id, sources[kept].id);
    assert.equal(groupsSaved(h).length, 1);
    assert.deepEqual(urls(groupsSaved(h)[0].tabs), urls(sources[removed].tabs));
    retained(h, sources.flatMap((source) => urls(source.tabs)));
  }],
  ['combining saved and live near-duplicates survives interrupted closes', async (seed) => {
    const source = entry(seed, 'same', 5 + seed % 4), live = liveFixture(seed, source);
    const saved = structuredClone(source);
    saved.id = 'extra';
    saved.tabs.push({ title: 'Only saved', url: `https://transactions.invalid/saved-only/${seed}` });
    const h = await createHarness({ groups: [live.group], tabs: live.tabs, storage: { savedTabGroups: [saved] } }).start();
    h.failNext('tabs.remove', (id) => id === live.tabs[seed % live.tabs.length].id);
    await ok(h, 'saveCollection', { name: `Combined ${seed}`, windowId: live.group.windowId, selectedKeys: seed % 2 ? ['saved-extra', 'open-10'] : ['open-10', 'saved-extra'] });
    assert.equal(collections(h).length, 1);
    assert.equal(collections(h)[0].groups.length, 1);
    retained(h, urls(saved.tabs));
    assert.deepEqual(new Set(urls(collectionSource(h).tabs)), new Set(urls(saved.tabs)));
    await close(h, 10);
    retained(h, urls(saved.tabs));
  }],
  ['merged collection origins preserve full union while opening and consuming', async (seed) => {
    const source = entry(seed, 'shared', 5 + seed % 3);
    const other = structuredClone(source); other.id = 'b'; other.tabs.at(-1).url = `https://transactions.invalid/other-extra/${seed}`;
    const first = liveFixture(seed, source, 10), second = liveFixture(seed, other, 20);
    const storage = { savedTabCollections: [{ id: 'collection', title: 'Merged', groups: [source, other] }],
      activeCollectionGroups: {
        10: { collectionId: 'collection', groupId: source.id, sessionId: 'test-session' },
        20: { collectionId: 'collection', groupId: other.id, sessionId: 'test-session' }
      }, tabGroupSnapshots: Object.fromEntries([first, second].map((item) => [item.group.id, {
        ...item.group, sessionId: 'test-session', tabs: item.tabs
      }])) };
    const h = await createHarness({ storage, groups: [first.group, second.group], tabs: [...first.tabs, ...second.tabs] }).start();
    const union = [...urls(source.tabs), ...urls(other.tabs)];
    const saved = collectionSource(h);
    await ok(h, 'openCollectionGroup', { collectionId: 'collection', groupId: saved.id, windowId: 1 + seed % 2 });
    retained(h, union);
    await ok(h, 'restoreCollection', { collectionId: 'collection', windowId: 1 + seed % 2 });
    assert.equal(collections(h).length, 0);
    retained(h, union);
    await close(h, 10); await close(h, 20);
    retained(h, union);
  }],
  ['editing and resaving a linked copy remains retryable after failed commit', async (seed) => {
    const { h, source, groupId } = await openSource(seed);
    const live = liveInGroup(h, groupId);
    const changed = `https://transactions.invalid/resave-edit/${seed}`;
    await h.chrome.tabs.update(live[seed % live.length].id, { url: changed });
    await h.flush();
    const expected = urls(liveInGroup(h, groupId));
    const args = { collectionId: 'collection', name: `Edited ${seed}`, windowId: live[0].windowId,
      selectedKeys: seed % 2 ? [`open-${groupId}`, `collection-${source.id}`] : [`collection-${source.id}`, `open-${groupId}`] };
    h.failNext('storage.local.set', (values) => values.savedTabCollections?.[0]?.title === args.name);
    const failure = await h.command('saveCollection', args);
    assert.equal(failure.ok, false);
    assert.equal(liveInGroup(h, groupId).length, source.tabs.length);
    retained(h, expected);
    await ok(h, 'saveCollection', args);
    assert.equal(collectionSource(h).id, source.id);
    assert.deepEqual(urls(collectionSource(h).tabs), expected);
    assert.equal(liveInGroup(h, groupId).length, 0);
    assert.equal(groupsSaved(h).length, 0);
  }]
];

// Reserve one matrix slot for the focused discovered regression in the companion
// file; together these files add exactly 2,000 individually named scenarios.
for (let familyIndex = 0; familyIndex < families.length; familyIndex++) {
  const [name, scenario] = families[familyIndex];
  for (let seed = familyIndex === 0 ? 1 : 0; seed < 100; seed++) {
    test(`adversarial transactions: ${name} [seed ${seed}]`, () => scenario(seed));
  }
}
