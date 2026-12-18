const test = require('node:test');
const assert = require('node:assert/strict');
const { createSidebar, actionButton, ready, deferred, group, choices, emptyState } = require('./sidebar-harness');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');

test('a new sidebar reloads an old worker before offering window-scoped controls', async () => {
  const h = await ready(createSidebar());
  h.document.getElementById = h.get;
  let reloads = 0;
  h.chrome.runtime.reload = () => { reloads++; };
  const oldStatus = {mode:'on-demand', running:false, assignments:[], summary:''};
  h.respond(() => ({ok: true, result: oldStatus}));
  runInNewContext(readFileSync(require.resolve('../project-panel.js'), 'utf8'), {chrome: h.chrome, document: h.document});
  await h.flush();
  assert.equal(reloads, 1);
  assert.equal(h.get('sort-now').disabled, true);
  assert.equal(h.get('sort-enabled'), null);
  assert.match(h.get('sort-feedback').textContent, /Updating/);
  h.changed({projectSortBusy: {}}, 'session');
  await h.flush();
  assert.equal(reloads, 1);
  assert.equal(h.commands.some(({action}) => action === 'sortNow'), false);
});

test('sort is always visible and a button click requests grouping in the current window', async () => {
  const h = await ready(createSidebar({windowId:42}));
  h.document.getElementById = h.get;
  const pending = deferred();
  h.respond((message) => message.type === 'tab-archive' ? {ok: true, result: emptyState()} :
    message.action === 'sortNow' ? pending.promise : {ok: true, result: {mode: 'on-demand', scope:'window', running: false, assignments: [], summary: ''}});
  runInNewContext(readFileSync(require.resolve('../project-panel.js'), 'utf8'), {chrome: h.chrome, document: h.document});
  await h.flush();
  assert.equal(h.get('sort-enabled'), null);
  const button = h.get('sort-now');
  assert.equal(button.hidden, false);
  assert.equal(button.disabled, false);
  assert.equal(h.commands.filter((m) => m.action === 'sortNow').length, 0);
  await h.fire(button);
  assert.equal(button.disabled, true);
  assert.equal(h.commands.find(m => m.action === 'sortNow').windowId, 42);
  const update = {windowId:42, label:'Step 2 of 8 · Read pages', message:'Reading page content, tabs 5–8 of 9…', percent:18};
  h.changed({projectSortProgress:{newValue:update}},'session');
  h.changed({projectSortProgress:{newValue:{...update, windowId:3, message:'Wrong window'}}},'session');
  assert.equal(h.get('sort-feedback').textContent, update.message);
  assert.equal(h.get('sort-step').textContent, update.label);
  assert.equal(h.get('sort-progress').value, update.percent);
  await h.fire('refresh');
  assert.equal(button.disabled, true, 'an archive refresh cannot re-enable a busy sort');
  assert.equal(h.commands.filter((m) => m.action === 'sortNow').length, 1);
  pending.resolve({ok: true, result: {running: false, assignments: [], summary: 'Sorted two tabs.'}});
  await h.flush();
  assert.equal(button.disabled, false);
  assert.match(h.get('sort-feedback').textContent, /Sorted two tabs/);
});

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
  const archiveButtons = harness.document.querySelectorAll('button').filter((button) => button.id !== 'sort-now');
  assert.ok(archiveButtons.every((button) => button.disabled));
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

test('a stalled mutation reports an uncertain outcome and releases the controls without retrying', async () => {
  const pending = deferred();
  const harness = await ready(createSidebar({ sendMessage: (message) => message.action === 'getState'
    ? { ok: true, result: { savedGroups: [group()], collections: [] } } : pending.promise }));
  await harness.fire(actionButton(harness, 'Restore'));
  assert.equal(harness.get('refresh').disabled, true);
  await harness.advance(30000);
  assert.match(harness.get('archive-status').textContent, /may have completed.*refresh/i);
  assert.equal(harness.get('refresh').disabled, false);
  assert.equal(harness.commands.filter((message) => message.action === 'restoreGroup').length, 1);
  pending.resolve({ ok: true, result: {} });
  await harness.flush();
  assert.match(harness.get('archive-status').textContent, /may have completed/);
});

test('autosave warnings remain visible after actions and clear independently when tracking recovers', async () => {
  let warning = 'Automatic archiving is paused: storage is full.';
  const harness = await ready(createSidebar({ sendMessage: (message) => ({ ok: true, result: message.action === 'getState'
    ? { savedGroups: [group()], collections: [], warning } : {} }) }));
  await harness.fire(actionButton(harness, 'Delete'));
  assert.match(harness.get('archive-status').textContent, /Saved group deleted/);
  assert.match(harness.get('archive-status').textContent, /Automatic archiving is paused/);
  assert.equal(harness.get('archive-status').classList.contains('error'), true);
  warning = '';
  harness.changed();
  await harness.flush();
  assert.equal(harness.get('archive-status').textContent, 'Saved group deleted.');
  assert.equal(harness.get('archive-status').classList.contains('error'), false);
});

