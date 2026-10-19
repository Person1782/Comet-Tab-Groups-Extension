const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Parse the shipped HTML into the small DOM surface used by sidebar.js.
class Element {
  constructor(tagName, document) {
    this.tagName = tagName.toLowerCase();
    this.document = document;
    this.children = [];
    this.attributes = {};
    this.listeners = new Map();
    this.style = { setProperty() {} };
    this.className = '';
    this.disabled = false;
    this.hidden = false;
    this.checked = false;
    this.open = false;
    this.value = '';
    this.content = '';
    this.classList = {
      toggle: (name, enabled) => {
        const values = new Set(this.className.split(/\s+/).filter(Boolean));
        if (enabled ?? !values.has(name)) values.add(name);
        else values.delete(name);
        this.className = [...values].join(' ');
      },
      add: (name) => this.classList.toggle(name, true),
      contains: (name) => this.className.split(/\s+/).includes(name)
    };
  }
  set textContent(value) { this.content = String(value); this.children = []; }
  get textContent() { return this.content + this.children.map((child) => child.textContent).join(''); }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.content = ''; this.children = children; }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === 'class') this.className = String(value);
    else if (name === 'hidden') this.hidden = true;
    else if (['id', 'name', 'type', 'value'].includes(name)) this[name] = String(value);
  }
  getAttribute(name) { return this.attributes[name] ?? null; }
  matches(selector) {
    if (selector.startsWith('#')) return this.id === selector.slice(1);
    if (selector.startsWith('.')) return this.classList.contains(selector.slice(1));
    const match = selector.match(/^([a-z]+)?(?:\[([^=]+)="([^"]+)"\])?(:checked)?$/);
    return Boolean(match && (!match[1] || this.tagName === match[1]) &&
      (!match[2] || this[match[2]] === match[3]) && (!match[4] || this.checked));
  }
  querySelectorAll(selector) {
    return this.children.flatMap((child) => [
      ...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)
    ]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  addEventListener(name, listener) {
    if (!this.listeners.has(name)) this.listeners.set(name, []);
    this.listeners.get(name).push(listener);
  }
  dispatch(name) {
    const event = { type: name, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    const results = (this.listeners.get(name) ?? []).map((listener) => listener(event));
    return { event, results };
  }
  focus() { this.document.activeElement = this; }
  showModal() { this.open = true; }
  close() { this.open = false; this.dispatch('close'); }
}

function documentFixture() {
  const document = new Element('document');
  document.document = document;
  document.createElement = (tagName) => new Element(tagName, document);
  const html = fs.readFileSync(path.join(__dirname, '..', 'sidebar.html'), 'utf8');
  const stack = [document];
  for (const token of html.match(/<[^>]+>|[^<]+/g)) {
    if (token.startsWith('<!')) continue;
    if (token.startsWith('</')) { stack.pop(); continue; }
    if (!token.startsWith('<')) { stack.at(-1).content += token; continue; }
    const tagName = token.match(/^<([a-z0-9-]+)/i)?.[1];
    if (!tagName) continue;
    const element = document.createElement(tagName);
    for (const attribute of token.matchAll(/\s([\w-]+)(?:="([^"]*)")?/g)) {
      element.setAttribute(attribute[1], attribute[2] ?? '');
    }
    stack.at(-1).append(element);
    if (!['input', 'meta', 'link', 'br', 'img'].includes(tagName)) stack.push(element);
  }
  return document;
}

const emptyState = () => ({ savedGroups: [], collections: [] });
const group = (id = 'one', title = 'Research') => ({ id, title, color: 'blue', tabs: [{ title: 'Example', url: 'https://example.com' }] });
const choices = () => ({ collectionGroups: [], openGroups: [{ ...group(), key: 'open-10' }], savedGroups: [] });
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};

function createSidebar({ sendMessage, windowId = 1, runtimeId = 'extension-test', chromeMissing = false } = {}) {
  const document = documentFixture();
  const commands = [];
  const storageListeners = [];
  const timers = new Map();
  let now = 0;
  let timerId = 0;
  let respond = sendMessage ?? ((message) => ({ ok: true, result: message.action === 'getChoices' ? choices() : emptyState() }));
  const chrome = {
    runtime: {
      id: runtimeId,
      sendMessage: async (message) => {
        commands.push(structuredClone(message));
        return respond(message);
      }
    },
    windows: { getCurrent: async () => ({ id: windowId }) },
    storage: { onChanged: { addListener: (listener) => storageListeners.push(listener) } }
  };
  const context = vm.createContext({
    document,
    chrome: chromeMissing ? undefined : chrome,
    setTimeout: (callback, delay) => { const id = ++timerId; timers.set(id, { callback, at: now + delay }); return id; },
    clearTimeout: (id) => timers.delete(id)
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'sidebar.js'), 'utf8'), context, { filename: 'sidebar.js' });
  const flush = async () => { for (let count = 0; count < 30; count++) await Promise.resolve(); };
  return {
    document, commands, chrome, timers, flush,
    get: (id) => document.querySelector('#' + id),
    respond: (handler) => { respond = handler; },
    changed: (changes = { savedTabGroups: {} }, area = 'local') => storageListeners.forEach((listener) => listener(changes, area)),
    async fire(element, eventName = 'click') {
      const result = (typeof element === 'string' ? document.querySelector('#' + element) : element).dispatch(eventName);
      await flush();
      return result;
    },
    async advance(milliseconds) {
      now += milliseconds;
      for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.callback(); }
      await flush();
    }
  };
}

