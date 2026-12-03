const assert = require('node:assert/strict');
const test = require('node:test');
const { createHarness } = require('./chrome-harness');
const { install } = require('../project-sorter');

const page = (id, extra = {}) => ({id, title: `Page ${id}`, url: `https://example.test/${id}`, ...extra});
const verdict = (tabId, project) => ({tabId, project, reason: 'Related topic'});
const nextTick = () => new Promise(setImmediate);
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return {promise, resolve};
};

async function fixture(tabs, groups, plan, options = {}) {
  const h = await createHarness({tabs, groups, storage: options.storage, session: options.session}).start();
  const clearedAlarms = [];
  h.chrome.alarms.clear = async (name) => {clearedAlarms.push(name); return true;};
  const model = {texts: (input) => input.tabs.map((t) => t.title), plan};
  const worker = install({api: h.chrome, model, semantic: {embed: async () => new Map()}, ...options});
  const send = async (action, data = {}) => {
    const [listener] = [...h.chrome.runtime.onMessage.listeners].slice(-1);
    const response = await new Promise((resolve) => listener({type: 'project-sort', action, ...data}, {id: h.chrome.runtime.id}, resolve));
    if (!response.ok) throw new Error(response.error);
    return response.result;
  };
  return {...h, worker, clearedAlarms, send, sort: () => send('sortNow')};
}

test('obsolete periodic alarms and browsing events observe usage without reading or grouping pages', async () => {
  let plans = 0;
  let reads = 0;
  const h = await fixture([page(1), page(2), page(3)], [], () => {
    plans++;
    return [verdict(1, 'Rivets'), verdict(2, 'Rivets')];
  }, {storage:{projectSortConfig:{enabled:true}}, pageContent:{async read(){reads++;return '';}, invalidate(){},remove(){}}});
  h.chrome.alarms.onAlarm.emit({name:'project-sort-periodic'});
  h.chrome.tabs.onActivated.emit({tabId:2,windowId:1});
  await h.chrome.tabs.update(3,{title:'An unrelated page'});
  const initial = await h.send('status');
  assert.equal(initial.mode, 'on-demand');
  assert.equal(initial.lastRun, 0);
  assert.equal(h.session.projectSortUsage.visits[2], 1);
  assert.equal(reads, 0);
  assert.equal(plans, 0);
  assert.deepEqual(h.clearedAlarms, ['project-sort-periodic']);
  assert.ok([...h.liveTabs.values()].every((t) => t.groupId === -1));
  const report = await h.sort();
  assert.equal(report.sorted, 2);
  assert.equal(h.liveGroups.get(h.liveTabs.get(1).groupId).title, 'Rivets');
  assert.equal(h.liveTabs.get(3).groupId, -1);
  assert.equal(report.assignments[0].tabTitle, 'Page 1');
});

test('native groups are reused, with existing memberships, protected pages, and other windows kept intact', async () => {
  const pages = [page(1, {groupId: 10}), page(2), page(3, {groupId: 11}), page(4, {pinned:true}),
    page(5, {incognito:true}), page(6, {url:'chrome://settings'}), page(7, {windowId:2}), page(8, {pendingUrl:'https://next.test'})];
  const h = await fixture(pages, [{id: 10, title:'Optics'}, {id:11, title:'Other'}], () => pages.map((p) => verdict(p.id, 'Optics')));
  assert.equal((await h.sort()).sorted, 1);
  assert.deepEqual(pages.map((p) => h.liveTabs.get(p.id).groupId), [10,10,11,-1,-1,-1,-1,-1]);
});

test('opening the worker preserves every existing window until the first explicit click', async () => {
  const pages = [page(1), page(2), page(3, {windowId:2}), page(4, {windowId:2})];
  const h = await fixture(pages, [], ({tabs}) => tabs.map((t) => verdict(t.id,'History')), {storage:{projectSortConfig:{enabled:true}}});
  await h.send('status');
  h.chrome.runtime.onStartup.emit();
  h.chrome.runtime.onInstalled.emit({reason:'update'});
  h.chrome.alarms.onAlarm.emit({name:'project-sort-periodic'});
  await h.chrome.tabs.update(1, {title:'History'});
  await h.send('status');
  assert.ok([...h.liveTabs.values()].every((t) => t.groupId === -1));
  assert.equal((await h.sort()).sorted, 4);
  assert.equal(h.liveTabs.get(1).groupId,h.liveTabs.get(2).groupId);
  assert.equal(h.liveTabs.get(3).groupId,h.liveTabs.get(4).groupId);
  assert.notEqual(h.liveTabs.get(1).groupId,h.liveTabs.get(3).groupId);
});

