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
    this.parentNode = null;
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
  set textContent(value) {
    for (const child of [...this.children]) child.remove();
    this.content = String(value);
  }
  get textContent() { return this.content + this.children.map((child) => child.textContent).join(''); }
  contains(element) { return element === this || this.children.some((child) => child.contains(element)); }
  append(...children) { for (const child of children) this.insertBefore(child, null); }
  insertBefore(child, reference) {
    if (child === reference) return child;
    child.remove();
    const index = reference === null ? this.children.length : this.children.indexOf(reference);
    if (index < 0) throw new Error('Reference node is not a child');
    this.children.splice(index, 0, child);
    child.parentNode = this;
    return child;
  }
  remove() {
    if (!this.parentNode) return;
    if (this.contains(this.document.activeElement)) this.document.activeElement = null;
    const siblings = this.parentNode.children;
    siblings.splice(siblings.indexOf(this), 1);
    this.parentNode = null;
  }
  replaceChildren(...children) {
    for (const child of [...this.children]) child.remove();
    this.content = '';
    this.append(...children);
  }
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

module.exports = { createSidebar, actionButton, ready, deferred, group, choices, emptyState };