function actionButton(harness, label) {
  const button = harness.document.querySelectorAll('button').find((item) => item.textContent === label);
  assert.ok(button, 'Missing ' + label + ' button');
  return button;
}
async function ready(harness) { await harness.flush(); return harness; }

test('sidebar renders empty archives and clears loading indicators', async () => {
  const harness = await ready(createSidebar());
  assert.match(harness.get('saved-groups').textContent, /No saved groups yet/);
  assert.match(harness.get('saved-collections').textContent, /No collections yet/);
  assert.equal(harness.get('saved-groups').getAttribute('aria-busy'), 'false');
  assert.equal(harness.get('refresh').disabled, false);
  assert.equal(harness.get('archive-status').hidden, true);
  assert.equal(harness.timers.size, 0);
});

test('temporarily missing worker retries read commands and recovers automatically', async () => {
  let attempts = 0;
  const harness = createSidebar({ sendMessage: () => {
    if (++attempts < 3) throw new Error('Could not establish connection. Receiving end does not exist.');
    return { ok: true, result: emptyState() };
  } });
  await harness.flush();
  await harness.advance(150);
  await harness.advance(300);
  assert.equal(attempts, 3);
  assert.match(harness.get('saved-groups').textContent, /No saved groups yet/);
  assert.equal(harness.get('archive-status').hidden, true);
});

test('persistent worker failure replaces loading with recovery guidance and refresh clears the error', async () => {
  const harness = createSidebar({ sendMessage: () => { throw new Error('Could not establish connection. Receiving end does not exist.'); } });
  await harness.flush();
  await harness.advance(150);
  await harness.advance(300);
  assert.equal(harness.commands.length, 3);
  assert.doesNotMatch(harness.get('saved-groups').textContent, /Loading/);
  assert.match(harness.get('saved-groups').textContent, /Use Refresh/);
  assert.match(harness.get('saved-collections').textContent, /could not be loaded/);
  assert.match(harness.get('archive-status').textContent, /reload the extension/);
  harness.respond(() => ({ ok: true, result: emptyState() }));
  await harness.fire('refresh');
  assert.equal(harness.get('archive-status').hidden, true);
});

for (const chromeMissing of [false, true]) {
  test('invalidated or absent extension context gives reopen guidance without retry (' + chromeMissing + ')', async () => {
    const harness = await ready(createSidebar({ runtimeId: null, chromeMissing }));
    assert.match(harness.get('archive-status').textContent, /Close this sidebar and reopen/);
    assert.equal(harness.commands.length, 0);
    assert.equal(harness.timers.size, 0);
  });
}

test('a stalled read times out, restores controls, and ignores its eventual reply', async () => {
  const pending = deferred();
  const harness = await ready(createSidebar({ sendMessage: () => pending.promise }));
  assert.equal(harness.get('refresh').disabled, true);
  await harness.advance(15000);
  assert.match(harness.get('archive-status').textContent, /taking too long/);
  assert.equal(harness.get('refresh').disabled, false);
  pending.resolve({ ok: true, result: emptyState() });
  await harness.flush();
  assert.match(harness.get('saved-groups').textContent, /could not be loaded/);
});

test('failed or malformed refresh preserves an existing archive until a valid read succeeds', async () => {
  const harness = await ready(createSidebar({ sendMessage: () => ({ ok: true, result: { savedGroups: [group()], collections: [] } }) }));
  harness.respond(() => ({ ok: true, result: { savedGroups: [null], collections: [] } }));
  await harness.fire('refresh');
  assert.match(harness.get('archive-status').textContent, /invalid saved data/);
  assert.match(harness.get('saved-groups').textContent, /Research/);
  assert.doesNotMatch(harness.get('saved-groups').textContent, /Loading/);
});