test('an obsolete per-window failure is cleared before the sidebar reads its first status', async () => {
  const session = {projectSortReport: {summary: 'Sorting could not finish. Open a regular browser window to sort tabs.', assignments: []}};
  const h = await fixture([], [], () => [], {session, storage: {projectSortConfig: {enabled: true}}});
  assert.equal((await h.send('status')).summary, '');
});

test('a group connected to an archived collection remains intact during sorting', async () => {
  const h = await fixture([page(1, {groupId:10}), page(2)], [{id:10, title:'Optics'}], () => [verdict(2, 'Optics')]);
  await h.chrome.storage.local.set({activeCollectionGroups:{10:{collectionId:'p',groupId:'g'}}});
  assert.equal((await h.sort()).sorted, 0);
  assert.equal(h.liveTabs.get(2).groupId, -1);
});

for (const change of ['navigate', 'pin', 'group manually', 'rename destination']) {
  test(`a pending inference does not apply a stale match after ${change}`, async () => {
    const started = deferred();
    const release = deferred();
    const h = await fixture([page(1, {groupId:10}), page(2)], [{id:10, title:'Optics'}, {id:11,title:'Other'}], () => [verdict(2, 'Optics')], {
      semantic:{embed: async () => { started.resolve(); await release.promise; return new Map(); }}
    });
    const run = h.sort();
    await started.promise;
    if (change === 'navigate') await h.chrome.tabs.update(2, {url:'https://changed.test/'});
    if (change === 'pin') await h.chrome.tabs.update(2, {pinned:true});
    if (change === 'group manually') await h.chrome.tabs.group({groupId:11, tabIds:[2]});
    if (change === 'rename destination') await h.chrome.tabGroups.update(10, {title:'Something else'});
    release.resolve();
    await run;
    assert.equal(h.liveTabs.get(2).groupId, change === 'group manually' ? 11 : -1);
    assert.equal((await h.send('status')).running, false);
  });
}

test('an ungroup is preserved between clicks and a one-time sort can reverse it after a worker restart', async () => {
  const h = await fixture([page(1, {groupId:10}),page(2, {groupId:10}),page(3)], [{id:10, title:'Optics'}], () => [verdict(2, 'Optics')]);
  await h.chrome.tabs.ungroup(2);
  h.chrome.alarms.onAlarm.emit({name:'project-sort-periodic'});
  await h.send('status');
  assert.equal(h.session.projectSortUsage.excluded[2], true);
  assert.equal(h.liveTabs.get(2).groupId, -1);
  const fresh = await fixture([...h.liveTabs.values()], [...h.liveGroups.values()], () => [verdict(2,'Optics')], {storage:h.local, session:h.session});
  const result = await fresh.sort();
  assert.equal(result.sorted, 1);
  assert.equal(result.reconsidered, 1);
  assert.equal(fresh.liveTabs.get(2).groupId, 10);
  assert.deepEqual(fresh.local.projectSortExcludedPages, []);
  assert.equal(fresh.session.projectSortUsage.excluded[2], undefined);
});

test('an ungroup during a one-time sort is respected while unrelated tabs still move', async () => {
  const started = deferred();
  const release = deferred();
  const h = await fixture([page(1,{groupId:10}), page(2,{groupId:10}), page(3)], [{id:10,title:'Optics'}],
    () => [verdict(2,'Optics'), verdict(3,'Optics')], {
      semantic: {embed: async () => { started.resolve(); await release.promise; return new Map(); }}
    });
  const pending = h.sort();
  await started.promise;
  await h.chrome.tabs.ungroup(2);
  release.resolve();
  const result = await pending;
  assert.equal(result.sorted, 1);
  assert.equal(h.liveTabs.get(2).groupId, -1);
  assert.equal(h.liveTabs.get(3).groupId, 10);
  assert.equal(h.local.projectSortExcludedPages.length, 1);
  assert.equal((await h.sort()).reconsidered, 1);
  assert.equal(h.liveTabs.get(2).groupId, 10);
});

test('the sorter uses recent active-tab switches, and forgets old document activity on navigation', async () => {
  let time = 10000;
  let usage;
  const h = await fixture([page(1),page(2)], [], (input) => { usage = input.usage; return []; }, {now:() => time});
  for (const id of [1,2,1,2]) {
    h.chrome.tabs.onActivated.emit({tabId:id,windowId:1});
    await nextTick();
    time += 3200;
  }
  await h.sort();
  assert.equal(usage.edges['1:2'], 3);
  assert.equal(usage.visits[1], 2);
  await h.chrome.tabs.update(2,{url:'https://example.test/new'});
  await h.sort();
  assert.equal(usage.edges['1:2'], undefined);
  assert.equal(usage.visits[2], undefined);
});