test('action errors stay marked as errors when a separate autosave warning clears', async () => {
  let warning = 'Automatic archiving is paused: storage is full.';
  const harness = await ready(createSidebar({ sendMessage: (message) => message.action === 'getState'
    ? { ok: true, result: { savedGroups: [group()], collections: [], warning } }
    : { ok: false, error: 'Could not delete the saved group.' } }));
  await harness.fire(actionButton(harness, 'Delete'));
  warning = '';
  harness.changed();
  await harness.flush();
  assert.match(harness.get('archive-status').textContent, /Could not delete/);
  assert.doesNotMatch(harness.get('archive-status').textContent, /archiving is paused/);
  assert.equal(harness.get('archive-status').classList.contains('error'), true);
});

test('autosave reads keep unchanged cards, expanded groups and keyboard focus in place', async () => {
  const state = {
    savedGroups: [group('saved')],
    collections: [{ id: 'project', title: 'Project', groups: [group('nested')] }]
  };
  const harness = await ready(createSidebar({ sendMessage: () => ({ ok: true, result: structuredClone(state) }) }));
  const savedCard = harness.get('saved-groups').children[0];
  const collectionCard = harness.get('saved-collections').children[0];
  const expanded = collectionCard.querySelector('details');
  expanded.open = true;
  const open = expanded.querySelector('button');
  open.focus();

  // A fresh message object with an unrelated autosave timestamp should not
  // recreate anything the user is currently reading or navigating.
  state.savedGroups[0].updatedAt = 1234;
  harness.changed();
  await harness.flush();
  assert.equal(harness.get('saved-groups').children[0], savedCard);
  assert.equal(harness.get('saved-collections').children[0], collectionCard);
  assert.equal(expanded.open, true);
  assert.equal(harness.document.activeElement, open);
});

test('changed and reordered collections retain expanded groups and the corresponding focused control', async () => {
  let state = {
    savedGroups: [group('saved')],
    collections: [{ id: 'project', title: 'Project', groups: [group('first'), group('second')] }]
  };
  const harness = await ready(createSidebar({ sendMessage: () => ({ ok: true, result: structuredClone(state) }) }));
  const savedCard = harness.get('saved-groups').children[0];
  const oldCollection = harness.get('saved-collections').children[0];
  const expanded = oldCollection.querySelectorAll('details')[1];
  expanded.open = true;
  expanded.querySelector('button').focus();

  state = { savedGroups: state.savedGroups, collections: [
    { id: 'new', title: 'New collection', groups: [] },
    { id: 'project', title: 'Renamed project', groups: [group('second', 'Updated research'), group('first')] }
  ] };
  harness.changed({ savedTabCollections: {} });
  await harness.flush();
  const updatedCollection = harness.get('saved-collections').children[1];
  const updatedGroup = updatedCollection.querySelectorAll('details')[0];
  assert.notEqual(updatedCollection, oldCollection);
  assert.equal(updatedGroup.open, true);
  assert.equal(updatedCollection.querySelectorAll('details')[1].open, false);
  assert.equal(harness.document.activeElement, updatedGroup.querySelector('button'));
  assert.equal(harness.get('saved-groups').children[0], savedCard);
  assert.match(updatedCollection.textContent, /Renamed project/);
  assert.match(updatedGroup.textContent, /Updated research/);
});

test('saved-card reordering keeps identity and focus and deleted cards do not linger', async () => {
  let state = { savedGroups: [group('first'), group('second')], collections: [] };
  const harness = await ready(createSidebar({ sendMessage: () => ({ ok: true, result: structuredClone(state) }) }));
  const [first, second] = harness.get('saved-groups').children;
  second.querySelector('button').focus();
  state = { ...state, savedGroups: [group('second'), group('first')] };
  harness.changed();
  await harness.flush();
  assert.equal(harness.get('saved-groups').children[0], second);
  assert.equal(harness.get('saved-groups').children[1], first);
  assert.equal(harness.document.activeElement, second.querySelector('button'));

  state = { ...state, savedGroups: [group('second')] };
  harness.changed();
  await harness.flush();
  assert.equal(harness.get('saved-groups').children.length, 1);
  assert.equal(harness.get('saved-groups').children[0], second);
});

test('refresh finishes a full icon turn even when a local read completes immediately', async () => {
  const h = await ready(createSidebar());
  const button = h.get('refresh');
  const icon = button.querySelector('svg');
  let turns;
  let initial;
  icon.animate = (frames, options) => {
    initial = options.iterations;
    return {currentTime: 0, effect: {updateTiming(options) { turns = options.iterations; }}};
  };
  await h.fire(button);
  assert.equal(initial, Infinity);
  assert.equal(turns, 1);
  assert.equal(button.getAttribute('aria-busy'), 'false');
  const waiting = deferred();
  h.respond(() => waiting.promise);
  turns = null;
  await h.fire(button);
  assert.equal(button.getAttribute('aria-busy'), 'true');
  assert.equal(turns, null);
  waiting.resolve({ok:true, result:emptyState()});
  await h.flush();
  assert.equal(turns, 1);
  assert.equal(button.disabled, false);
  const footer = h.document.querySelector('footer');
  assert.match(footer.textContent, /Made by Rishab Manas/);
  assert.equal(footer.querySelector('a').getAttribute('href'), 'https://github.com/Person1782');
});
