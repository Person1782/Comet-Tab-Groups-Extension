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

test('the sort receipt explains when a deeper local comparison falls back', async () => {
  const model = {texts: () => [], plan: () => [], async planAsync(input, review) {
    review.fallback = 'incomplete';
    return input.tabs.map(tab => verdict(tab.id, 'Physics'));
  }};
  const h = await fixture([page(1), page(2)], [], model.plan, {model});
  const result = await h.sort();
  assert.equal(result.sorted, 2);
  assert.equal(result.usedBaseline, true);
  assert.match(result.summary, /smaller local model/);
});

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
  assert.equal((await h.sort()).sorted, 2);
  assert.equal(h.liveTabs.get(1).groupId,h.liveTabs.get(2).groupId);
  assert.equal(h.liveTabs.get(3).groupId,-1);
  assert.equal(h.liveTabs.get(4).groupId,-1);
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

test('the sidebar window stays the sole target through a focus change, including page reads', async () => {
  const reads = [];
  const h = await fixture([page(1,{groupId:10}),page(2),page(3,{windowId:2,groupId:11}),page(4,{windowId:2}),page(5,{windowId:3})],
    [{id:10,title:'Optics'},{id:11,windowId:2,title:'Robotics'}],
    (input) => input.tabs.filter((t) => t.groupId < 0).map((t) => verdict(t.id, input.groups[0].title)),
    {pageContent:{read:async tab => {reads.push(tab.id); return '';}}});
  h.chrome.windows.getAll = () => assert.fail('A sort should never enumerate windows');
  const result = await h.send('sortNow', {windowId:2});
  assert.deepEqual(reads,[3,4]);
  assert.equal(result.sorted, 1);
  assert.equal(result.windowsChecked, 1);
  assert.match(result.summary, /1 tab in this window/);
  assert.equal(result.mode, 'on-demand');
  assert.equal(h.liveTabs.get(2).groupId, -1);
  assert.equal(h.liveTabs.get(4).groupId, 11);
  assert.equal(h.liveTabs.get(5).groupId, -1);
  assert.equal((await h.send('status', {windowId:2})).summary, result.summary);
  assert.equal((await h.send('status', {windowId:1})).summary, '');
  await h.sort();
  assert.equal(h.liveTabs.get(2).groupId, 10);
});

test('a closed or private window never redirects the request to the focused window', async () => {
  const h = await fixture([page(1), page(2)], [], () => assert.fail('Wrong window'));
  await assert.rejects(h.send('sortNow',{windowId:99}), /No window/);
  await assert.rejects(h.send('sortNow',{windowId:-2}), /regular browser window/);
  h.chrome.windows.get = async id => ({id, type:'normal', incognito:true});
  await assert.rejects(h.send('sortNow',{windowId:2}), /regular browser window/);
  assert.equal(h.liveGroups.size, 0);
});

test('progress reports actual batch sizes, model calls and verified group counts in the originating window', async () => {
  const pages = Array.from({length:5}, (_,i) => page(i + 1));
  const h = await fixture(pages, [], null, {
    pageContent:{
      async prepare(tabs, report) {
        await report(0, 2);
        await report(1, 2);
        return new Set();
      },
      read:async tab => tab.id < 3 ? 'Page content' : ''
    },
    semantic:{async embed(texts, {onBatch, onSecondaryBatch}) {
      await onBatch(3, texts.length);
      await onBatch(texts.length, texts.length);
      await onSecondaryBatch(2, 4);
      return new Map();
    }},
    model:{
      texts:({tabs}) => Object.assign(tabs.map(t => t.title), {e5Texts:tabs.slice(1).map(t => t.title)}),
      async planAsync(input, {onProgress, onWindowReview}) {
        await onProgress(3, 6);
        await onWindowReview(5);
        await onWindowReview(5, true);
        return [verdict(1, 'Optics'), verdict(2, 'Optics')];
      }
    }
  });
  await h.sort();
  const updates = h.calls.filter(call => call.name === 'storage.session.set')
    .map(call => call.args[0].projectSortProgress).filter(Boolean);
  const messages = updates.map(update => update.message).join('\n');
  for (const text of ['1 of 2 checked', 'tab 5 of 5', '2 with page text', 'MiniLM · 3 of 5',
    'Multilingual E5 · 2 of 4', '3 of 6 tab pairs', 'TabCrew to group 5 tabs', '5 tabs in reverse order',
    'Group 1 of 1 · Optics · 2 of 2 tabs sorted', '2 of 5 tabs sorted']) assert.ok(messages.includes(text), messages);
  const values = updates.map(update => update.percent);
  assert.deepEqual(values, [...values].sort((a,b) => a-b));
  assert.equal(values.at(-1), 100);
  assert.ok(updates.every(update => update.windowId === 1 && update.startedAt && /^Step [1-8] of 8/.test(update.label)));
});