test('quick A-B-A returns contribute evidence while tabbing through distinct pages does not', async () => {
  let at = 100000;
  let usage;
  const h = await fixture([page(1),page(2),page(3),page(4)], [], (input) => { usage = input.usage; return []; }, {now: () => at});
  for (const id of [1,2,3,4,3,4,3,4]) {
    h.chrome.tabs.onActivated.emit({tabId:id,windowId:1});
    await h.send('status');
    at += 480;
  }
  await h.sort();
  assert.equal(usage.edges['1:2'], undefined);
  assert.equal(usage.edges['2:3'], undefined);
  assert.equal(usage.edges['3:4'], 2.6);
});

test('startup drops both legacy automatic settings and notes while preserving usage and archive data', async () => {
  for (const enabled of [true, false]) {
    const usage = {edges:{'1:2':3}, visits:{'2':3}, active:{}, excluded:{}};
    let received;
    const h = await fixture([page(1),page(2)], [], (input) => {received=input;return [];}, {
      storage:{projectSortConfig:{enabled,notes:[{name:'Workshop'}]}, unrelatedPreference:'keep'},
      session:{projectSortUsage:usage}
    });
    const status = await h.send('status');
    assert.equal(status.mode,'on-demand');
    assert.equal('enabled' in status,false);
    assert.equal(h.local.projectSortConfig,undefined);
    assert.equal(h.local.unrelatedPreference,'keep');
    for (const name of Object.keys(usage)) assert.deepEqual(h.session.projectSortUsage[name],usage[name]);
    assert.ok(Number.isFinite(h.session.projectSortUsage.since));
    await assert.rejects(h.send('setNotes', {notes:[]}),/unknown/i);
    await assert.rejects(h.send('setEnabled', {enabled:true}),/unknown/i);
    assert.equal(received,undefined);
    await h.sort();
    assert.equal(received.usage.edges['1:2'],3);
  }
});

test('recent back-and-forth use outweighs an older task and native last-access time distinguishes untouched tabs', async () => {
  let at = Date.UTC(2026, 10, 1, 12);
  let usage;
  const oldTime = at - 72 * 3600000;
  const h = await fixture([page(1), page(2), page(3), page(4, {lastAccessed: oldTime}), page(5, {lastAccessed: at})], [],
    (input) => { usage = input.usage; return []; },
    {now: () => at, session: {projectSortUsage: {edges: {'1:2': 12}, lastSwitch: {'1:2': oldTime}, since: oldTime}}});
  for (const id of [1,3,1,3,1]) {
    h.chrome.tabs.onActivated.emit({tabId:id, windowId:1});
    await h.send('status');
    at += 2500;
  }
  await h.sort();
  assert.ok(usage.edges['1:2'] < 0.25);
  assert.equal(usage.edges['1:3'], 4);
  assert.ok(usage.recent[3] > 0.98);
  assert.ok(usage.recent[4] < 0.02);
  assert.ok(usage.recent[5] > 0.98);
  assert.equal(usage.edges['3:5'], undefined);
  await h.chrome.tabs.update(3, {url:'https://example.test/replacement'});
  await h.sort();
  assert.equal(usage.edges['1:3'], undefined);
  assert.equal(h.session.projectSortUsage.lastSwitch['1:3'], undefined);
  assert.equal(h.session.projectSortUsage.lastViewed[3], undefined);
});

test('one click sorts every regular window independently with one explicit request', async () => {
  const h = await fixture([page(1,{groupId:10}),page(2),page(3,{windowId:2,groupId:11}),page(4,{windowId:2}),page(5,{windowId:3})],
    [{id:10,title:'Optics'},{id:11,windowId:2,title:'Robotics'}],
    (input) => input.tabs.filter((t) => t.groupId < 0).map((t) => verdict(t.id, input.groups[0].title)));
  h.chrome.windows.getAll = async () => [{id:1,type:'normal'}, {id:2,type:'normal'}, {id:3,type:'normal',incognito:true}, {id:4,type:'popup'}];
  const result = await h.sort();
  assert.equal(result.sorted, 2);
  assert.equal(result.windowsChecked, 2);
  assert.match(result.summary, /2 tabs.*2 windows/);
  assert.equal(result.mode, 'on-demand');
  assert.equal(h.liveTabs.get(2).groupId, 10);
  assert.equal(h.liveTabs.get(4).groupId, 11);
  assert.equal(h.liveTabs.get(5).groupId, -1);
  assert.equal((await h.send('status')).summary, result.summary);
});

