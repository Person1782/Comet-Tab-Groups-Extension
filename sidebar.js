const savedGroupsElement = document.querySelector('#saved-groups');
const savedCollectionsElement = document.querySelector('#saved-collections');
const refreshButton = document.querySelector('#refresh');
const saveWindowButton = document.querySelector('#save-window');
const collectionDialog = document.querySelector('#collection-dialog');
const collectionForm = document.querySelector('#collection-form');
const collectionDialogTitle = document.querySelector('#collection-dialog-title');
const collectionNameInput = document.querySelector('#collection-name');
const collectionOptionsElement = document.querySelector('#collection-options');
const collectionErrorElement = document.querySelector('#collection-error');
const collectionSubmitButton = collectionForm.querySelector('[type="submit"]');
const cancelCollectionButton = document.querySelector('#cancel-collection');
const reloadCollectionButton = document.querySelector('#reload-collection');
const statusElement = document.querySelector('#archive-status');
let editingCollectionId = null;
let dialogWindowId = null;
let mutationPending = false;
let choicesLoading = false;
let loadSequence = 0;
let dialogSequence = 0;
let archiveLoading = false;
let archiveLoaded = false;
let choicesReady = false;
let statusRevision = 0;
let statusKind = '';
let statusMessage = '';
let statusIsError = false;
let serviceWarning = '';

const readCommands = new Set(['getState', 'getChoices']);
const connectionFailure = /receiving end does not exist|could not establish connection|message (?:port|channel) closed|message channel closed|asynchronous response.*channel closed/i;

// Keep cards stable across autosave reads so an update does not interrupt
// keyboard navigation, collapse details, or replay entrance animations.
const savedGroupCards = new Map();
const collectionCards = new Map();

function groupSignature(group) {
  return [String(group.title || ''), group.tabs.map((tab) => [String(tab.title || ''), String(tab.url || '')])];
}

function focusableCardElements(container) {
  return [...container.querySelectorAll('button'), ...container.querySelectorAll('summary')];
}

