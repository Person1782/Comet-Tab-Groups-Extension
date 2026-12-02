const test = require('node:test');
const assert = require('node:assert/strict');
const { createSidebar, actionButton, ready, deferred, group, emptyState } = require('./sidebar-harness');

// These schedules exercise the shipped sidebar with independently settled API
// responses and virtual time. No production source is imported into an oracle.
function archive(seed) {
  const make = (id, index) => ({ ...group(id, `Project ${seed}:${index} 研究 <notes>`),
    tabs: Array.from({ length: 1 + (seed + index) % 5 }, (_, tab) => ({
      title: `Page ${index}/${tab}`, url: `https://sidebar.invalid/${seed}/${index}/${tab}?q=a+b#part`
    })) });
  return {
    savedGroups: Array.from({ length: 1 + seed % 4 }, (_, i) => make(`saved-${seed}-${i}`, i)),
    collections: Array.from({ length: 1 + seed % 3 }, (_, i) => ({
      id: `collection-${seed}-${i}`, title: `Collection ${seed}:${i}`,
      groups: Array.from({ length: 1 + (seed + i) % 3 }, (_, j) => make(`entry-${i}-${j}`, j))
    }))
  };
}
function options(seed, offset = 0) {
  return {
    collectionGroups: [], savedGroups: [],
    openGroups: Array.from({ length: 2 + seed % 6 }, (_, i) => ({
      ...group(`open-id-${i}`, `Open ${seed}:${i}`), key: `open-${i + offset}`
    }))
  };
}
function shuffled(length, seed) {
  const values = Array.from({ length }, (_, i) => i);
  let state = seed + 1051;
  for (let i = length - 1; i > 0; i--) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const j = state % (i + 1);
    [values[i], values[j]] = [values[j], values[i]];
  }
  return values;
}
const response = (result) => ({ ok: true, result });
const checkboxes = (h) => h.document.querySelectorAll('input[name="collection-group"]');
const submit = (h) => h.get('collection-form').querySelector('[type="submit"]');