test('concurrent explicit clicks coalesce into one all-window pass', async () => {
  const started = deferred();
  const release = deferred();
  let models = 0;
  const h = await fixture([page(1,{groupId:10}),page(2)], [{id:10,title:'Optics'}], () => [verdict(2,'Optics')], {
    semantic:{embed:async () => {models++;started.resolve();await release.promise;return new Map();}}
  });
  const both = [h.sort(),h.sort()];
  await started.promise;
  h.chrome.alarms.onAlarm.emit({name:'project-sort-periodic'});
  assert.equal((await h.send('status')).running, true);
  release.resolve();
  const [first,second] = await Promise.all(both);
  assert.equal(first.sorted,1);
  assert.deepEqual(first,second);
  assert.equal(models,1);
  assert.equal(h.calls.filter((c) => c.name === 'tabs.group').length,1);
  assert.equal((await h.send('status')).running,false);
});

test('the removed mode command cannot initiate a pass during or after a worker restart', async () => {
  const h = await fixture([page(1),page(2)],[],() => assert.fail('An explicit click is required'), {storage:{projectSortConfig:{enabled:true}}});
  await assert.rejects(h.send('setEnabled',{enabled:true}),/unknown/i);
  const again = await fixture([...h.liveTabs.values()],[],() => assert.fail('Unexpected model call'),{storage:h.local,session:h.session});
  again.chrome.alarms.onAlarm.emit({name:'project-sort-periodic'});
  assert.equal((await again.send('status')).lastRun, 0);
  assert.ok([...again.liveTabs.values()].every((t) => t.groupId===-1));
});

test('failed naming rolls back only the new unnamed group, preserving tabs', async () => {
  const h = await fixture([page(1),page(2)], [], () => [verdict(1,'Test'),verdict(2,'Test')]);
  h.failNext('tabGroups.update', () => true, 'Could not set group title');
  await assert.rejects(h.sort(), /Could not set group title/);
  assert.equal(h.liveTabs.size, 2);
  assert.equal(h.liveTabs.get(1).groupId, -1);
  assert.equal(h.liveTabs.get(2).groupId, -1);
  assert.equal((await h.sort()).sorted, 2);
});

test('an explicit ungroup survives new tab IDs across a full restart, and manual grouping clears the exact-page exclusion', async () => {
  const plan = (input) => input.tabs.filter((t) => t.groupId < 0).map((t) => verdict(t.id, 'Optics'));
  const groups = [{id:10,title:'Optics'}];
  const h = await fixture([page(1,{groupId:10}),page(2,{groupId:10})], groups, plan);
  await h.chrome.tabs.ungroup(2);
  await h.send('status');
  const exclusions = h.local.projectSortExcludedPages;
  assert.equal(exclusions.length, 1);
  assert.match(exclusions[0], /^[a-f\d]{64}$/);
  const afterRestart = await fixture([page(21,{groupId:10}),page(22,{url:page(2).url}),page(23)], groups, plan,
    {storage:{projectSortExcludedPages:exclusions}});
  afterRestart.chrome.alarms.onAlarm.emit({name:'project-sort-periodic'});
  await afterRestart.send('status');
  assert.equal(afterRestart.liveTabs.get(22).groupId, -1);
  await afterRestart.chrome.tabs.group({groupId:10,tabIds:[22]});
  await afterRestart.sort();
  assert.deepEqual(afterRestart.local.projectSortExcludedPages, []);
  await afterRestart.chrome.tabs.create({windowId:1,url:page(2).url,title:'Optics camera'});
  assert.equal((await afterRestart.sort()).sorted, 1);
});

test('a no-op manual pass keeps prior matches with a fresh review summary', async () => {
  const h = await fixture([page(1,{groupId:10}),page(2)], [{id:10,title:'Optics'}], () => [verdict(2,'Optics')]);
  const first = await h.sort();
  const second = await h.sort();
  assert.equal(second.sorted, 0);
  assert.match(second.summary, /No new matches/);
  assert.deepEqual(second.assignments, first.assignments);
  assert.equal((await h.send('status')).summary, second.summary);
});

test('shared groups are neither destinations nor project evidence', async () => {
  const h = await fixture([page(1,{groupId:10}),page(2)], [{id:10,title:'Optics',shared:true}], (input) => {
    assert.deepEqual(input.groups, []);
    return [verdict(2,'Optics')];
  });
  assert.equal((await h.sort()).sorted, 0);
  assert.equal(h.liveTabs.get(2).groupId, -1);
});

test('manual sort can correct misfiled tabs in both directions and keeps each project intact', async () => {
  const groups = [{id:10,title:'Optics'}, {id:11,title:'Robotics'}];
  const tabs = [page(1,{groupId:10}),page(2,{groupId:10}),page(3,{groupId:11}),page(4,{groupId:11})];
  const h = await fixture(tabs,groups,(input) => {
    assert.equal(input.reassessGrouped, true);
    return [verdict(2,'Robotics'),verdict(4,'Optics')];
  });
  const report = await h.sort();
  assert.equal(report.sorted, 2);
  assert.deepEqual(tabs.map((t) => h.liveTabs.get(t.id).groupId), [10,11,11,10]);
  assert.equal(h.liveGroups.size, 2);
  assert.deepEqual(h.local.savedTabGroups || [], []);
});