function revealCard(element, index) {
  if (typeof element.animate !== 'function' || globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return;
  element.animate([
    { opacity: 0, transform: 'translateY(6px)' },
    { opacity: 1, transform: 'translateY(0)' }
  ], { duration: 260, delay: Math.min(index, 4) * 30, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)', fill: 'backwards' });
}

function reconcileCards(container, entries, cards, signatureFor, createCard, emptyMessage) {
  const activeElement = document.activeElement;
  const focusKey = focusableCardElements(container).includes(activeElement)
    ? activeElement.getAttribute('data-focus-key') : null;
  const nextCards = new Map();
  const newCards = [];
  for (const entry of entries) {
    const signature = JSON.stringify(signatureFor(entry));
    const previous = cards.get(entry.id);
    const element = previous?.signature === signature ? previous.element : createCard(entry, previous?.element);
    nextCards.set(entry.id, { element, signature });
    if (!previous) newCards.push(element);
  }

  if (entries.length === 0) {
    const current = container.children[0];
    if (container.children.length !== 1 || current.className !== 'empty-state' || current.textContent !== emptyMessage) {
      const emptyState = document.createElement('p');
      emptyState.className = 'empty-state';
      emptyState.textContent = emptyMessage;
      container.replaceChildren(emptyState);
    }
  } else {
    const elements = [...nextCards.values()].map((card) => card.element);
    const keep = new Set(elements);
    for (const child of Array.from(container.children)) if (!keep.has(child)) child.remove();
    elements.forEach((element, index) => {
      if (container.children[index] !== element) container.insertBefore(element, container.children[index] ?? null);
    });
  }

  cards.clear();
  for (const [id, card] of nextCards) cards.set(id, card);
  if (focusKey) {
    const replacement = focusableCardElements(container).find((element) => element.getAttribute('data-focus-key') === focusKey);
    if (replacement && document.activeElement !== replacement) replacement.focus({ preventScroll: true });
  }
  newCards.forEach(revealCard);
}

function setActionKey(element, key) {
  element.setAttribute('data-focus-key', key);
  return element;
}

function createTabsList(tabs) {
  const tabsList = document.createElement('ul');
  tabsList.className = 'saved-tabs';
  for (const tab of tabs) {
    const item = document.createElement('li');
    item.textContent = tab.title || tab.url;
    item.title = tab.url || tab.title || '';
    tabsList.append(item);
  }
  return tabsList;
}

async function sendCommand(action, payload = {}) {
  // Only reads can be retried: a disconnected response does not prove a
  // mutation failed, and repeating it could open the same tabs twice.
  const isRead = readCommands.has(action);
  for (let attempt = 0; ; attempt++) {
    let response;
    try {
      if (!globalThis.chrome?.runtime?.id) throw new Error('Extension context invalidated.');
      const request = chrome.runtime.sendMessage({ ...payload, type: 'tab-archive', action });
      response = await withCommandTimeout(request, isRead);
    } catch (error) {
      if (isRead && attempt < 2 && connectionFailure.test(errorMessage(error))) {
        await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
        continue;
      }
      throw new Error(connectionErrorMessage(error, isRead));
    }
    if (!response?.ok) throw new Error(response?.error || 'The archive returned an invalid response. Refresh and try again.');
    return response.result;
  }
}

async function withCommandTimeout(request, isRead) {
  let timer;
  try {
    return await Promise.race([
      request,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(isRead
          ? 'The archive is taking too long to respond. Wait a moment, then refresh.'
          : 'The archive is taking too long to confirm this action. It may have completed; refresh to check before trying again.')),
        isRead ? 15000 : 30000);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function connectionErrorMessage(error, isRead) {
  const message = errorMessage(error);
  if (/extension context invalidated/i.test(message)) {
    return 'The extension was reloaded or updated. Close this sidebar and reopen it from the extension button.';
  }
  if (connectionFailure.test(message)) {
    return isRead
      ? 'The archive background service is unavailable. Try Refresh. If it still fails, reload the extension on the browser Extensions page and reopen this sidebar.'
      : 'The connection to the archive was interrupted. This action may have completed; refresh to check before trying again.';
  }
  return message;
}

function errorMessage(error) {
  return typeof error?.message === 'string' ? error.message : String(error);
}

function showStatus(message = '', isError = false, kind = 'action') {
  ++statusRevision;
  statusKind = message ? kind : '';
  statusMessage = message;
  statusIsError = isError;
  renderStatus();
}

function renderStatus() {
  const message = [statusMessage, serviceWarning].filter(Boolean).join(' ');
  statusElement.textContent = message;
  statusElement.hidden = !message;
  statusElement.classList.toggle('error', statusIsError || Boolean(serviceWarning));
}

function updateControls() {
  for (const button of document.querySelectorAll('button')) {
    if (button.id !== 'sort-now') button.disabled = mutationPending;
  }
  for (const input of collectionForm.querySelectorAll('input')) {
    input.disabled = mutationPending || (choicesLoading && input.type === 'checkbox');
  }
  collectionSubmitButton.disabled = mutationPending || choicesLoading || (collectionDialog.open && dialogWindowId === null);
  refreshButton.disabled = mutationPending || archiveLoading;
  reloadCollectionButton.disabled = mutationPending || choicesLoading;
  refreshButton.setAttribute('aria-busy', String(archiveLoading));
  reloadCollectionButton.setAttribute('aria-busy', String(choicesLoading));
  savedGroupsElement.setAttribute('aria-busy', String(archiveLoading));
  savedCollectionsElement.setAttribute('aria-busy', String(archiveLoading));
  collectionForm.setAttribute('aria-busy', String(mutationPending || choicesLoading));
}

async function getWindowId() {
  const window = await withCommandTimeout(chrome.windows.getCurrent(), true);
  if (!Number.isInteger(window?.id) || window.id < 0) throw new Error('The browser window is no longer available.');
  return window.id;
}

function isDataRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasUniqueIdentities(entries, key) {
  return Array.isArray(entries) && entries.every((entry) => isDataRecord(entry) &&
    typeof entry[key] === 'string' && entry[key].length > 0) &&
    new Set(entries.map((entry) => entry[key])).size === entries.length;
}

function validateGroups(groups, requireIds = false) {
  return Array.isArray(groups) && groups.every((group) => isDataRecord(group) &&
    Array.isArray(group.tabs) && group.tabs.every(isDataRecord)) &&
    (!requireIds || hasUniqueIdentities(groups, 'id'));
}

function renderArchiveUnavailable(element, message) {
  const emptyState = document.createElement('p');
  emptyState.className = 'empty-state';
  emptyState.textContent = message;
  element.replaceChildren(emptyState);
}

async function refreshSavedGroups({ preserveStatus = false } = {}) {
  const sequence = ++loadSequence;
  const revision = statusRevision;
  archiveLoading = true;
  updateControls();
  try {
    const state = await sendCommand('getState');
    if (sequence !== loadSequence) return false;
    if (!validateGroups(state?.savedGroups, true) || !hasUniqueIdentities(state?.collections, 'id') ||
        !state.collections.every((collection) => validateGroups(collection.groups, true))) {
      throw new Error('The archive returned invalid saved data. Reload the extension and try again.');
    }
    renderSavedGroups(state.savedGroups);
    renderCollections(state.collections);
    archiveLoaded = true;
    if (revision === statusRevision) {
      serviceWarning = typeof state.warning === 'string' ? state.warning : '';
      if (preserveStatus && statusKind === 'action' && statusMessage) renderStatus();
      else showStatus('', false, 'service-warning');
    }
    return true;
  } catch (error) {
    if (sequence !== loadSequence) return false;
    if (!archiveLoaded) {
      renderArchiveUnavailable(savedGroupsElement, 'Saved groups could not be loaded. Use Refresh to try again.');
      renderArchiveUnavailable(savedCollectionsElement, 'Collections could not be loaded.');
    }
    if (revision === statusRevision) {
      const previous = preserveStatus && statusKind === 'action' ? statusMessage : '';
      showStatus(`${previous ? `${previous} ` : ''}Unable to load saved groups: ${errorMessage(error)}`,
        true, previous ? 'action' : 'load-error');
    }
    return false;
  } finally {
    if (sequence === loadSequence) {
      archiveLoading = false;
      updateControls();
    }
  }
}

async function runAction(operation, successMessage) {
  if (mutationPending) return;
  mutationPending = true;
  showStatus();
  updateControls();
  try {
    const result = await operation();
    showStatus(result?.warning || successMessage);
    await refreshSavedGroups({ preserveStatus: true });
  } catch (error) {
    showStatus(errorMessage(error), true);
    await refreshSavedGroups({ preserveStatus: true });
  } finally {
    mutationPending = false;
    updateControls();
  }
}

function renderSavedGroups(savedGroups) {
  reconcileCards(savedGroupsElement, savedGroups, savedGroupCards, groupSignature, createSavedGroupCard, 'No saved groups yet.');
}

function createSavedGroupCard(savedGroup) {
  const section = document.createElement('section');
  section.className = 'saved-group';

  const header = document.createElement('div');
  header.className = 'saved-group-header';

  const details = document.createElement('div');
  details.className = 'group-details';
  const name = document.createElement('span');
  name.className = 'saved-group-name';
  name.textContent = savedGroup.title || 'Unnamed group';
  name.title = name.textContent;
  const count = document.createElement('span');
  count.className = 'group-count';
  count.textContent = `${savedGroup.tabs.length} tab${savedGroup.tabs.length === 1 ? '' : 's'}`;
  details.append(name, count);

  const restoreButton = setActionKey(document.createElement('button'), `saved:${savedGroup.id}:restore`);
  restoreButton.className = 'restore-button';
  restoreButton.type = 'button';
  restoreButton.textContent = 'Restore';
  restoreButton.addEventListener('click', () => runAction(
    async () => sendCommand('restoreGroup', { groupId: savedGroup.id, windowId: await getWindowId() }),
    'Group restored.'
  ));

  const deleteButton = setActionKey(
    createDeleteButton(`Delete ${savedGroup.title}`, () => deleteSavedGroup(savedGroup.id)), `saved:${savedGroup.id}:delete`
  );
  const actions = document.createElement('div');
  actions.className = 'saved-actions';
  actions.append(restoreButton, deleteButton);

  header.append(details, actions);
  section.append(header, createTabsList(savedGroup.tabs));
  return section;
}

function renderCollections(collections) {
  reconcileCards(savedCollectionsElement, collections, collectionCards,
    (collection) => [String(collection.title || ''), collection.groups.map((group) => [group.id, groupSignature(group)])],
    createCollectionCard, 'No collections yet.');
}

function createCollectionCard(collection, previous) {
  const openGroups = new Set(previous ? Array.from(previous.querySelectorAll('details'))
    .filter((element) => element.open).map((element) => element.getAttribute('data-group-id')) : []);
  const section = document.createElement('section');
  section.className = 'collection';

  const header = document.createElement('div');
  header.className = 'collection-header';

  const details = document.createElement('div');
  details.className = 'collection-details';

  const name = document.createElement('span');
  name.className = 'saved-group-name';
  name.textContent = collection.title;
  name.title = name.textContent;

  const count = document.createElement('span');
  count.className = 'collection-count';
  count.textContent = `${collection.groups.length} group${collection.groups.length === 1 ? '' : 's'}`;

  const restoreButton = setActionKey(document.createElement('button'), `collection:${collection.id}:restore`);
  restoreButton.className = 'restore-button';
  restoreButton.type = 'button';
  restoreButton.textContent = 'Restore all';
  restoreButton.addEventListener('click', () => runAction(
    async () => sendCommand('restoreCollection', { collectionId: collection.id, windowId: await getWindowId() }),
    'Collection restored.'
  ));

  const editButton = setActionKey(document.createElement('button'), `collection:${collection.id}:edit`);
  editButton.className = 'secondary-button';
  editButton.type = 'button';
  editButton.textContent = 'Edit';
  editButton.addEventListener('click', () => showCollectionDialog(collection));

  const deleteButton = setActionKey(
    createDeleteButton(`Delete ${collection.title}`, () => deleteCollection(collection.id)), `collection:${collection.id}:delete`
  );

  details.append(name, count);
  const actions = document.createElement('div');
  actions.className = 'saved-actions';
  actions.append(editButton, restoreButton, deleteButton);
  header.append(details, actions);
  section.append(header);

  for (const group of collection.groups) {
    const groupDetails = document.createElement('details');
    groupDetails.className = 'collection-group';
    groupDetails.setAttribute('data-group-id', group.id);
    groupDetails.open = openGroups.has(group.id);

    const summary = setActionKey(document.createElement('summary'), `collection:${collection.id}:group:${group.id}:summary`);
    summary.className = 'collection-group-summary';
    summary.textContent = `${group.title || 'Unnamed group'} · ${group.tabs.length} tab${group.tabs.length === 1 ? '' : 's'}`;
    summary.title = summary.textContent;

    const openButton = setActionKey(document.createElement('button'), `collection:${collection.id}:group:${group.id}:open`);
    openButton.className = 'restore-button';
    openButton.type = 'button';
    openButton.textContent = 'Open';
    openButton.addEventListener('click', () => runAction(
      async () => sendCommand('openCollectionGroup', {
        collectionId: collection.id, groupId: group.id, windowId: await getWindowId()
      }),
      'Group opened.'
    ));

    const deleteGroupButton = setActionKey(createDeleteButton(
      `Delete ${group.title} from ${collection.title}`,
      () => deleteCollectionGroup(collection.id, group.id)
    ), `collection:${collection.id}:group:${group.id}:delete`);
    deleteGroupButton.classList.add('collection-delete-button');
    const groupActions = document.createElement('div');
    groupActions.className = 'collection-group-actions';
    groupActions.append(openButton, deleteGroupButton);
    groupDetails.append(summary, createTabsList(group.tabs), groupActions);
    section.append(groupDetails);
  }

  return section;
}

function createDeleteButton(label, onClick) {
  const button = document.createElement('button');
  button.className = 'delete-button';
  button.type = 'button';
  button.textContent = 'Delete';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.addEventListener('click', onClick);
  return button;
}

function deleteSavedGroup(groupId) {
  return runAction(() => sendCommand('deleteSavedGroup', { groupId }), 'Saved group deleted.');
}

function deleteCollection(collectionId) {
  return runAction(() => sendCommand('deleteCollection', { collectionId }), 'Collection deleted.');
}

function deleteCollectionGroup(collectionId, groupId) {
  return runAction(() => sendCommand('deleteCollectionGroup', { collectionId, groupId }), 'Group removed from collection.');
}

function renderCollectionChoices(choices, selectedKeys = null) {
  collectionOptionsElement.replaceChildren();

  for (const [heading, groups, checked] of [
    ['Groups in this collection', choices.collectionGroups, true],
    ['Open groups', choices.openGroups],
    ['Saved groups', choices.savedGroups]
  ]) {
    if (groups.length === 0 && heading === 'Groups in this collection') continue;
    const fieldset = document.createElement('fieldset');
    fieldset.className = 'collection-choice-set';

    const legend = document.createElement('legend');
    legend.textContent = heading;
    fieldset.append(legend);

    if (groups.length === 0) {
      const emptyState = document.createElement('p');
      emptyState.className = 'choice-empty';
      emptyState.textContent = 'None available';
      fieldset.append(emptyState);
    }

    for (const group of groups) {
      const label = document.createElement('label');
      label.className = 'collection-choice';

      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.name = 'collection-group';
      checkbox.value = group.key;
      checkbox.checked = selectedKeys ? selectedKeys.has(group.key) : Boolean(checked);

      const title = document.createElement('span');
      title.textContent = `${group.title || 'Unnamed group'} (${group.tabs.length})`;
      title.title = title.textContent;

      label.append(checkbox, title);
      fieldset.append(label);
    }

    collectionOptionsElement.append(fieldset);
  }
}

async function showCollectionDialog(collection = null) {
  if (mutationPending || collectionDialog.open) return;
  editingCollectionId = collection?.id ?? null;
  dialogWindowId = null;
  choicesReady = false;
  collectionDialogTitle.textContent = collection ? 'Edit collection' : 'New collection';
  collectionSubmitButton.textContent = collection ? 'Save changes' : 'Save';
  collectionNameInput.value = collection?.title ?? '';
  collectionErrorElement.textContent = '';
  collectionOptionsElement.textContent = 'Loading groups...';
  collectionDialog.showModal();
  collectionNameInput.focus();
  await loadCollectionChoices();
}

async function loadCollectionChoices() {
  if (mutationPending || choicesLoading || !collectionDialog.open) return;
  const sequence = ++dialogSequence;
  const selectedKeys = choicesReady
    ? new Set(Array.from(collectionForm.querySelectorAll('input[name="collection-group"]:checked')).map((checkbox) => checkbox.value))
    : null;
  dialogWindowId = null;
  choicesLoading = true;
  collectionErrorElement.textContent = '';
  updateControls();
  try {
    const windowId = await getWindowId();
    if (sequence !== dialogSequence || !collectionDialog.open) return;
    const choices = await sendCommand('getChoices', { windowId, collectionId: editingCollectionId });
    if (sequence !== dialogSequence || !collectionDialog.open) return;
    const sections = ['collectionGroups', 'openGroups', 'savedGroups'];
    if (!choices || !sections.every((key) => validateGroups(choices[key])) ||
        !hasUniqueIdentities(sections.flatMap((key) => choices[key]), 'key')) {
      throw new Error('The archive returned invalid group choices. Refresh groups and try again.');
    }
    dialogWindowId = windowId;
    renderCollectionChoices(choices, selectedKeys);
    choicesReady = true;
  } catch (error) {
    if (sequence !== dialogSequence || !collectionDialog.open) return;
    collectionErrorElement.textContent = connectionErrorMessage(error, true);
    if (!choicesReady) collectionOptionsElement.replaceChildren();
  } finally {
    if (sequence === dialogSequence) {
      choicesLoading = false;
      updateControls();
    }
  }
}

// A fast local read can finish before the first paint. Complete the current
// turn of the icon after the reply, while letting the controls update at once.
async function animateRefresh(button, operation) {
  const icon = button.querySelector('svg');
  const duration = 560;
  for (const previous of icon?.getAnimations?.() || []) previous.cancel();
  const spin = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? null :
    icon?.animate?.([{transform: 'rotate(0deg)'}, {transform: 'rotate(360deg)'}], {duration, iterations: Infinity});
  try {
    return await operation();
  } finally {
    if (spin && spin.playState !== 'idle') {
      spin.effect.updateTiming({iterations: Math.floor((spin.currentTime || 0) / duration) + 1});
    }
  }
}

refreshButton.addEventListener('click', () => animateRefresh(refreshButton, refreshSavedGroups));
saveWindowButton.addEventListener('click', () => showCollectionDialog());
reloadCollectionButton.addEventListener('click', () => animateRefresh(reloadCollectionButton, loadCollectionChoices));

cancelCollectionButton.addEventListener('click', () => {
  if (!mutationPending) collectionDialog.close();
});
collectionDialog.addEventListener('cancel', (event) => {
  if (mutationPending) event.preventDefault();
});
collectionDialog.addEventListener('close', () => {
  if (collectionDialog.open) return;
  ++dialogSequence;
  editingCollectionId = null;
  dialogWindowId = null;
  choicesLoading = false;
  choicesReady = false;
  updateControls();
});

collectionForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (mutationPending || choicesLoading || dialogWindowId === null) return;
  const name = collectionNameInput.value.trim();
  if (!name || name.length > 80) {
    collectionErrorElement.textContent = 'Enter a collection name of 1–80 characters.';
    collectionNameInput.focus();
    return;
  }
  const selectedKeys = Array.from(collectionForm.querySelectorAll('input[name="collection-group"]:checked'))
    .map((checkbox) => checkbox.value);
  if (!selectedKeys.length) {
    collectionErrorElement.textContent = 'Select at least one group.';
    return;
  }

  mutationPending = true;
  showStatus();
  collectionErrorElement.textContent = '';
  updateControls();
  try {
    const result = await sendCommand('saveCollection', {
      windowId: dialogWindowId, name, selectedKeys, collectionId: editingCollectionId
    });
    collectionDialog.close();
    showStatus(result?.warning || 'Collection saved.');
    await refreshSavedGroups({ preserveStatus: true });
  } catch (error) {
    collectionErrorElement.textContent = errorMessage(error);
    await refreshSavedGroups({ preserveStatus: true });
  } finally {
    mutationPending = false;
    updateControls();
  }
});

collectionForm.addEventListener('change', () => {
  collectionErrorElement.textContent = '';
});

globalThis.chrome?.storage?.onChanged?.addListener((changes, areaName) => {
  if (areaName === 'local' && (changes.savedTabGroups || changes.savedTabCollections)) {
    refreshSavedGroups({ preserveStatus: true });
  }
});

refreshSavedGroups();