test('newer reads win over late results and late failures', async () => {
  for (const rejectOld of [false, true]) {
    const pending = deferred();
    const harness = await ready(createSidebar({ sendMessage: () => pending.promise }));
    harness.respond(() => ({ ok: true, result: { savedGroups: [group('new', 'Latest')], collections: [] } }));
    harness.changed();
    await harness.flush();
    if (rejectOld) pending.reject(new Error('An old failure'));
    else pending.resolve({ ok: true, result: emptyState() });
    await harness.flush();
    assert.match(harness.get('saved-groups').textContent, /Latest/);
    assert.equal(harness.get('archive-status').hidden, true);
  }
});

test('mutation clicks are deduplicated, never retried, and an uncertain result remains visible', async () => {
  const pending = deferred();
  const harness = await ready(createSidebar({ sendMessage: (message) => message.action === 'getState'
    ? { ok: true, result: { savedGroups: [group()], collections: [] } } : pending.promise }));
  const restore = actionButton(harness, 'Restore');
  await harness.fire(restore);
  await harness.fire(restore);
  assert.equal(harness.commands.filter((message) => message.action === 'restoreGroup').length, 1);
  assert.ok(harness.document.querySelectorAll('button').every((button) => button.disabled));
  pending.reject(new Error('The message port closed before a response was received.'));
  await harness.flush();
  assert.match(harness.get('archive-status').textContent, /may have completed/);
  assert.equal(harness.commands.filter((message) => message.action === 'restoreGroup').length, 1);
  assert.equal(harness.get('refresh').disabled, false);
});

test('action failure is retained when its follow-up read also fails', async () => {
  const harness = await ready(createSidebar({ sendMessage: () => ({ ok: true, result: { savedGroups: [group()], collections: [] } }) }));
  harness.respond((message) => ({ ok: false, error: message.action === 'deleteSavedGroup' ? 'Storage is full.' : 'Read failed.' }));
  await harness.fire(actionButton(harness, 'Delete'));
  assert.match(harness.get('archive-status').textContent, /Storage is full/);
  assert.match(harness.get('archive-status').textContent, /Read failed/);
  assert.equal(harness.get('refresh').disabled, false);
});

test('storage updates ignore unrelated areas and keys', async () => {
  const harness = await ready(createSidebar());
  harness.changed({ irrelevant: {} });
  harness.changed({ savedTabGroups: {} }, 'sync');
  await harness.flush();
  assert.equal(harness.commands.length, 1);
  harness.changed({ savedTabCollections: {} });
  await harness.flush();
  assert.equal(harness.commands.length, 2);
});

test('dialog failure can be retried in place without discarding the collection name', async () => {
  let failed = true;
  const harness = await ready(createSidebar({ sendMessage: (message) => message.action === 'getState'
    ? { ok: true, result: emptyState() }
    : failed ? { ok: false, error: 'Groups unavailable.' } : { ok: true, result: choices() } }));
  await harness.fire('save-window');
  harness.get('collection-name').value = 'My collection';
  assert.match(harness.get('collection-error').textContent, /Groups unavailable/);
  assert.equal(harness.get('collection-form').querySelector('[type="submit"]').disabled, true);
  failed = false;
  await harness.fire('reload-collection');
  assert.equal(harness.get('collection-name').value, 'My collection');
  assert.equal(harness.get('collection-form').querySelector('[type="submit"]').disabled, false);
  assert.match(harness.get('collection-options').textContent, /Research/);
});

test('closing and reopening a loading dialog ignores the previous choices response', async () => {
  const old = deferred();
  let reads = 0;
  const harness = await ready(createSidebar({ sendMessage: (message) => message.action === 'getState'
    ? { ok: true, result: emptyState() }
    : ++reads === 1 ? old.promise : { ok: true, result: { ...choices(), openGroups: [{ ...group('new', 'Latest choice'), key: 'open-20' }] } } }));
  await harness.fire('save-window');
  await harness.fire('cancel-collection');
  await harness.fire('save-window');
  old.resolve({ ok: true, result: choices() });
  await harness.flush();
  assert.match(harness.get('collection-options').textContent, /Latest choice/);
  assert.doesNotMatch(harness.get('collection-options').textContent, /Research/);
  assert.equal(harness.get('collection-form').querySelector('[type="submit"]').disabled, false);
});

