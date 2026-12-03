const test = require('node:test');
const assert = require('node:assert/strict');
const {create} = require('../page-content');

const tab = {id: 1, url: 'https://example.org/reading', status: 'complete', active: true};
const result = (text, url = tab.url) => [{frameId: 0, result: {url, text}}];

test('an in-flight page read is shared, expires, and cannot survive navigation', async () => {
  const reads = [];
  let clock = 1000;
  const api = {scripting: {executeScript(options) {
    assert.equal(options.world, 'ISOLATED');
    assert.deepEqual(options.target, {tabId: 1, frameIds: [0]});
    return new Promise((resolve) => reads.push(resolve));
  }}};
  const reader = create({api, now: () => clock});
  const one = reader.read(tab);
  const two = reader.read(tab);
  assert.equal(reads.length, 1);
  reads[0](result('Medieval Europe'));
  assert.deepEqual(await Promise.all([one, two]), ['Medieval Europe', 'Medieval Europe']);
  assert.equal(await reader.read(tab), 'Medieval Europe');
  clock += 61000;
  const stale = reader.read(tab);
  reader.invalidate(tab.id);
  const newer = reader.read(tab);
  reads[1](result('Obsolete article'));
  reads[2](result('The Industrial Revolution'));
  assert.equal(await stale, '');
  assert.equal(await newer, 'The Industrial Revolution');
  reader.remove(tab.id);
  const wrongUrl = reader.read(tab);
  reads[3](result('Other page', 'https://example.org/different'));
  assert.equal(await wrongUrl, '');
});

test('restricted, unresponsive, hidden-profile and discarded pages fall back to metadata', async () => {
  let calls = 0;
  const api = {scripting: {executeScript() { calls++; return new Promise(() => {}); }}};
  const reader = create({api, timeoutMs: 10});
  for (const changes of [{url: 'comet://settings'}, {incognito:true}, {pinned:true}, {discarded:true}, {frozen:true}, {status:'loading'}]) {
    assert.equal(await reader.read({...tab, ...changes}), '');
  }
  assert.equal(calls, 0);
  assert.equal(await reader.read(tab), '');
  assert.equal(calls, 1);
  const restricted = create({api: {scripting: {executeScript: async () => { throw Error('No host access'); }}}});
  assert.equal(await restricted.read(tab), '');
});

test('a blank background page is retried after hydration and a one-time sort can retry it immediately', async () => {
  let time = 1000;
  let value = '';
  let calls = 0;
  const reader = create({api:{scripting:{async executeScript() {calls++; return result(value);}}}, now:() => time});
  const background = {...tab, active:false};
  assert.equal(await reader.read(background), '');
  value = 'French Revolution';
  time += 500;
  assert.equal(await reader.read(background), '');
  assert.equal(calls, 1);
  assert.equal(await reader.read(background, {refresh:true}), value);
  assert.equal(calls, 2);
  assert.equal(await reader.read(background), value);
  assert.equal(calls, 2);
  reader.invalidate(tab.id);
  value = ' ';
  assert.equal(await reader.read(background), '');
  value = 'Industrialization';
  time += 9000;
  assert.equal(await reader.read(background), value);
});

test('granting page access expires a cached failed read', async () => {
  let allowed = false;
  let onGrant;
  const api = {
    permissions:{onAdded:{addListener(f) {onGrant = f;}}},
    scripting:{async executeScript() {if (!allowed) throw Error('Site access withheld'); return result('Otters');}}
  };
  const reader = create({api});
  assert.equal(await reader.read(tab), '');
  allowed = true;
  onGrant();
  assert.equal(await reader.read(tab), 'Otters');
});

test('the next click reads new replies even when the Gmail conversation URL stays the same', async () => {
  const thread = {...tab, url:'https://mail.google.com/mail/u/0/#inbox/thread123'};
  let text = 'Meeting agenda';
  let reads = 0;
  const reader = create({api:{scripting:{async executeScript() { reads++; return result(text, thread.url); }}}, now:() => 1000});
  assert.equal(await reader.read(thread, {refresh:true}), 'Meeting agenda');
  text = 'New reply about absorbed dose and phantom measurements';
  const a = reader.read(thread, {refresh:true});
  const b = reader.read(thread, {refresh:true});
  assert.deepEqual(await Promise.all([a,b]), [text,text]);
  assert.equal(reads, 2);
});

test('a background Gmail thread waits for its message when only the subject has rendered', async () => {
  const url = 'https://mail.google.com/mail/u/0/#inbox/thread123';
  let calls = 0;
  const reader = create({api:{scripting:{async executeScript() {
    return [{result: {url, text: ++calls === 1 ? 'Meeting' : 'Meeting Absorbed dose in a Y-90 liver phantom',
      waitingForMessage: calls === 1}}];
  }}}});
  assert.match(await reader.read({...tab, url, active:false}, {refresh:true}), /Y-90/);
  assert.equal(calls, 2);
  assert.equal(reader.messageStatus({...tab, url}), true);
  reader.invalidate(tab.id, {frozen:true});
  assert.match(await reader.read({...tab, url, frozen:true}), /Y-90/);
  reader.invalidate(tab.id);
  assert.equal(await reader.read({...tab, url, frozen:true}), '');
  assert.equal(reader.messageStatus({...tab, url}), false);
});