test('a manual pass cannot dismantle a source group even if proposed destinations differ', async () => {
  const tabs = [page(1,{groupId:10}),page(2,{groupId:10}),page(3,{groupId:11}),page(4,{groupId:12})];
  const groups = [{id:10,title:'Keep me'}, {id:11,title:'Optics'}, {id:12,title:'Robotics'}];
  const h = await fixture(tabs,groups,() => [verdict(1,'Optics'),verdict(2,'Robotics')]);
  assert.equal((await h.sort()).sorted, 0);
  assert.deepEqual(tabs.map((t) => h.liveTabs.get(t.id).groupId), [10,10,11,12]);
  assert.ok(h.liveGroups.has(10));
});

test('reassessment skips a source that became collection-managed while inference was running', async () => {
  const started = deferred();
  const release = deferred();
  const tabs = [page(1,{groupId:10}),page(2,{groupId:10}),page(3,{groupId:11})];
  const groups = [{id:10,title:'Original'}, {id:11,title:'Destination'}];
  const h = await fixture(tabs,groups,() => [verdict(2,'Destination')],{semantic:{embed:async () => {
    started.resolve(); await release.promise; return new Map();
  }}});
  const pass = h.sort();
  await started.promise;
  await h.chrome.storage.local.set({activeCollectionGroups:{10:{collectionId:'c',groupId:'g'}}});
  release.resolve();
  assert.equal((await pass).sorted, 0);
  assert.equal(h.liveTabs.get(2).groupId, 10);
});

test('a new group naming failure restores a reassessed tab to its original membership', async () => {
  const tabs = [page(1,{groupId:10}),page(2,{groupId:10}),page(3)];
  const h = await fixture(tabs,[{id:10,title:'Original'}],() => [verdict(2,'Replacement'),verdict(3,'Replacement')]);
  h.failNext('tabGroups.update', () => true, 'title failed');
  await assert.rejects(h.sort(), /title failed/);
  assert.deepEqual(tabs.map((t) => h.liveTabs.get(t.id).groupId), [10,10,-1]);
  assert.equal(h.liveGroups.size, 1);
});

test('ordinary tab activity does not invoke the classifier on existing groups or on ungrouped tabs', async () => {
  const tabs = [page(1,{groupId:10}), page(2,{groupId:10}),page(3)];
  const h = await fixture(tabs,[{id:10,title:'Original'}],() => assert.fail('Model called before button press'));
  for (const t of tabs) h.chrome.tabs.onActivated.emit({tabId:t.id,windowId:1});
  await h.send('status');
  assert.deepEqual(tabs.map(t => h.liveTabs.get(t.id).groupId),[10,10,-1]);
});

test('a later click can correct a placement using switches observed between sorts', async () => {
  let time = 10000;
  const h = await fixture([
    page(1, { groupId: 10, title: 'Orchid frame assembly' }),
    page(2, { groupId: 20, title: 'Unrelated' }),
    page(3, { title: 'Cedar frame assembly' })
  ], [{ id: 10, title: 'Orchid' }, { id: 20, title: 'Untitled' }], null, {
    model: require('../project-model'), now: () => time, storage: { projectSortConfig: { enabled: true } }
  });
  assert.equal((await h.sort()).sorted, 1);
  assert.equal(h.liveTabs.get(3).groupId, 10);
  assert.equal(h.session.projectSortUsage.placed[3].groupId, 10);
  await h.chrome.tabGroups.update(20, { title: 'Cedar' });
  await h.chrome.tabs.update(1, { title: 'Orchid crop calendar' });
  await h.chrome.tabs.update(2, { title: 'Cedar frame' });
  for (const id of [2, 3, 2, 3, 2, 3, 2, 3]) {
    time += 3000;
    h.chrome.tabs.onActivated.emit({ tabId: id, windowId: 1 });
    await h.send('status');
  }
  assert.equal((await h.sort()).sorted, 1);
  assert.equal(h.liveTabs.get(3).groupId, 20);
  assert.equal(h.session.projectSortUsage.placed[3].groupId, 20);
  assert.equal(h.liveTabs.get(1).groupId, 10);
});

