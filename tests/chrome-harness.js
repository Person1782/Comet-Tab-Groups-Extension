const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const clone = (value) => structuredClone(value);

function event() {
  const listeners = new Set();
  return {
    addListener: (listener) => listeners.add(listener),
    removeListener: (listener) => listeners.delete(listener),
    hasListener: (listener) => listeners.has(listener),
    emit: (...args) => [...listeners].map((listener) => listener(...args)),
    listeners
  };
}

function createHarness({ tabs = [], groups = [], storage = {}, session = { archiveSessionId: 'test-session' }, configureChrome } = {}) {
  const local = clone(storage);
  const sessionData = clone(session);
  const liveTabs = new Map(tabs.map((tab, index) => [tab.id, {
    windowId: 1, groupId: -1, index, active: false, pinned: false, ...clone(tab)
  }]));
  const liveGroups = new Map(groups.map((group) => [group.id, {
    windowId: 1, title: 'Group', color: 'blue', collapsed: false, ...clone(group)
  }]));
  const windowIds = new Set([1, 2, ...tabs.map((tab) => tab.windowId ?? 1)]);
  const calls = [];
  const errors = [];
  const failures = [];
  const timers = new Map();
  const alarms = new Map();
  let nextTimer = 1;
  let nextTabId = Math.max(100, ...liveTabs.keys()) + 1;
  let nextGroupId = Math.max(100, ...liveGroups.keys()) + 1;

  function api(name, operation) {
    return async (...args) => {
      calls.push({ name, args: clone(args) });
      const index = failures.findIndex((failure) => failure.name === name && failure.when(...args));
      if (index !== -1) {
        const [failure] = failures.splice(index, 1);
        throw new Error(failure.message);
      }
      return clone(await operation(...args));
    };
  }

  const chrome = {
    runtime: {
      onInstalled: event(), onStartup: event(), onMessage: event(),
      id: 'test-extension', getURL: (resource) => `chrome-extension://test-extension/${resource}`
    },
    storage: { onChanged: event() },
    alarms: {
      onAlarm: event(),
      get: api('alarms.get', (name) => alarms.get(name)),
      create: api('alarms.create', (name, options) => { alarms.set(name, { name, ...options }); })
    },
    sidePanel: { setPanelBehavior: api('sidePanel.setPanelBehavior', () => undefined) },
    tabs: {
      TAB_ID_NONE: -1,
      onCreated: event(), onUpdated: event(), onRemoved: event(), onMoved: event(),
      onAttached: event(), onDetached: event(), onReplaced: event(), onActivated: event()
    },
    tabGroups: {
      TAB_GROUP_ID_NONE: -1,
      onCreated: event(), onUpdated: event(), onRemoved: event(), onMoved: event()
    },
    windows: {
      WINDOW_ID_CURRENT: -2, WINDOW_ID_NONE: -1, onRemoved: event()
    }
  };

  for (const [areaName, data] of [['local', local], ['session', sessionData]]) {
    chrome.storage[areaName] = {
      get: api(`storage.${areaName}.get`, (keys) => {
        if (keys == null) return data;
        if (typeof keys === 'string') return keys in data ? { [keys]: data[keys] } : {};
        if (Array.isArray(keys)) return Object.fromEntries(keys.filter((key) => key in data).map((key) => [key, data[key]]));
        return { ...keys, ...Object.fromEntries(Object.keys(keys).filter((key) => key in data).map((key) => [key, data[key]])) };
      }),
      set: api(`storage.${areaName}.set`, (values) => {
        const changes = {};
        for (const [key, value] of Object.entries(values)) {
          changes[key] = { oldValue: clone(data[key]), newValue: clone(value) };
          data[key] = clone(value);
        }
        chrome.storage.onChanged.emit(changes, areaName);
      }),
      remove: api(`storage.${areaName}.remove`, (keys) => {
        for (const key of typeof keys === 'string' ? [keys] : keys) delete data[key];
      }),
      clear: api(`storage.${areaName}.clear`, () => {
        for (const key of Object.keys(data)) delete data[key];
      })
    };
  }

  function findTab(id) {
    const tab = liveTabs.get(id);
    if (!tab) throw new Error(`No tab with id: ${id}.`);
    return tab;
  }

  function findGroup(id) {
    const group = liveGroups.get(id);
    if (!group) throw new Error(`No group with id: ${id}.`);
    return group;
  }

  function removeEmptyGroup(id) {
    if (id === -1 || !liveGroups.has(id) || [...liveTabs.values()].some((tab) => tab.groupId === id)) return;
    const group = liveGroups.get(id);
    liveGroups.delete(id);
    chrome.tabGroups.onRemoved.emit(clone(group));
  }

  chrome.tabs.query = api('tabs.query', (query = {}) => [...liveTabs.values()].filter((tab) =>
    Object.entries(query).every(([key, value]) => {
      if (key === 'currentWindow' || key === 'lastFocusedWindow') return !value || tab.windowId === 1;
      if (key === 'windowId' && value === -2) return tab.windowId === 1;
      if (key === 'url') return Array.isArray(value) ? value.includes(tab.url) : tab.url === value;
      return tab[key] === value;
    })
  ).sort((a, b) => a.windowId - b.windowId || a.index - b.index));
  chrome.tabs.get = api('tabs.get', findTab);
  chrome.tabs.create = api('tabs.create', (options) => {
    const windowId = options.windowId ?? 1;
    if (!windowIds.has(windowId)) throw new Error(`No window with id: ${windowId}.`);
    const tab = {
      id: nextTabId++, groupId: -1, index: [...liveTabs.values()].filter((item) => item.windowId === windowId).length,
      windowId, active: false, pinned: false, title: options.url, ...options
    };
    liveTabs.set(tab.id, tab);
    chrome.tabs.onCreated.emit(clone(tab));
    return tab;
  });
  chrome.tabs.remove = api('tabs.remove', (ids) => {
    for (const id of Array.isArray(ids) ? ids : [ids]) {
      const tab = findTab(id);
      liveTabs.delete(id);
      chrome.tabs.onRemoved.emit(id, { windowId: tab.windowId, isWindowClosing: false });
      removeEmptyGroup(tab.groupId);
    }
  });
  chrome.tabs.group = api('tabs.group', (options) => {
    const ids = Array.isArray(options.tabIds) ? options.tabIds : [options.tabIds];
    if (!ids.length) throw new Error('No tabs given.');
    const items = ids.map(findTab);
    const windowId = options.createProperties?.windowId ?? items[0].windowId;
    if (items.some((tab) => tab.windowId !== windowId)) throw new Error('Tabs must be in the same window.');
    const id = options.groupId ?? nextGroupId++;
    if (options.groupId !== undefined) findGroup(id);
    else {
      const group = { id, windowId, title: '', color: 'grey', collapsed: false };
      liveGroups.set(id, group);
      chrome.tabGroups.onCreated.emit(clone(group));
    }
    for (const tab of items) {
      const oldGroupId = tab.groupId;
      tab.groupId = id;
      chrome.tabs.onUpdated.emit(tab.id, { groupId: id }, clone(tab));
      if (oldGroupId !== id) removeEmptyGroup(oldGroupId);
    }
    return id;
  });
  chrome.tabs.update = api('tabs.update', (id, changes) => {
    const tab = findTab(id);
    Object.assign(tab, changes);
    chrome.tabs.onUpdated.emit(id, clone(changes), clone(tab));
    return tab;
  });
  chrome.tabs.ungroup = api('tabs.ungroup', (ids) => {
    for (const id of Array.isArray(ids) ? ids : [ids]) {
      const tab = findTab(id);
      const oldGroupId = tab.groupId;
      tab.groupId = -1;
      chrome.tabs.onUpdated.emit(id, { groupId: -1 }, clone(tab));
      removeEmptyGroup(oldGroupId);
    }
  });
  chrome.tabs.move = api('tabs.move', (ids, options) => {
    const result = [];
    for (const id of Array.isArray(ids) ? ids : [ids]) {
      const tab = findTab(id);
      const oldWindowId = tab.windowId;
      const oldIndex = tab.index;
      const oldGroupId = tab.groupId;
      if (options.windowId !== undefined && options.windowId !== oldWindowId) {
        chrome.tabs.onDetached.emit(id, { oldWindowId, oldPosition: oldIndex });
        tab.windowId = options.windowId;
        tab.groupId = -1;
        tab.index = options.index;
        chrome.tabs.onAttached.emit(id, { newWindowId: tab.windowId, newPosition: tab.index });
        removeEmptyGroup(oldGroupId);
      } else {
        tab.index = options.index;
        chrome.tabs.onMoved.emit(id, { windowId: tab.windowId, fromIndex: oldIndex, toIndex: tab.index });
      }
      result.push(tab);
    }
    return Array.isArray(ids) ? result : result[0];
  });
  chrome.tabGroups.query = api('tabGroups.query', (query = {}) => [...liveGroups.values()].filter((group) =>
    Object.entries(query).every(([key, value]) => group[key] === (key === 'windowId' && value === -2 ? 1 : value))
  ));
  chrome.tabGroups.get = api('tabGroups.get', findGroup);
  chrome.tabGroups.update = api('tabGroups.update', (id, changes) => {
    const group = findGroup(id);
    Object.assign(group, changes);
    chrome.tabGroups.onUpdated.emit(clone(group));
    return group;
  });
  chrome.tabGroups.move = api('tabGroups.move', (id, changes) => {
    const group = findGroup(id);
    Object.assign(group, changes);
    chrome.tabGroups.onMoved.emit(clone(group));
    return group;
  });
  chrome.windows.get = api('windows.get', (id) => {
    if (!windowIds.has(id)) throw new Error(`No window with id: ${id}.`);
    return { id, type: 'normal' };
  });
  chrome.windows.getCurrent = api('windows.getCurrent', () => ({ id: 1, type: 'normal' }));
  chrome.windows.getLastFocused = api('windows.getLastFocused', () => ({ id: 1, type: 'normal' }));
  chrome.windows.getAll = api('windows.getAll', () => [...windowIds].map((id) => ({ id, type: 'normal' })));
  chrome.windows.update = api('windows.update', (id, changes) => ({ id, ...changes }));

  if (configureChrome) configureChrome(chrome);
  const context = vm.createContext({
    chrome, crypto: webcrypto, URL, structuredClone,
    importScripts: (...files) => files.forEach((file) => vm.runInContext(
      fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), context, { filename: file }
    )),
    console: { error: (...args) => errors.push(args), warn: (...args) => errors.push(args), log() {} },
    setTimeout: (callback, delay) => {
      const id = nextTimer++;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimeout: (id) => timers.delete(id)
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'background.js'), 'utf8'), context, { filename: 'background.js' });

  async function flush({ runTimers = true } = {}) {
    for (let round = 0; round < 30; round += 1) {
      await new Promise(setImmediate);
      if (runTimers) {
        const pending = [...timers.values()];
        timers.clear();
        for (const timer of pending) timer.callback();
      }
    }
  }

  async function command(action, args = {}) {
    const listeners = [...chrome.runtime.onMessage.listeners];
    if (!listeners.length) throw new Error('background.js has no runtime command listener');
    const response = await new Promise((resolve, reject) => {
      let settled = false;
      const timeout = setTimeout(() => reject(new Error(`Command ${action} did not respond`)), 2000);
      const respond = (value) => {
        settled = true;
        clearTimeout(timeout);
        resolve(clone(value));
      };
      try {
        for (const listener of listeners) {
          const result = listener({ type: 'tab-archive', action, ...args }, {
            id: chrome.runtime.id, url: chrome.runtime.getURL('sidebar.html')
          }, respond);
          if (result && typeof result.then === 'function') result.then((value) => {
            if (!settled && value !== undefined) respond(value);
          }, reject);
        }
      } catch (error) {
        clearTimeout(timeout);
        reject(error);
      }
    });
    await flush();
    return response;
  }

  return {
    chrome, local, session: sessionData, liveTabs, liveGroups, calls, errors, flush, command,
    failNext(name, when = () => true, message = `${name} failed`) { failures.push({ name, when, message }); },
    async start() { await flush(); return this; }
  };
}

module.exports = { createHarness };