test('dialog validates names and selection, deduplicates submit, and blocks dismissal while saving', async () => {
  const saving = deferred();
  const harness = await ready(createSidebar({ sendMessage: (message) => message.action === 'saveCollection' ? saving.promise
    : { ok: true, result: message.action === 'getChoices' ? choices() : emptyState() } }));
  await harness.fire('save-window');
  const name = harness.get('collection-name');
  for (const value of ['   ', 'x'.repeat(81)]) {
    name.value = value;
    await harness.fire('collection-form', 'submit');
    assert.match(harness.get('collection-error').textContent, /collection name/);
  }
  name.value = '  Work  ';
  await harness.fire('collection-form', 'submit');
  assert.match(harness.get('collection-error').textContent, /Select at least one group/);
  harness.get('collection-form').querySelector('[name="collection-group"]').checked = true;
  await harness.fire('collection-form', 'submit');
  await harness.fire('collection-form', 'submit');
  await harness.fire('cancel-collection');
  const cancel = await harness.fire('collection-dialog', 'cancel');
  assert.equal(cancel.event.defaultPrevented, true);
  assert.equal(harness.get('collection-dialog').open, true);
  const commands = harness.commands.filter((message) => message.action === 'saveCollection');
  assert.equal(commands.length, 1);
  assert.equal(commands[0].name, 'Work');
  assert.deepEqual(commands[0].selectedKeys, ['open-10']);
  saving.resolve({ ok: true, result: { warning: 'Saved, but tabs could not close.' } });
  await harness.flush();
  assert.equal(harness.get('collection-dialog').open, false);
  assert.match(harness.get('archive-status').textContent, /tabs could not close/);
  assert.equal(harness.get('refresh').disabled, false);
});

test('failed dialog save keeps the draft and choices available for correction', async () => {
  const harness = await ready(createSidebar({ sendMessage: (message) => message.action === 'saveCollection'
    ? { ok: false, error: 'A selected group is no longer available.' }
    : { ok: true, result: message.action === 'getChoices' ? choices() : emptyState() } }));
  await harness.fire('save-window');
  harness.get('collection-name').value = 'Draft';
  harness.get('collection-form').querySelector('[name="collection-group"]').checked = true;
  await harness.fire('collection-form', 'submit');
  assert.equal(harness.get('collection-dialog').open, true);
  assert.equal(harness.get('collection-name').value, 'Draft');
  assert.match(harness.get('collection-error').textContent, /no longer available/);
  await harness.fire('reload-collection');
  assert.equal(harness.get('collection-form').querySelector('[name="collection-group"]').checked, true);
  assert.equal(harness.get('collection-error').textContent, '');
});

test('invalid window IDs and malformed choices never enable dialog submission', async () => {
  const invalidWindow = await ready(createSidebar({ windowId: -1 }));
  await invalidWindow.fire('save-window');
  assert.match(invalidWindow.get('collection-error').textContent, /window is no longer available/);
  assert.equal(invalidWindow.commands.some((message) => message.action === 'getChoices'), false);
  const malformed = await ready(createSidebar({ sendMessage: (message) => ({ ok: true, result: message.action === 'getChoices'
    ? { collectionGroups: [], openGroups: [null], savedGroups: [] } : emptyState() }) }));
  await malformed.fire('save-window');
  assert.match(malformed.get('collection-error').textContent, /invalid group choices/);
  assert.equal(malformed.get('collection-form').querySelector('[type="submit"]').disabled, true);
});

test('archive titles and URLs remain text, including markup-like user content', async () => {
  const title = '<img src=x onerror=alert(1)>';
  const harness = await ready(createSidebar({ sendMessage: () => ({ ok: true, result: {
    savedGroups: [{ ...group('one', title), tabs: [{ title: '', url: '<script>bad()</script>' }] }], collections: []
  } }) }));
  assert.match(harness.get('saved-groups').textContent, /<img src=x/);
  assert.match(harness.get('saved-groups').textContent, /<script>/);
  assert.equal(harness.get('saved-groups').querySelectorAll('img').length, 0);
  assert.equal(harness.get('saved-groups').querySelectorAll('script').length, 0);
});

test('service warning is visible with readable archives and clears when service recovers', async () => {
  const harness = await ready(createSidebar({ sendMessage: () => ({ ok: true, result: {
    ...emptyState(), warning: 'Automatic archiving is paused: storage is full. Saved entries are still available.'
  } }) }));
  assert.match(harness.get('archive-status').textContent, /Automatic archiving is paused/);
  assert.match(harness.get('saved-groups').textContent, /No saved groups yet/);
  harness.respond(() => ({ ok: true, result: emptyState() }));
  harness.changed();
  await harness.flush();
  assert.equal(harness.get('archive-status').hidden, true);
});