test('an explicit sort wakes permitted discarded pages in place and skips mail lists, draft routes and redirects', async () => {
  const urls = ['https://mail.google.com/mail/u/0/#inbox/thread123', 'https://example.test/medical-physics',
    'https://mail.google.com/mail/u/0/#inbox', 'https://mail.google.com/mail/u/0/#inbox/thread123?compose=edit',
    'https://withheld.example/guide', 'https://example.test/redirect', 'https://example.test/pinned'];
  const tabs = urls.map((url, id) => ({id, url, windowId:2, groupId:-1, status:'unloaded', discarded:true, active:false, pinned:id === 6}));
  const restored = new Map();
  const reads = [];
  const api = {
    permissions:{contains: async ({origins}) => !origins[0].includes('withheld')},
    tabs:{get: async id => restored.get(id) || tabs[id], async reload(id) {
      restored.set(id, {...tabs[id], url: id === 5 ? 'https://other.example/' : urls[id], discarded:false, status:'complete'});
    }},
    scripting:{executeScript: async ({target:{tabId}}) => {
      reads.push(tabId);
      return result('Absorbed dose', urls[tabId]);
    }}
  };
  const reader = create({api});
  const prepared = await reader.prepare(tabs);
  assert.deepEqual([...prepared].sort(), [0,1]);
  assert.deepEqual([...restored.keys()].sort(), [0,1,5]);
  assert.deepEqual(reads.sort(), [0,1]);
  assert.equal(await reader.read(restored.get(0)), 'Absorbed dose');
  assert.equal(reads.length, 2);
});

test('a frozen renderer that thaws after the deadline skips the page contents', async () => {
  const vm = require('node:vm');
  let capture;
  const reader = create({timeoutMs:15, api:{scripting:{executeScript(opts) {
    capture = opts;
    return new Promise(() => {});
  }}}});
  assert.equal(await reader.read({...tab, frozen:true, active:false}, {refresh:true}), '');
  const context = {location:{href:tab.url}, args:capture.args};
  // There is no document object in this context. Reading the DOM would throw.
  const late = vm.runInNewContext('(' + capture.func.toString() + ')(...args)', context);
  assert.equal(late.text, '');
  assert.equal(late.url, tab.url);
});

test('only the viewed thread body is retained in memory, until navigation, permission loss, closure or expiry', async () => {
  const url = 'https://mail.google.com/mail/u/0/#inbox/thread123';
  const inactive = {...tab, url, active:false};
  const text = 'Absorbed dose comparison';
  let revoke, finish;
  let calls = 0;
  const api = {permissions:{contains:async () => true, onRemoved:{addListener(f) { revoke = f; }}},
    scripting:{async executeScript({args:[expected]}) {
      calls++;
      if (finish === null) await new Promise(resolve => {finish = resolve;});
      return [{result:{url:expected, text, waitingForMessage:false}}];
    }}};
  const reader = create({api, viewedTtlMs:45});
  for (const changes of [{active:true}, {discarded:true}, {frozen:true}, {pinned:true}, {incognito:true},
    {url:'https://mail.google.com/mail/u/0/#inbox'}, {url:url+'?compose=draft'}, {url:'https://example.test/page'}]) {
    await reader.rememberViewed({...inactive, ...changes});
  }
  assert.equal(calls, 0);
  api.tabs = {get:async () => ({...inactive, url:url.replace('/0/','/1/')})};
  await reader.rememberViewed(inactive);
  assert.equal(calls, 0);
  api.tabs.get = async () => inactive;
  api.permissions.contains = async () => false;
  await reader.rememberViewed(inactive);
  assert.equal(calls, 0);
  api.permissions.contains = async () => true;
  await reader.rememberViewed(inactive);
  reader.invalidate(1, {frozen:true});
  assert.equal(await reader.read({...inactive, frozen:true}), text);
  assert.equal(await reader.read({...inactive, frozen:true, url:url.replace('/0/','/1/')}), '');
  revoke();
  assert.equal(reader.messageStatus(inactive), false);
  await reader.rememberViewed(inactive);
  reader.remove(1);
  assert.equal(reader.messageStatus(inactive), false);
  finish = null;
  const pending = reader.rememberViewed(inactive);
  while (!finish) await new Promise(resolve => setImmediate(resolve));
  reader.invalidate(1);
  finish();
  await pending;
  assert.equal(reader.messageStatus(inactive), false);
  await reader.rememberViewed(inactive);
  assert.equal(reader.messageStatus(inactive), true);
  await new Promise(resolve => setTimeout(resolve, 65));
  assert.equal(reader.messageStatus(inactive), false);
});