test('manual regrouping, ungrouping and navigation end the worker’s control over earlier placements', async () => {
  const groups = [{ id: 10, title: 'Original' }, { id: 20, title: 'Destination' }];
  let target = 'Original';
  let owned;
  const h = await fixture([page(1, { groupId: 10 }), page(2, { groupId: 20 }), page(3), page(4), page(5), page(6)], groups,
    (input) => {
      owned = input.ownedTabIds;
      return [3, 4, 5].map((id) => verdict(id, target));
    }, { storage: { projectSortConfig: { enabled: true } } });
  assert.equal((await h.sort()).sorted, 3);
  await h.chrome.tabs.group({ groupId: 20, tabIds: [3] });
  await h.chrome.tabs.group({ groupId: 10, tabIds: [3] });
  await h.chrome.tabs.ungroup(4);
  await h.chrome.tabs.update(5, { url: 'https://example.test/new-page' });
  target = 'Original';
  await h.send('status');
  assert.equal(h.liveTabs.get(4).groupId, -1);
  assert.deepEqual(h.session.projectSortUsage.placed, {});
  assert.equal((await h.sort()).sorted, 1);
  assert.deepEqual(owned, []);
  assert.deepEqual(Object.keys(h.session.projectSortUsage.placed), ['4']);
  assert.deepEqual([3, 4, 5].map((id) => h.liveTabs.get(id).groupId), [10, 10, 10]);
});

test('a restarted worker revalidates the saved placement against the current page identity', async () => {
  const groups = [{ id: 10, title: 'Original' }, { id: 20, title: 'Destination' }];
  const storage = { projectSortConfig: { enabled: true } };
  const tabs = [page(1, { groupId: 10 }), page(2, { groupId: 20 }), page(3), page(4)];
  const first = await fixture(tabs, groups, () => [verdict(3, 'Original'), verdict(4, 'Original')], { storage });
  assert.equal((await first.sort()).sorted, 2);
  const restored = [...first.liveTabs.values()].map((tab) => tab.id === 4 ? { ...tab, url: 'https://example.test/other' } : tab);
  let owned;
  const resumed = await fixture(restored, groups, (input) => {
    owned = input.ownedTabIds;
    return input.ownedTabIds.map((id) => verdict(id, 'Destination'));
  }, { storage, session: first.session });
  assert.equal((await resumed.sort()).sorted, 1);
  assert.deepEqual(owned, [3]);
  assert.equal(resumed.liveTabs.get(3).groupId, 20);
  assert.equal(resumed.liveTabs.get(4).groupId, 10);
});

function historyWindow() {
  const groups = [{id:10, title:'Ap world', color:'grey'}, {id:20, title:'Efforts Industrialization outside', color:'grey'}];
  const tabs = [
    page(1, {groupId:10, title:'catholic church ap world history - Google Search'}),
    page(2, {groupId:10, title:'tell me everything about the catholic churfhc from ap world unit 4'}),
    page(3, {groupId:20, title:'Efforts at Industrialization outside of Europe - Classroom'}),
    page(4, {groupId:20, title:'Alex Rivera - Efforts at Industrialization outside of Europe - Google Docs'})
  ];
  return {groups, tabs};
}

test('a click following a cold start reunites grouped-only history coursework and keeps its pages out of the closed-group archive', async () => {
  const {groups, tabs} = historyWindow();
  const h = await fixture(tabs, groups, null, {model: require('../project-model'), storage: {projectSortConfig: {enabled:true}}});
  const report = await h.sort();
  assert.equal(report.sorted, 4);
  assert.deepEqual([...h.liveGroups.values()].map((g) => g.title), ['History']);
  const [history] = h.liveGroups.keys();
  assert.ok(tabs.every((t) => h.liveTabs.get(t.id).groupId === history));
  await h.flush();
  assert.deepEqual(h.local.savedTabGroups || [], []);
  assert.equal((await h.sort()).sorted, 0);
  assert.equal(h.calls.filter((c) => c.name === 'tabs.group').length, 1);
});

test('one-time sort renames a single verified narrow group in place', async () => {
  const {groups, tabs} = historyWindow();
  const h = await fixture(tabs.slice(0, 2), groups.slice(0, 1), null, {model: require('../project-model')});
  assert.equal((await h.sort()).sorted, 2);
  assert.equal(h.liveGroups.get(10).title, 'History');
  assert.equal(h.calls.filter((c) => c.name === 'tabs.group').length, 0);
  assert.equal(h.local.projectSortConfig, undefined);
});