test('concurrent explicit clicks coalesce only in the same window', async () => {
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
  const other = await h.send('status', {windowId:2});
  assert.equal(other.otherWindow, true);
  assert.equal(other.stage, undefined);
  await assert.rejects(h.send('sortNow',{windowId:2}), /another window/);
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

test('the sidebar reports unread Gmail bodies and excludes mailbox views, drafts, and a thread that navigated away', async () => {
  const {create} = require('../page-content');
  const mail = (id, route) => page(id, {url:'https://mail.google.com/mail/u/0/#' + route});
  const tabs = [mail(1,'inbox/one'), mail(2,'inbox/two'), mail(3,'inbox'), mail(4,'inbox/four?compose=edit'), mail(5,'inbox/five')];
  let h;
  const readIds = new Set();
  const reader = create({timeoutMs:50, api:{scripting:{async executeScript({target:{tabId:id}, args:[url]}) {
    readIds.add(id);
    if (id === 5) {
      await h.chrome.tabs.update(id, {url:url+'?compose=edit'});
      return [{result:{url:url+'?compose=edit', text:''}}];
    }
    return [{result:{url, text:id === 1 ? 'Subject and readable dosimetry message' : 'Generic subject', waitingForMessage:id === 2}}];
  }}}});
  h = await fixture(tabs, [], () => [], {pageContent:reader});
  const report = await h.sort();
  assert.equal(report.unreadGmail, 1);
  assert.match(report.summary, /Couldn’t read the message body in 1 Gmail conversation\./);
  assert.deepEqual([...readIds].sort(), [1,2,5]);
  assert.equal(JSON.stringify([h.session, h.local]).includes('readable dosimetry message'), false);
});

test('leaving a viewed thread captures its still-open body for a later frozen sort without automatic grouping', async () => {
  const url = 'https://mail.google.com/mail/u/0/#inbox/thread42';
  const mail = page(1, {url:'https://mail.google.com/mail/u/0/#inbox', active:true, status:'complete'});
  const text = 'Absorbed dose in the liver phantom';
  let at = 10000;
  let captures = 0;
  let planned;
  const done = deferred();
  const reader = require('../page-content').create({api:{
    permissions:{contains:async () => true},
    scripting:{async executeScript({target:{tabId}, args:[expected]}) {
      if (tabId !== 1) return [{result:{url:expected, text:'Simulation notes'}}];
      captures++;
      return [{result:{url:expected, text, waitingForMessage:false}}];
    }}
  }});
  const remember = reader.rememberViewed;
  reader.rememberViewed = async t => {await remember(t); done.resolve();};
  const h = await fixture([mail, page(2)], [], input => {planned = input; return [];}, {pageContent:reader, now:() => at});
  h.chrome.tabs.onActivated.emit({tabId:1, windowId:1});
  await h.send('status');
  await h.chrome.tabs.update(1,{url});
  await h.send('status');
  assert.equal(captures, 0);
  assert.equal(h.session.projectSortUsage.active[1].threadKey.length, 64);
  at += 3500;
  h.liveTabs.get(1).active = false;
  h.liveTabs.get(2).active = true;
  h.chrome.tabs.onActivated.emit({tabId:2, windowId:1});
  await done.promise;
  assert.equal(captures, 1);
  assert.equal(planned, undefined);
  await h.chrome.tabs.update(1, {frozen:true});
  const report = await h.sort();
  assert.equal(captures, 1);
  assert.equal(planned.tabs.find(t => t.id === 1).pageContent, text);
  assert.equal(report.unreadGmail, 0);
  assert.equal(JSON.stringify([h.local, h.session]).includes(text), false);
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

test('short topic names keep same-word projects distinct and remain stable on a second click', async () => {
  const common = 'Introduction to the Alpine terrain ';
  const projects = [common + 'survey and maps', common + 'survey and soil types'];
  const manual = 'Alpine terrain';
  const h = await fixture([
    page(1,{title:'Alpine terrain maps'}), page(2,{title:'Alpine terrain survey'}),
    page(3,{title:'Alpine terrain soil'}), page(4,{title:'Alpine terrain survey'}),
    page(5,{title:manual,groupId:10})], [{id:10, title:manual}],
    ({tabs}) => tabs.filter((tab) => tab.id !== 5).map((tab) => verdict(tab.id,projects[tab.id <= 2 ? 0 : 1])));
  assert.equal((await h.sort()).sorted, 4);
  const a = h.liveTabs.get(1).groupId;
  const b = h.liveTabs.get(3).groupId;
  const before = [a,b].map((id) => h.liveGroups.get(id).title);
  assert.notEqual(a, b);
  assert.notEqual(before[0], before[1]);
  assert.ok(before.every((name) => name.length <= 24 && name.split(' ').length <= 3 && name !== manual));
  assert.equal(h.liveGroups.get(10).title, manual);
  assert.equal((await h.sort()).sorted, 0);
  assert.deepEqual([a,b].map((id) => h.liveGroups.get(id).title), before);
});

test('explicit sort shortens a proven legacy generated name and keeps a manually named group intact', async () => {
  const {createHash} = require('node:crypto');
  const raw = 'A comprehensive introduction to coral reef restoration';
  const manual = 'My own detailed label for this particular reef';
  const tabs = [page(1,{groupId:10,title:'Coral reef restoration'}),page(2,{groupId:10,title:'Coral reef'}),
    page(3,{groupId:11}),page(4,{groupId:11})];
  const placed = Object.fromEntries(tabs.map((t) => [t.id,{groupId:t.groupId,windowId:1,generatedTitle:raw,
    pageKey:createHash('sha256').update(t.url).digest('hex')}]));
  const h = await fixture(tabs,[{id:10,title:raw,color:'grey'},{id:11,title:manual,color:'grey'}],()=>[],
    {session:{projectSortUsage:{placed}}});
  const report = await h.sort();
  assert.equal(report.renamed, 1);
  assert.equal(h.liveGroups.get(10).title, 'Coral reef');
  assert.equal(h.liveGroups.get(11).title, manual);
  assert.equal(h.session.projectSortUsage.placed[1].sourceTitle, raw);
});

test('a generic generated label uses a topic shared by multiple member headings', async () => {
  const h = await fixture([page(1,{title:'Clinical dosimetry workbook'}), page(2,{title:'Clinical dosimetry measurements'})],
    [], ({tabs}) => tabs.map((tab) => verdict(tab.id,'Research')));
  await h.sort();
  const grp = h.liveTabs.get(1).groupId;
  assert.equal(h.liveGroups.get(grp).title, 'Dosimetry');
  assert.equal(h.liveTabs.get(2).groupId, grp);
  assert.equal((await h.sort()).sorted, 0);
});

function generatedPlacement(tab, generatedTitle, sourceTitle) {
  const {createHash} = require('node:crypto');
  return {groupId:tab.groupId, windowId:1, generatedTitle, sourceTitle,
    pageKey:createHash('sha256').update(tab.url).digest('hex')};
}

test('repairing a previously shortened label keeps both names attached to its existing group', async () => {
  const source = 'An introduction to coral reef restoration';
  const old = 'Research';
  const tabs = [page(1,{groupId:10,title:'Coral reef restoration'}),page(2,{groupId:10,title:'Coral reef survey'}),
    page(3,{title:'Coral reef maps'}),page(4,{title:'Coral reef sampling'})];
  const placed = {1:generatedPlacement(tabs[0],old,source),2:generatedPlacement(tabs[1],old,source)};
  const h = await fixture(tabs,[{id:10,title:old,color:'grey'}],()=>[verdict(3,old),verdict(4,source)],
    {session:{projectSortUsage:{placed}}});
  const report = await h.sort();
  assert.equal(report.renamed,1);
  const name = h.liveGroups.get(10).title;
  assert.match(name,/coral|reef/i);
  assert.equal(h.liveGroups.size,1);
  assert.deepEqual(tabs.map(t=>h.liveTabs.get(t.id).groupId),[10,10,10,10]);
  for (const t of tabs) assert.equal(h.session.projectSortUsage.placed[t.id].sourceTitle,source);
  assert.equal((await h.sort()).renamed,undefined);
  assert.equal(h.liveGroups.get(10).title,name);
});

test('a cold reload replays the full former heading without claiming its tabs as placements', async () => {
  const original = 'We plan to do Mount Hood';
  const tabs = [page(1,{groupId:10,title:original,url:'https://www.perplexity.ai/search/hood-route'}),
    page(2,{groupId:10,title:'mount hood - Google Search',url:'https://www.google.com/search?q=mount+hood'}),
    page(3,{groupId:10,title:original,url:'https://www.perplexity.ai/search/hood-lodging'})];
  const replay = require('../project-model').matchesGeneratedReferenceTitle;
  const model = {matchesGeneratedReferenceTitle:replay,texts:()=>[],plan:input=>{
    assert.deepEqual(input.ownedTabIds,[]);
    return [];
  }};
  assert.equal(replay({group:{title:original},tabs}),true);
  assert.equal(replay({group:{title:original},tabs:[...tabs,page(4,{title:'Linear algebra worksheet'})]}),false);
  const h = await fixture(tabs,[{id:10,title:original,color:'grey'}],null,{model});
  assert.equal((await h.sort()).renamed,1);
  assert.equal(h.liveGroups.get(10).title.toLowerCase(),'mount hood');
  assert.equal((await h.sort()).renamed,undefined);
  assert.equal(h.calls.filter(c=>c.name==='tabs.group').length,0);
});

test('an ambiguous old name cannot route fresh tabs into either of two existing projects', async () => {
  const source = 'Introduction to alpine terrain survey';
  const groups = [{id:10,title:'Terrain maps',color:'grey'},{id:20,title:'Soil sampling',color:'grey'}];
  const tabs = [page(1,{groupId:10}),page(2,{groupId:10}),page(3,{groupId:20}),page(4,{groupId:20}),page(5),page(6)];
  const placed = Object.fromEntries(tabs.slice(0,4).map(t=>[t.id,generatedPlacement(t,t.groupId===10?groups[0].title:groups[1].title,source)]));
  const h = await fixture(tabs,groups,()=>[verdict(5,source),verdict(6,source)],{session:{projectSortUsage:{placed}}});
  assert.equal((await h.sort()).sorted,0);
  assert.deepEqual([...h.liveGroups.keys()],[10,20]);
  assert.equal(h.liveTabs.get(5).groupId,-1);
  assert.equal(h.liveTabs.get(6).groupId,-1);
});

test('manual edits and archived names take precedence over a replayed heading', async () => {
  const original = 'We plan to do Mount Hood';
  const model = {matchesGeneratedReferenceTitle:()=>true,texts:()=>[],plan:()=>[]};
  const tabs = [page(1,{groupId:10,title:original}),page(2,{groupId:10,title:'Mount Hood'}),
    page(3,{groupId:11,title:original}),page(4,{groupId:11,title:'Mount Hood'})];
  const savedName = 'Mount Hood climbing research notes';
  const archived = {id:'saved-trip',title:savedName,tabs:[]};
  const h = await fixture(tabs,[{id:10,title:original,color:'grey'},{id:11,title:savedName,color:'grey'}],null,
    {model, storage:{savedTabGroups:[archived]}, session:{projectSortUsage:{placed:{1:generatedPlacement(tabs[0],'Former title')}}}});
  assert.equal((await h.sort()).renamed,undefined);
  assert.equal(h.liveGroups.get(10).title,original);
  assert.equal(h.liveGroups.get(11).title,savedName);
});

test('a verified Gmail destination survives its group name being repaired on the same click', async () => {
  const old = 'Research';
  const tabs = [page(1,{groupId:10,title:'Weekly notes',url:'https://mail.google.com/mail/u/0/#inbox/abcdef1234567890'}),
    page(2,{groupId:10,title:'Book club'}),page(3,{groupId:20,title:'Clinical dosimetry workbook'}),
    page(4,{groupId:20,title:'Clinical dosimetry measurements'})];
  const placed = Object.fromEntries(tabs.map(t=>[t.id,generatedPlacement(t,t.groupId===10?'Reading':old)]));
  const model = {texts:()=>[],plan:()=>[],planAsync:async input=>{
    assert.deepEqual(input.reassessmentMailIds,[1]);
    return [{...verdict(1,old),subject:true,verifiedThreadMove:true}];
  }};
  const pageContent = {messageStatus:tab=>tab.id===1?true:undefined,
    read:async tab=>tab.id===1?'Please check the absorbed dose measurement.':'',remove(){},invalidate(){}};
  const h = await fixture(tabs,[{id:10,title:'Reading',color:'grey'},{id:20,title:old,color:'grey'}],null,
    {session:{projectSortUsage:{placed}},model,pageContent});
  const result = await h.sort();
  assert.equal(result.renamed,1);
  assert.equal(result.sorted,1);
  assert.equal(h.liveGroups.get(20).title,'Dosimetry');
  assert.equal(h.liveTabs.get(1).groupId,20);
  assert.equal(h.liveTabs.get(2).groupId,10);
});

async function earlierThreadPlacement(interrupt, verified = true) {
  const thread = 'https://mail.google.com/mail/u/0/#inbox/abcdef1234567890';
  let body = false, calls = 0, harness;
  const pageContent = {
    messageStatus:tab => tab.id === 1 ? body : undefined,
    read:async tab => tab.id === 1 ? body ? 'Please compare absorbed dose in our medical physics simulation.' : 'Weekly notes' : '',
    remove() {}, invalidate() {}
  };
  const model = {texts:() => [], plan:() => [], async planAsync(input) {
    calls++;
    if (calls === 1) return [verdict(1,'Planning'), verdict(2,'Planning')];
    if (!input.reassessmentMailIds.includes(1)) return [];
    assert.equal(input.tabs.find(t => t.id === 1).groupId, -1);
    assert.match(input.tabs.find(t => t.id === 1).pageContent, /absorbed dose/);
    if (interrupt) await interrupt(harness);
    return [{...verdict(1,'Medical Physics'), subject:true, verifiedThreadMove:verified}];
  }};
  harness = await fixture([page(1,{url:thread,title:'Weekly notes'}),page(2),page(3,{groupId:10}),page(4,{groupId:10}),page(5)],
    [{id:10,title:'Medical Physics'}], model.plan, {model,pageContent});
  assert.equal((await harness.sort()).sorted, 2);
  const oldGroup = harness.liveTabs.get(1).groupId;
  assert.equal(harness.liveGroups.get(oldGroup).title, 'Planning');
  return {h:harness, oldGroup, ready(){body=true;}};
}

test('available thread body can correct one previous generated placement without moving siblings',async()=>{
  const {h,oldGroup,ready}=await earlierThreadPlacement();
  ready();
  assert.equal((await h.sort()).sorted,1);
  assert.equal(h.liveTabs.get(1).groupId,10);
  assert.equal(h.liveTabs.get(2).groupId,oldGroup);
  assert.equal(h.liveTabs.get(4).groupId,10);
});

test('an owned Gmail thread requires readable content and a verified destination',async()=>{
  const {h,oldGroup,ready}=await earlierThreadPlacement(undefined,false);
  assert.equal((await h.sort()).sorted,0);
  ready();
  assert.equal((await h.sort()).sorted,0);
  assert.equal(h.liveTabs.get(1).groupId,oldGroup);
});

for (const [name, mutate] of Object.entries({
  'source title': async h => h.chrome.tabGroups.update(h.liveTabs.get(1).groupId,{title:'My project'}),
  'member joined source': async h => h.chrome.tabs.group({groupId:h.liveTabs.get(1).groupId,tabIds:[5]}),
  'member joined destination': async h => h.chrome.tabs.group({groupId:10,tabIds:[5]}),
  'new source sharing': async h => {h.liveGroups.get(h.liveTabs.get(1).groupId).shared=true;},
  'destination archived': async h => {h.local.activeCollectionGroups={10:{collection:'Saved'}};}
})) {
  test('Gmail correction rechecks '+name+' during inference',async()=>{
    let mutated=false;
    const {h,oldGroup,ready}=await earlierThreadPlacement(async h=>{if(!mutated){mutated=true;await mutate(h);}});
    ready();await h.sort();
    assert.equal(h.liveTabs.get(1).groupId,oldGroup);
  });
}

test('manually renaming the original generated group ends individual Gmail reassessment',async()=>{
  const {h,oldGroup,ready}=await earlierThreadPlacement();
  await h.chrome.tabGroups.update(oldGroup,{title:'My reading list'});ready();
  assert.equal((await h.sort()).sorted,0);
  assert.equal(h.liveTabs.get(1).groupId,oldGroup);
});

function commonGroup(h, ids) {
  const id = h.liveTabs.get(ids[0]).groupId;
  assert.ok(h.liveGroups.has(id), 'expected the tabs to belong to a native group');
  for (const tabId of ids) assert.equal(h.liveTabs.get(tabId).groupId, id, 'group for tab ' + tabId);
  return id;
}

const chessPages = () => [
  page(1, {title:'Chess tactics for my weekend practice', url:'https://chess.test/puzzles/forks'}),
  page(2, {title:'Chess tactics puzzle of the day', url:'https://board.test/puzzles/pins'}),
  page(3, {title:'Weekend chess tournament registration', url:'https://league.test/open/signup'}),
  page(4, {title:'Pairings for the weekend chess tournament', url:'https://ratings.test/events/results'})
];

const chessFacet = ({id}) => id <= 2 ? 'Chess tactics' : id <= 4 ? 'Chess tournaments' : 'Chess endgames';

test('interest grouping combines separate facets and accepts a later tab on another click', async () => {
  const h = await fixture(chessPages(), [], ({tabs}) => tabs.filter(tab => tab.groupId === -1)
    .map(tab => verdict(tab.id, chessFacet(tab))));
  await h.sort();
  const chess = commonGroup(h, [1, 2, 3, 4]);
  assert.match(h.liveGroups.get(chess).title, /^chess$/i);
  assert.equal((await h.sort()).sorted, 0);
  const page = await h.chrome.tabs.create({url:'https://endgame.test/rook', title:'Rook endgames for weekend chess practice'});
  await h.sort();
  assert.equal(h.liveTabs.get(page.id).groupId, chess);
  assert.equal((await h.sort()).sorted, 0);
  assert.equal(h.liveGroups.size, 1);
});

test('interest grouping consolidates two existing generated facets even when the planner leaves them alone', async () => {
  const tabs = chessPages().map(tab => ({...tab,groupId:tab.id <= 2 ? 10 : 11}));
  const groups = [{id:10,title:'Chess tactics',color:'grey'},{id:11,title:'Chess tournaments',color:'grey'}];
  const placed = Object.fromEntries(tabs.map(tab => [tab.id,generatedPlacement(tab, chessFacet(tab))]));
  const h = await fixture(tabs, groups, () => [], {session:{projectSortUsage:{placed}}});
  await h.sort();
  const first = commonGroup(h, [1, 2, 3, 4]);
  assert.equal(h.liveGroups.size, 1);
  for (const tab of tabs) {
    const record = h.session.projectSortUsage.placed[tab.id];
    assert.equal(record.groupId, first);
    assert.equal(record.generatedTitle, h.liveGroups.get(first).title);
  }
  assert.equal((await h.sort()).sorted, 0);
  assert.equal(commonGroup(h, [1, 2, 3, 4]), first);
});

const photoPages = () => [
  page(1, {title:'Photography portfolio',url:'https://classroom.google.com/c/demo/a/portfolio'}),
  page(2, {title:'Exposure reference',url:'https://notes.test/exposure'}),
  page(3, {title:'Weekend photography walk',url:'https://events.test/wildflowers'}),
  page(4, {title:'My photography album',url:'https://docs.google.com/document/d/personal-album'})
];
const photoExcerpts = {
  1:'Photography class assignment. Submit your graded portfolio before Friday.',
  2:'Our photography teacher assigned this exercise for homework. Follow the grading rubric.',
  3:'Our local photography club is hosting a weekend photo walk for hobbyists.',
  4:'I photograph wildflowers for fun. My personal photography album from weekend trips.'
};
const photoReader = {read:async tab => photoExcerpts[tab.id] || '', invalidate(){}, remove(){}};
const allPhotography = ({tabs}) => tabs.map(tab => verdict(tab.id, 'Photography'));

function assertPhotoPurposes(h) {
  const school = commonGroup(h, [1, 2]);
  const personal = commonGroup(h, [3, 4]);
  assert.notEqual(school, personal, 'coursework and recreational photography have different purposes');
  assert.notEqual(h.liveGroups.get(school).title.toLowerCase(), h.liveGroups.get(personal).title.toLowerCase());
  return [school, personal];
}

test('interest grouping splits identical proposals using school and personal purpose from page text', async () => {
  const h = await fixture(photoPages(), [], allPhotography, {pageContent:photoReader});
  await h.sort();
  const initial = assertPhotoPurposes(h);
  assert.equal((await h.sort()).sorted, 0);
  assert.deepEqual(assertPhotoPurposes(h), initial);
});

async function previouslyMixedPhotos(tabs, options = {}) {
  const members = tabs.map(tab => ({...tab,groupId:10}));
  const placed = Object.fromEntries(members.map(tab => [tab.id,generatedPlacement(tab, 'Photography')]));
  return fixture(members, [{id:10,title:'Photography',color:'grey'}], allPhotography,
    {session:{projectSortUsage:{placed}}, pageContent:photoReader, ...options});
}

test('interest grouping separates an established mixed group when every placement still belongs to the sorter', async () => {
  const h = await previouslyMixedPhotos(photoPages());
  await h.sort();
  const initial = assertPhotoPurposes(h);
  assert.equal((await h.sort()).sorted, 0);
  assert.deepEqual(assertPhotoPurposes(h), initial);
});

test('interest grouping separates a lone personal tab that was previously grouped with coursework', async () => {
  const h = await previouslyMixedPhotos(photoPages().slice(0, 3));
  await h.sort();
  const school = commonGroup(h, [1, 2]);
  assert.notEqual(h.liveTabs.get(3).groupId, school);
  await h.sort();
  assert.equal(commonGroup(h, [1, 2]), school);
  assert.notEqual(h.liveTabs.get(3).groupId, school);
});

test('interest grouping keeps school and personal work apart when a manually named group owns the base name', async () => {
  const tabs = photoPages().map(tab => tab.id <= 2 ? {...tab,groupId:10} : tab);
  tabs.push(page(5, {groupId:11,title:'Shared photography class resources'}));
  const groups = [{id:10,title:'Photography',color:'blue'}, {id:11,title:'Fieldwork',shared:true,color:'grey'}];
  const h = await fixture(tabs, groups, ({tabs}) => tabs.filter(tab => tab.groupId === -1)
    .map(tab => verdict(tab.id, 'Photography')), {pageContent:photoReader});
  await h.sort();
  assert.equal(commonGroup(h, [1, 2]), 10);
  assert.notEqual(commonGroup(h, [3, 4]), 10);
  assert.equal(h.liveGroups.get(10).title, 'Photography');
  assert.equal(h.liveTabs.get(5).groupId, 11);
  assert.equal(h.liveGroups.get(11).title, 'Fieldwork');
});

test('interest grouping abandons an inferred split when a user adds a member before the move', async () => {
  let h;
  let extra;
  h = await previouslyMixedPhotos(photoPages(), {applySafely:async operation => {
    if (!extra) {
      extra = await h.chrome.tabs.create({url:'https://notes.test/library',title:'Library'});
      await h.chrome.tabs.group({groupId:10,tabIds:[extra.id]});
    }
    return operation();
  }});
  await h.sort();
  assert.ok(extra, 'the test intervened during the attempted split');
  assert.equal(commonGroup(h, [1, 2, 3, 4, extra.id]), 10);
});

test('interest grouping keeps class reading separate from a personal book club across sites', async () => {
  const tabs = [
    page(1,{title:'Class handout: the narrator’s point of view'}),
    page(2,{title:'Comprehension check for chapter eleven'}),
    page(3,{title:'Our community book club picks for the weekend'}),
    page(4,{title:'Book club voting for next month’s novel'})
  ];
  const excerpts = [
    'The instructor expects a written response on this week’s reading.',
    'Use the marking scheme to check the evidence in your book report.',
    'We read mystery novels for pleasure after work.',
    'The neighborhood book club chooses its next mystery.'
  ];
  const h = await fixture(tabs, [], ({tabs}) => tabs.map(tab => verdict(tab.id, tab.id <= 2 ? 'Reading' : 'Book club')),
    {pageContent:{read:async tab => excerpts[tab.id - 1], invalidate(){}, remove(){}}});
  await h.sort();
  assert.notEqual(commonGroup(h, [1, 2]), commonGroup(h, [3, 4]));
});

test('interest grouping keeps a school destination distinct from an old personal-group alias', async () => {
  const tabs = [
    page(1,{groupId:10,title:'My weekend chess practice'}),
    page(2,{groupId:10,title:'Personal chess tournament calendar'}),
    page(3,{title:'Chess homework: endgame evaluation'}),
    page(4,{title:'Graded chess assignment: opening principles'})
  ];
  const placed = Object.fromEntries(tabs.slice(0, 2).map(tab => [tab.id,generatedPlacement(tab, 'Chess', 'Chess class')]));
  const h = await fixture(tabs, [{id:10,title:'Chess',color:'grey'}],
    ({tabs}) => tabs.filter(tab => tab.groupId === -1).map(tab => verdict(tab.id, 'Chess class')),
    {session:{projectSortUsage:{placed}}});
  await h.sort();
  assert.equal(commonGroup(h, [1, 2]), 10);
  const school = commonGroup(h, [3, 4]);
  assert.notEqual(school, 10);
  assert.notEqual(h.liveGroups.get(school).title, 'Chess');
  assert.equal((await h.sort()).sorted, 0);
  assert.equal(commonGroup(h, [3, 4]), school);
});

test('an opaque old project alias cannot send leisure pages into a coursework group on the first click', async () => {
  const tabs = [
    page(1, {title:'Knitting homework', groupId:10}),
    page(2, {title:'Knitting assignment for my teacher', groupId:10}),
    page(3, {title:'Weekend knitting with friends'}),
    page(4, {title:'Personal knitting project'})
  ];
  const placed = Object.fromEntries(tabs.slice(0, 2).map(tab =>
    [tab.id, generatedPlacement(tab, 'Knitting', 'Needlecraft')]));
  const h = await fixture(tabs, [{id:10, title:'Knitting', color:'grey'}], ({tabs}) =>
    tabs.filter(tab => tab.groupId === -1).map(tab => verdict(tab.id, 'Needlecraft')),
  {session:{projectSortUsage:{placed}}});
  await h.sort();
  const school = commonGroup(h, [1, 2]);
  const personal = commonGroup(h, [3, 4]);
  assert.notEqual(school, personal);
  assert.equal((await h.sort()).sorted, 0);
  assert.equal(commonGroup(h, [1, 2]), school);
  assert.equal(commonGroup(h, [3, 4]), personal);
});

test('a second click preserves outside reading when only its original model label identified the purpose', async () => {
  const tabs = [
    page(1, {title:'Assigned reading: chapter one'}), page(2, {title:'Assigned reading: chapter two'}),
    page(3, {title:'Chapter bookmarks'}), page(4, {title:'Book recommendations'})
  ];
  const h = await fixture(tabs, [], ({tabs}) => tabs.filter(tab => tab.groupId === -1)
    .map(tab => verdict(tab.id, tab.id <= 2 ? 'Reading' : 'Outside reading')));
  await h.sort();
  const school = commonGroup(h, [1, 2]);
  const personal = commonGroup(h, [3, 4]);
  assert.notEqual(school, personal);
  assert.equal((await h.sort()).sorted, 0);
  assert.equal(commonGroup(h, [1, 2]), school);
  assert.equal(commonGroup(h, [3, 4]), personal);
});

test('invalid instructions leave groups and the saved prompt intact', async () => {
  const h = await fixture([page(1), page(2)], [], () => [], {storage:{projectSortPrompt:'Group by website'}});
  await assert.rejects(h.send('sortNow', {prompt:'something unsupported'}), /each instruction/);
  assert.equal((await h.send('status')).prompt, 'Group by website');
  assert.equal(h.liveTabs.get(1).groupId, -1);
  const reset = await h.send('sortNow', {prompt:''});
  assert.equal(reset.prompt, '');
  assert.equal(reset.sorted, 0);
});

test('separate-topic instructions use page content and leave unrelated tabs to the default sorter', async () => {
  const bodies = ['robotics motor', 'robotics wheel', 'biology cells', 'biology plants', 'pasta', 'pizza'];
  const h = await fixture(bodies.map((_,i) => page(i+1)), [], () => bodies.map((_,i) => verdict(i+1, 'General')), {
    pageContent:{read:async tab => bodies[tab.id - 1], messageStatus:() => null}
  });
  await h.send('sortNow', {prompt:'Keep robotics and biology separate'});
  assert.deepEqual(bodies.map((_,i) => h.liveGroups.get(h.liveTabs.get(i+1).groupId)?.title),
    ['Robotics','Robotics','Biology','Biology','General','General']);
});
