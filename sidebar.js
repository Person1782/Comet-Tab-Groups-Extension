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
const statusElement = document.querySelector('#archive-status');
let editingCollectionId = null;
let dialogWindowId = null;
let mutationPending = false;
let choicesLoading = false;
let loadSequence = 0;
let dialogSequence = 0;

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
  const response = await chrome.runtime.sendMessage({ type: 'tab-archive', action, ...payload });
  if (!response?.ok) throw new Error(response?.error || 'The archive could not complete this action. Reload the extension and try again.');
  return response.result;
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function showStatus(message = '', isError = false) {
  statusElement.textContent = message;
  statusElement.hidden = !message;
  statusElement.classList.toggle('error', isError);
}

function updateControls() {
  for (const button of document.querySelectorAll('button')) button.disabled = mutationPending;
  for (const input of collectionForm.querySelectorAll('input')) input.disabled = mutationPending;
  collectionSubmitButton.disabled = mutationPending || choicesLoading || (collectionDialog.open && dialogWindowId === null);
  collectionForm.setAttribute('aria-busy', String(mutationPending || choicesLoading));
}

async function getWindowId() {
  const window = await chrome.windows.getCurrent();
  if (!Number.isInteger(window?.id)) throw new Error('The browser window is no longer available.');
  return window.id;
}

async function loadSavedGroups() {
  const sequence = ++loadSequence;
  try {
    const state = await sendCommand('getState');
    if (sequence !== loadSequence) return;
    renderSavedGroups(state.savedGroups);
    renderCollections(state.collections);
    updateControls();
  } catch (error) {
    if (sequence === loadSequence) throw error;
  }
}

async function refreshSavedGroups() {
  try {
    await loadSavedGroups();
  } catch (error) {
    showStatus(`Unable to load saved groups: ${errorMessage(error)}`, true);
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
    await loadSavedGroups();
  } catch (error) {
    showStatus(errorMessage(error), true);
    await refreshSavedGroups();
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

function renderCollectionChoices(choices) {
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
      checkbox.checked = checked;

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
  const sequence = ++dialogSequence;
  editingCollectionId = collection?.id ?? null;
  dialogWindowId = null;
  choicesLoading = true;
  collectionDialogTitle.textContent = collection ? 'Edit collection' : 'New collection';
  collectionSubmitButton.textContent = collection ? 'Save changes' : 'Save';
  collectionNameInput.value = collection?.title ?? '';
  collectionErrorElement.textContent = '';
  collectionOptionsElement.textContent = 'Loading groups...';
  collectionDialog.showModal();
  collectionNameInput.focus();
  updateControls();
  try {
    const windowId = await getWindowId();
    if (sequence !== dialogSequence || !collectionDialog.open) return;
    const choices = await sendCommand('getChoices', { windowId, collectionId: editingCollectionId });
    if (sequence !== dialogSequence || !collectionDialog.open) return;
    dialogWindowId = windowId;
    renderCollectionChoices(choices);
  } catch (error) {
    if (sequence !== dialogSequence || !collectionDialog.open) return;
    collectionErrorElement.textContent = errorMessage(error);
    collectionOptionsElement.replaceChildren();
  } finally {
    if (sequence === dialogSequence) {
      choicesLoading = false;
      updateControls();
    }
  }
}

refreshButton.addEventListener('click', refreshSavedGroups);
saveWindowButton.addEventListener('click', () => showCollectionDialog());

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
  updateControls();
});

collectionForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (mutationPending || choicesLoading || dialogWindowId === null) return;
  const name = collectionNameInput.value.trim();
  if (!name) {
    collectionErrorElement.textContent = 'Enter a collection name.';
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
    await refreshSavedGroups();
  } catch (error) {
    collectionErrorElement.textContent = errorMessage(error);
    await refreshSavedGroups();
  } finally {
    mutationPending = false;
    updateControls();
  }
});

collectionForm.addEventListener('change', () => {
  collectionErrorElement.textContent = '';
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'local' && (changes.savedTabGroups || changes.savedTabCollections)) refreshSavedGroups();
});

refreshSavedGroups();
