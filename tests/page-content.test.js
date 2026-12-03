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
