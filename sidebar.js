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

const fallbackColors = {
  grey: '#64748b',
  blue: '#3b82f6',
  red: '#ef4444',
  yellow: '#eab308',
  green: '#22c55e',
  pink: '#ec4899',
  purple: '#8b5cf6',
  cyan: '#06b6d4',
  orange: '#f97316'
};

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
  for (const button of document.querySelectorAll('button')) button.disabled = mutationPending;
  for (const input of collectionForm.querySelectorAll('input')) {
    input.disabled = mutationPending || (choicesLoading && input.type === 'checkbox');
  }
  collectionSubmitButton.disabled = mutationPending || choicesLoading || (collectionDialog.open && dialogWindowId === null);
  refreshButton.disabled = mutationPending || archiveLoading;
  reloadCollectionButton.disabled = mutationPending || choicesLoading;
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
  savedGroupsElement.replaceChildren();

  if (savedGroups.length === 0) {
    const emptyState = document.createElement('p');
    emptyState.className = 'empty-state';
    emptyState.textContent = 'No saved groups yet.';
    savedGroupsElement.append(emptyState);
    return;
  }

  for (const savedGroup of savedGroups) {
    const section = document.createElement('section');
    section.className = 'saved-group';
    section.style.setProperty('--group-color', fallbackColors[savedGroup.color] ?? fallbackColors.grey);

    const header = document.createElement('div');
    header.className = 'saved-group-header';

    const name = document.createElement('span');
    name.className = 'saved-group-name';
    name.textContent = savedGroup.title || 'Unnamed group';

    const restoreButton = document.createElement('button');
    restoreButton.className = 'restore-button';
    restoreButton.type = 'button';
    restoreButton.textContent = 'Restore';
    restoreButton.addEventListener('click', () => runAction(
      async () => sendCommand('restoreGroup', { groupId: savedGroup.id, windowId: await getWindowId() }),
      'Group restored.'
    ));

    const deleteButton = createDeleteButton(`Delete ${savedGroup.title}`, () => deleteSavedGroup(savedGroup.id));

    const tabsList = document.createElement('ul');
    tabsList.className = 'saved-tabs';
    for (const tab of savedGroup.tabs) {
      const item = document.createElement('li');
      item.textContent = tab.title || tab.url;
      tabsList.append(item);
    }

    const actions = document.createElement('div');
    actions.className = 'saved-actions';
    actions.append(restoreButton, deleteButton);

    header.append(name, actions);
    section.append(header, tabsList);
    savedGroupsElement.append(section);
  }
}

function renderCollections(collections) {
  savedCollectionsElement.replaceChildren();

  if (collections.length === 0) {
    const emptyState = document.createElement('p');
    emptyState.className = 'empty-state';
    emptyState.textContent = 'No collections yet.';
    savedCollectionsElement.append(emptyState);
    return;
  }

  for (const collection of collections) {
    const section = document.createElement('section');
    section.className = 'collection';

    const header = document.createElement('div');
    header.className = 'collection-header';

    const details = document.createElement('div');
    details.className = 'collection-details';

    const name = document.createElement('span');
    name.className = 'saved-group-name';
    name.textContent = collection.title;

    const count = document.createElement('span');
    count.className = 'collection-count';
    count.textContent = `${collection.groups.length} group${collection.groups.length === 1 ? '' : 's'}`;

    const restoreButton = document.createElement('button');
    restoreButton.className = 'restore-button';
    restoreButton.type = 'button';
    restoreButton.textContent = 'Restore all';
    restoreButton.addEventListener('click', () => runAction(
      async () => sendCommand('restoreCollection', { collectionId: collection.id, windowId: await getWindowId() }),
      'Collection restored.'
    ));

    const editButton = document.createElement('button');
    editButton.className = 'secondary-button';
    editButton.type = 'button';
    editButton.textContent = 'Edit';
    editButton.addEventListener('click', () => showCollectionDialog(collection));

    const deleteButton = createDeleteButton(`Delete ${collection.title}`, () => deleteCollection(collection.id));

    details.append(name, count);
    const actions = document.createElement('div');
    actions.className = 'saved-actions';
    actions.append(editButton, restoreButton, deleteButton);
    header.append(details, actions);
    section.append(header);

    for (const group of collection.groups) {
      const groupDetails = document.createElement('details');
      groupDetails.className = 'collection-group';
      groupDetails.style.setProperty('--group-color', fallbackColors[group.color] ?? fallbackColors.grey);

      const summary = document.createElement('summary');
      summary.className = 'collection-group-summary';
      summary.textContent = `${group.title || 'Unnamed group'} · ${group.tabs.length} tab${group.tabs.length === 1 ? '' : 's'}`;

      const tabsList = document.createElement('ul');
      tabsList.className = 'saved-tabs';
      for (const tab of group.tabs) {
        const item = document.createElement('li');
        item.textContent = tab.title || tab.url;
        tabsList.append(item);
      }

      const openButton = document.createElement('button');
      openButton.className = 'restore-button';
      openButton.type = 'button';
      openButton.textContent = 'Open';
      openButton.addEventListener('click', () => runAction(
        async () => sendCommand('openCollectionGroup', {
          collectionId: collection.id, groupId: group.id, windowId: await getWindowId()
        }),
        'Group opened.'
      ));

      const deleteGroupButton = createDeleteButton(
        `Delete ${group.title} from ${collection.title}`,
        () => deleteCollectionGroup(collection.id, group.id)
      );
      deleteGroupButton.classList.add('collection-delete-button');
      const groupActions = document.createElement('div');
      groupActions.className = 'collection-group-actions';
      groupActions.append(openButton, deleteGroupButton);
      groupDetails.append(summary, tabsList, groupActions);
      section.append(groupDetails);
    }

    savedCollectionsElement.append(section);
  }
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

refreshButton.addEventListener('click', refreshSavedGroups);
saveWindowButton.addEventListener('click', () => showCollectionDialog());
reloadCollectionButton.addEventListener('click', loadCollectionChoices);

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