test('whole-subject repair preserves custom names, colors, collection groups and explicit regrouping', async () => {
  const {groups, tabs} = historyWindow();
  const copies = groups.map((g) => ({...g}));
  copies[0].color = 'blue';
  copies[1].title = 'Class reading';
  groups.push(...copies.map((g) => ({...g, id:g.id + 30})));
  tabs.push(...tabs.map((t) => ({...t, id:t.id + 30, groupId:t.groupId + 30})));
  const h = await fixture(tabs, groups, null, {model: require('../project-model')});
  await h.chrome.storage.local.set({activeCollectionGroups:{10:{collectionId:'course',groupId:'week'}}});
  await h.chrome.tabs.ungroup(3);
  await h.chrome.tabs.group({groupId:20,tabIds:[3]});
  await h.sort();
  assert.deepEqual([...h.liveGroups.values()].map((g) => g.title), groups.map((g) => g.title));
  assert.deepEqual(tabs.map((t) => h.liveTabs.get(t.id).groupId), tabs.map((t) => t.groupId));
});

test('a retried subject merge reuses the renamed group after the first membership update fails', async () => {
  const {groups, tabs} = historyWindow();
  const h = await fixture(tabs, groups, null, {model: require('../project-model')});
  h.failNext('tabs.group', () => true, 'browser is busy');
  await assert.rejects(h.sort(), /browser is busy/);
  assert.equal(h.liveGroups.size, 2);
  assert.deepEqual([...h.liveGroups.values()].map((g) => g.title), ['History','Efforts Industrialization outside']);
  assert.equal((await h.sort()).sorted, 2);
  assert.deepEqual([...h.liveGroups.values()].map((g) => g.title), ['History']);
  assert.deepEqual(tabs.map((t) => h.liveTabs.get(t.id).groupId), [10,10,10,10]);
});

test('a new member added during inference protects its entire source group from a stale merge', async () => {
  const {groups, tabs} = historyWindow();
  const started = deferred();
  const release = deferred();
  const h = await fixture([...tabs, page(5)], groups, null, {
    model: require('../project-model'),
    semantic: {embed: async () => { started.resolve(); await release.promise; return new Map(); }}
  });
  const pass = h.sort();
  await started.promise;
  await h.chrome.tabs.group({groupId:20, tabIds:[5]});
  release.resolve();
  await pass;
  assert.equal(h.liveGroups.get(20).title, 'Efforts Industrialization outside');
  assert.deepEqual([3,4,5].map((id) => h.liveTabs.get(id).groupId), [20,20,20]);
});

test('a one-time pass uses local page text, skips protected and discarded documents, and falls back when extraction fails', async () => {
  const read = [];
  const sensitive = 'Sample document text used only for inference';
  const pageContent = {
    read: async (tab) => { read.push(tab.id); if (tab.id === 3) throw Error('restricted'); return sensitive; },
    invalidate() {}, remove() {}
  };
  let seen;
  const tabs = [page(1, {groupId:10}), page(2), page(3), page(4, {pinned:true}), page(5,{incognito:true}),
    page(6,{discarded:true}), page(7,{url:'chrome://extensions/'}), page(8,{groupId:20})];
  const h = await fixture(tabs, [{id:10,title:'Courseload'}, {id:20,title:'Shared',shared:true}], (input) => {
    seen = new Map(input.tabs.map((tab) => [tab.id, tab.pageContent]));
    return [verdict(2,'Courseload'), verdict(3,'Courseload')];
  }, {pageContent});
  h.chrome.alarms.onAlarm.emit({name:'project-sort-periodic'});
  await nextTick();
  assert.deepEqual(read, []);
  assert.equal((await h.sort()).sorted, 2);
  assert.deepEqual(read.sort(), [1,2,3]);
  assert.equal(seen.get(1), sensitive);
  assert.equal(seen.get(2), sensitive);
  assert.equal(seen.get(3), undefined);
  assert.equal(JSON.stringify([h.local, h.session]).includes(sensitive), false);
});

test('a same-address reload during content extraction discards earlier evidence', async () => {
  const entered = deferred();
  const release = deferred();
  const plannedIds = [];
  const invalidated = [];
  const h = await fixture([page(1),page(2)], [], ({tabs}) => {
    plannedIds.push(tabs.map((tab) => tab.id));
    return [verdict(1,'History'),verdict(2,'History')];
  }, {pageContent:{
    async read() { entered.resolve(); await release.promise; return 'history notes'; },
    invalidate(id) { invalidated.push(id); }, remove() {}
  }});
  const sort = h.sort();
  await entered.promise;
  await h.chrome.tabs.update(2, {status:'loading'});
  await h.chrome.tabs.update(2, {status:'complete'});
  release.resolve();
  assert.equal((await sort).sorted, 0);
  assert.deepEqual(plannedIds, [[1]]);
  assert.deepEqual(invalidated, [2]);
  assert.equal((await h.sort()).sorted, 2);
});