const families = [
  ['malformed nested reads preserve both rendered archive scopes', async (seed) => {
    const initial = archive(seed);
    const h = await ready(createSidebar({ sendMessage: () => response(initial) }));
    const before = [h.get('saved-groups').textContent, h.get('saved-collections').textContent];
    const broken = structuredClone(archive(seed + 100));
    const corrupt = [
      () => { broken.savedGroups = null; },
      () => { broken.collections = {}; },
      () => { broken.savedGroups.push(null); },
      () => { broken.savedGroups[0].tabs = false; },
      () => { broken.savedGroups[0].tabs.push(null); },
      () => { delete broken.savedGroups[0].id; },
      () => { broken.savedGroups.push(structuredClone(broken.savedGroups[0])); },
      () => { delete broken.collections[0].id; },
      () => { broken.collections[0].groups.push([]); },
      () => { broken.collections[0].groups[0].tabs.push([]); }
    ];
    corrupt[seed % corrupt.length]();
    h.respond(() => response(broken));
    await h.fire('refresh');
    assert.match(h.get('archive-status').textContent, /invalid saved data/);
    assert.deepEqual([h.get('saved-groups').textContent, h.get('saved-collections').textContent], before,
      'a malformed response must not partially replace the displayed archive');
    assert.equal(h.get('refresh').disabled, false);
    assert.equal(h.timers.size, 0);
  }],
  ['out-of-order storage read storms settle on the newest request', async (seed) => {
    const h = await ready(createSidebar({ sendMessage: () => response(archive(seed)) }));
    const pending = [];
    h.respond(() => { const request = deferred(); pending.push(request); return request.promise; });
    const count = 2 + seed % 8;
    for (let i = 0; i < count; i++) h.changed({ [i % 2 ? 'savedTabCollections' : 'savedTabGroups']: {} });
    await h.flush();
    assert.equal(pending.length, count);
    const order = shuffled(count, seed);
    for (const index of order) {
      if (index !== count - 1 && (seed + index) % 3 === 0) pending[index].reject(new Error('obsolete read failed'));
      else pending[index].resolve(response(archive(seed + index + 1000)));
      await h.flush();
    }
    assert.match(h.get('saved-groups').textContent, new RegExp(`Project ${seed + count - 1 + 1000}:`));
    assert.equal(h.get('archive-status').hidden, true);
    assert.equal(h.get('refresh').disabled, false);
    assert.equal(h.timers.size, 0);
  }],
  ['a stalled window lookup cannot permanently disable archive actions', async (seed) => {
    const h = await ready(createSidebar({ sendMessage: () => response(archive(seed)) }));
    const lookup = deferred();
    h.chrome.windows.getCurrent = () => lookup.promise;
    const dialog = seed % 2 === 0;
    await h.fire(dialog ? 'save-window' : actionButton(h, seed % 3 ? 'Restore' : 'Open'));
    await h.advance(15000 + seed);
    if (dialog) {
      assert.match(h.get('collection-error').textContent, /too long/);
      assert.equal(h.get('reload-collection').disabled, false);
      assert.equal(submit(h).disabled, true, 'unknown window cannot enable saving');
    } else {
      assert.match(h.get('archive-status').textContent, /too long/);
      assert.equal(h.get('refresh').disabled, false);
    }
    lookup.resolve({ id: 1 + seed % 2 });
    await h.flush();
    assert.equal(h.commands.filter((message) => !['getState', 'getChoices'].includes(message.action)).length, 0,
      'a late window reply cannot resurrect a timed-out mutation');
    assert.equal(h.timers.size, 0);
  }],
  ['reopened dialogs ignore every obsolete choice response schedule', async (seed) => {
    const pending = [];
    const h = await ready(createSidebar({ sendMessage: (message) => {
      if (message.action !== 'getChoices') return response(archive(seed));
      const request = deferred(); pending.push(request); return request.promise;
    } }));
    const count = 2 + seed % 5;
    for (let i = 0; i < count; i++) {
      await h.fire('save-window');
      if (i !== count - 1) await h.fire('cancel-collection');
    }
    h.get('collection-name').value = `Current draft ${seed}`;
    for (const i of shuffled(count, seed * 31)) {
      if (i !== count - 1 && i % 2) pending[i].reject(new Error('old choices failed'));
      else pending[i].resolve(response(options(seed + i, i * 100)));
      await h.flush();
    }
    assert.equal(h.get('collection-dialog').open, true);
    assert.equal(h.get('collection-name').value, `Current draft ${seed}`);
    assert.deepEqual(checkboxes(h).map((input) => input.value), options(seed + count - 1, (count - 1) * 100).openGroups.map((item) => item.key));
    assert.equal(h.get('collection-error').textContent, '');
    assert.equal(h.timers.size, 0);
  }],
  ['uncertain mutations never retry or let late replies replace newer status', async (seed) => {
    const pending = deferred();
    const state = archive(seed);
    const h = await ready(createSidebar({ sendMessage: (message) => message.action === 'getState'
      ? response(state) : pending.promise }));
    const button = actionButton(h, seed % 2 ? 'Restore' : 'Delete');
    for (let i = 0; i < 2 + seed % 9; i++) await h.fire(button);
    assert.equal(h.commands.filter((item) => item.action !== 'getState').length, 1);
    await h.advance(30000);
    assert.match(h.get('archive-status').textContent, /may have completed/);
    h.respond(() => response(state));
    await h.fire('refresh');
    const status = h.get('archive-status').textContent;
    pending.resolve(response({ warning: `Obsolete success ${seed}` }));
    await h.flush();
    assert.equal(h.get('archive-status').textContent, status);
    assert.equal(h.get('refresh').disabled, false);
    assert.equal(h.timers.size, 0);
  }],
  ['choice refresh preserves only surviving selected keys and the draft', async (seed) => {
    let current = options(seed, 0);
    const h = await ready(createSidebar({ sendMessage: (message) => response(message.action === 'getChoices' ? current : archive(seed)) }));
    await h.fire('save-window');
    h.get('collection-name').value = `Keep this ${seed}`;
    const selected = new Set();
    checkboxes(h).forEach((input, index) => { input.checked = (index + seed) % 3 !== 0; if (input.checked) selected.add(input.value); });
    current = options(seed + 7, 1 + seed % 3);
    if (seed % 2) current.openGroups.reverse();
    await h.fire('reload-collection');
    assert.equal(h.get('collection-name').value, `Keep this ${seed}`);
    assert.deepEqual(checkboxes(h).filter((input) => input.checked).map((input) => input.value).sort(),
      current.openGroups.map((item) => item.key).filter((key) => selected.has(key)).sort());
    assert.equal(submit(h).disabled, false);
  }],
  ['bounded read retries recover from connection failures without repeating actions', async (seed) => {
    let attempts = 0;
    const failures = 1 + seed % 2;
    const messages = ['Receiving end does not exist.', 'Could not establish connection.', 'The message port closed.'];
    const h = createSidebar({ sendMessage: () => {
      if (attempts++ < failures) throw new Error(messages[seed % messages.length]);
      return response(archive(seed));
    } });
    await h.flush();
    await h.advance(150);
    if (failures === 2) await h.advance(300);
    assert.equal(attempts, failures + 1);
    assert.match(h.get('saved-groups').textContent, new RegExp(`Project ${seed}:`));
    assert.equal(h.get('archive-status').hidden, true);
    assert.equal(h.timers.size, 0);
  }],
  ['invalid window identities never reach restore or enable collection saving', async (seed) => {
    const invalid = [undefined, null, -1, -2, 0.5, NaN, Infinity, '1', {}, []];
    const h = await ready(createSidebar({ sendMessage: () => response(archive(seed)) }));
    h.chrome.windows.getCurrent = async () => seed % 4 === 0 ? null : { id: invalid[seed % invalid.length] };
    await h.fire(actionButton(h, seed % 2 ? 'Restore' : 'Open'));
    assert.match(h.get('archive-status').textContent, /window/);
    assert.equal(h.commands.some((message) => ['restoreGroup', 'openCollectionGroup'].includes(message.action)), false);
    await h.fire('save-window');
    assert.match(h.get('collection-error').textContent, /window/);
    assert.equal(h.commands.some((message) => message.action === 'getChoices'), false);
    assert.equal(submit(h).disabled, true);
  }],
  ['dialog name boundaries and repeated submissions issue at most one save', async (seed) => {
    const pending = deferred();
    const h = await ready(createSidebar({ sendMessage: (message) => message.action === 'saveCollection'
      ? pending.promise : response(message.action === 'getChoices' ? options(seed) : archive(seed)) }));
    await h.fire('save-window');
    const names = ['', ' ', 'a'.repeat(79), 'b'.repeat(80), 'c'.repeat(81), '研究'.repeat(40), '🙂'.repeat(41), `  Draft ${seed}  `];
    const name = names[seed % names.length];
    h.get('collection-name').value = name;
    const selected = checkboxes(h);
    selected.forEach((input, index) => { input.checked = (index + seed) % 2 === 0; });
    for (let i = 0; i < 2 + seed % 5; i++) await h.fire('collection-form', 'submit');
    const saves = h.commands.filter((message) => message.action === 'saveCollection');
    if (!name.trim() || name.trim().length > 80) {
      assert.equal(saves.length, 0);
      assert.match(h.get('collection-error').textContent, /1–80/);
      assert.equal(h.get('collection-dialog').open, true);
    } else {
      assert.equal(saves.length, 1);
      assert.equal(saves[0].name, name.trim());
      assert.deepEqual(saves[0].selectedKeys, selected.filter((input) => input.checked).map((input) => input.value));
      pending.resolve(response({}));
      await h.flush();
      assert.equal(h.get('collection-dialog').open, false);
    }
  }],
  ['invalid or ambiguous choice keys cannot become actionable checkboxes', async (seed) => {
    const broken = options(seed);
    const corrupt = [
      () => { broken.openGroups[0].key = ''; },
      () => { delete broken.openGroups[0].key; },
      () => { broken.openGroups[0].key = {}; },
      () => { broken.openGroups.push(structuredClone(broken.openGroups[0])); },
      () => { broken.savedGroups.push(structuredClone(broken.openGroups[0])); },
      () => { broken.openGroups[0].tabs.push([]); },
      () => { broken.savedGroups = false; },
      () => { broken.collectionGroups = [null]; },
      () => { broken.openGroups[0].tabs = {}; },
      () => { broken.openGroups[0] = []; }
    ];
    corrupt[seed % corrupt.length]();
    const h = await ready(createSidebar({ sendMessage: (message) => response(message.action === 'getChoices' ? broken : archive(seed)) }));
    await h.fire('save-window');
    assert.match(h.get('collection-error').textContent, /invalid group choices/);
    assert.equal(submit(h).disabled, true);
    assert.equal(checkboxes(h).length, 0);
    assert.equal(h.get('reload-collection').disabled, false);
  }]
];

for (const [family, run] of families) {
  for (let seed = 0; seed < 100; seed++) test(`adversarial sidebar: ${family} [seed ${seed}]`, () => run(seed));
}