test('a continuously changing chat title cannot starve a large window or supply stale project evidence', async () => {
  const pages = Array.from({length: 80}, (_, index) => page(index + 1));
  const readIds = [];
  const planned = [];
  let count = 0;
  const h = await fixture(pages, [], (input) => {
    planned.push(input.tabs.map((tab) => tab.id));
    if (input.tabs.some((tab) => tab.id === 80) || input.usage.edges['1:80']) return [verdict(1, 'Obsolete'), verdict(2, 'Obsolete')];
    return [verdict(1, 'History'), verdict(2, 'History')];
  }, {
    session: {projectSortUsage: {edges: {'1:80': 4}, visits: {}, active: {}, excluded: {}}},
    pageContent: {
      async read(tab, options) {
        readIds.push(tab.id);
        assert.equal(options.refresh, true);
        await h.chrome.tabs.update(80, {title: 'Chat unread count ' + (++count)});
        return 'Page excerpt ' + tab.id;
      },
      invalidate() {}, remove() {}
    }
  });
  assert.equal((await h.sort()).sorted, 2);
  assert.deepEqual(planned, [pages.slice(0, 79).map((tab) => tab.id)]);
  assert.equal(h.liveGroups.get(h.liveTabs.get(1).groupId).title, 'History');
  assert.equal(h.liveTabs.get(2).groupId, h.liveTabs.get(1).groupId);
  assert.equal(h.liveTabs.get(80).groupId, -1);
  assert.equal(readIds.length, new Set(readIds).size, 'stable excerpts are collected once per pass');
});

test('an unrelated reloading tab is removed from evidence even when it changes during model inference', async () => {
  const entered = deferred();
  const release = deferred();
  const planned = [];
  const h = await fixture([page(1), page(2), page(3)], [], ({tabs}) => {
    planned.push(tabs.map((t) => t.id));
    const name = tabs.some((t) => t.id === 3) ? 'Stale' : 'History';
    return [verdict(1, name), verdict(2, name)];
  }, {semantic: {embed: async () => {entered.resolve(); await release.promise; return new Map();}}});
  const sorting = h.sort();
  await entered.promise;
  await h.chrome.tabs.update(3, {status: 'loading'});
  await h.chrome.tabs.update(3, {status: 'complete'});
  release.resolve();
  assert.equal((await sorting).sorted, 2);
  assert.deepEqual(planned, [[1,2]]);
  assert.equal(h.liveGroups.get(h.liveTabs.get(1).groupId).title, 'History');
});

test('an evidence change before native grouping keeps earlier work and re-ranks outstanding tabs', async () => {
  let applications = 0;
  const h = await fixture([1, 2, 3, 4, 5].map((id) => page(id)), [], ({tabs}) => {
    const name = tabs.some((t) => t.id === 5) ? 'Stale reference' : 'History';
    return [verdict(1, 'Music'), verdict(2, 'Music'), verdict(3, name), verdict(4, name)];
  }, {applySafely: async (operation) => {
    if (++applications === 2) await h.chrome.tabs.update(5, {title: 'Different topic'});
    return operation();
  }});
  const report = await h.sort();
  assert.equal(report.sorted, 4);
  assert.deepEqual([...h.liveGroups.values()].map((group) => group.title).sort(), ['History', 'Music']);
  assert.equal(h.calls.filter((c) => c.name === 'tabs.group').length, 2);
});

test('reusing an explicitly ungrouped tab for a different page allows it to join a group on the next click', async () => {
  const h = await fixture([page(1, {groupId: 10}), page(2, {groupId: 10})], [{id: 10, title: 'History'}],
    () => [verdict(2, 'History')]);
  await h.chrome.tabs.ungroup(2);
  await h.send('status');
  const oldPage = h.liveTabs.get(2).url;
  await h.chrome.tabs.update(2, {url: oldPage});
  await h.send('status');
  assert.equal(h.session.projectSortUsage.excluded[2], true);
  await h.chrome.tabs.update(2, {url: 'https://school.test/other-lesson', title: 'Haitian Revolution'});
  await h.send('status');
  assert.equal(h.session.projectSortUsage.excluded[2], undefined);
  assert.equal(h.local.projectSortExcludedPages.length, 1, 'navigating does not erase the ungroup decision for the original page');
  assert.equal((await h.sort()).sorted, 1);
  assert.equal(h.liveTabs.get(2).groupId, 10);
});

test('a later click sees changed page bodies at the same title and URL', async () => {
  let content = 'Biology notes';
  const seen = [];
  const h = await fixture([page(1),page(2)], [], (input) => {
    seen.push(input.tabs[0].pageContent);
    return [];
  }, {storage:{projectSortConfig:{enabled:true}}, pageContent:{read: async () => content, invalidate() {}, remove() {}}});
  await h.sort();
  content = 'History notes';
  await h.sort();
  assert.deepEqual(seen, ['Biology notes','History notes']);
});
