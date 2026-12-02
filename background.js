importScripts('group-dedup.js');

const snapshotsKey = 'tabGroupSnapshots';
const savedGroupsKey = 'savedTabGroups';
const collectionsKey = 'savedTabCollections';
const collectionOriginsKey = 'activeCollectionGroups';
const storageKeys = [snapshotsKey, savedGroupsKey, collectionsKey, collectionOriginsKey];
const colors = new Set(['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange']);
const restorableProtocols = new Set(['http:', 'https:', 'file:', 'chrome:', 'chrome-extension:', 'edge:', 'brave:', 'opera:', 'vivaldi:', 'comet:', 'data:']);
let eventQueue = Promise.resolve();
let sessionId;
let initialized = false;
let initializationError = '';
let trackingError = '';
let recoveryError = '';
const recoveryAlarm = 'tab-archive-autosave';
let removalRefreshTimer;
let removalGeneration = 0;
const removingTabs = new Set();
const removedGroups = new Set();
const closingWindows = new Set();
const rollbackGroups = new Set();

// The service worker is the only writer. Commands and browser events share this
// queue, including the read/modify/write portion of each storage operation.
function enqueue(operation, allowInitializationFailure = false) {
  const result = eventQueue.then(async () => {
    if (!initialized) {
      try {
        await initialize();
        initializationError = '';
      } catch (error) {
        initializationError = error.message;
        // Quota exhaustion must not hide the archive or block deletion of an
        // entry to free space. These operations still validate all stored data.
        if (!allowInitializationFailure) throw error;
      }
    }
    return operation();
  });
  eventQueue = result.catch((error) => console.error('Tab archive:', error));
  return result;
}

function enqueueTracking(operation) {
  const result = enqueue(operation);
  result.catch((error) => { trackingError = error.message; });
  return result;
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function checkIds(entries) {
  const ids = new Set();
  for (const entry of entries) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || !entry.id || ids.has(entry.id)) {
      throw new Error('Saved archive data contains missing or duplicate IDs. It has been left unchanged.');
    }
    ids.add(entry.id);
  }
}

async function readState() {
  const stored = await chrome.storage.local.get(storageKeys);
  const data = {
    snapshots: stored[snapshotsKey] === undefined ? {} : stored[snapshotsKey],
    savedGroups: stored[savedGroupsKey] === undefined ? [] : stored[savedGroupsKey],
    collections: stored[collectionsKey] === undefined ? [] : stored[collectionsKey],
    origins: stored[collectionOriginsKey] === undefined ? {} : stored[collectionOriginsKey]
  };
  if (!isRecord(data.snapshots) || !isRecord(data.origins) ||
      !Array.isArray(data.savedGroups) || !Array.isArray(data.collections)) {
    throw new Error('Saved archive data is invalid. It has been left unchanged.');
  }
  checkIds(data.savedGroups);
  checkIds(data.collections);
  for (const collection of data.collections) {
    if (!Array.isArray(collection.groups)) throw new Error('A saved collection has invalid groups. It has been left unchanged.');
    checkIds(collection.groups);
  }
  data.original = structuredClone(stored);
  return data;
}

async function readTrackingState() {
  const data = await readState();
  const invalid = (kind) => {
    initialized = false;
    throw new Error(`Saved ${kind} tracking data is invalid. It has been left unchanged.`);
  };
  for (const [id, snapshot] of Object.entries(data.snapshots)) {
    if (!/^\d+$/.test(id) || !isRecord(snapshot) || !Array.isArray(snapshot.tabs) ||
        snapshot.tabs.some((tab) => !isRecord(tab) || typeof tab.url !== 'string' || !tab.url.trim() ||
          (tab.movedToGroupId !== undefined && (!Number.isInteger(tab.movedToGroupId) || tab.movedToGroupId < 0)))) {
      invalid('tab');
    }
  }
  for (const [id, origin] of Object.entries(data.origins)) {
    if (!/^\d+$/.test(id) || !isRecord(origin) || typeof origin.collectionId !== 'string' ||
        typeof origin.groupId !== 'string' ||
        (origin.closing !== undefined && typeof origin.closing !== 'boolean') ||
        (origin.mergeOnClose !== undefined && typeof origin.mergeOnClose !== 'boolean')) {
      invalid('collection');
    }
  }
  return data;
}

async function persist(data, consolidateAll = false) {
  // Each archive scope keeps its own copy. Never merge across named collections.
  // Ordinary tab events only change tracking; avoid scanning a large unchanged
  // archive on every page load. Startup also consolidates existing archives.
  if (consolidateAll || JSON.stringify(data.savedGroups) !== JSON.stringify(data.original[savedGroupsKey] ?? [])) {
    data.savedGroups = TabGroupDedup.coalesceGroups(data.savedGroups).groups;
  }
  const originals = new Map((data.original[collectionsKey] ?? []).map((collection) => [collection.id, collection]));
  for (const collection of data.collections) {
    if (!consolidateAll && JSON.stringify(collection.groups) === JSON.stringify(originals.get(collection.id)?.groups)) continue;
    const merged = TabGroupDedup.coalesceGroups(collection.groups);
    collection.groups = merged.groups;
    for (const origin of Object.values(data.origins)) {
      if (origin.collectionId !== collection.id) continue;
      origin.groupId = merged.aliases.get(origin.groupId) ?? origin.groupId;
      if (merged.mergedIds.has(origin.groupId)) origin.mergeOnClose = true;
    }
  }
  const values = {
    [snapshotsKey]: data.snapshots,
    [savedGroupsKey]: data.savedGroups,
    [collectionsKey]: data.collections,
    [collectionOriginsKey]: data.origins
  };
  const changes = Object.fromEntries(Object.entries(values).filter(
    ([key, value]) => JSON.stringify(value) !== JSON.stringify(data.original[key])
  ));
  if (Object.keys(changes).length) await chrome.storage.local.set(changes);
}

function updateOriginTarget(target, snapshot, origin) {
  if (origin.mergeOnClose) Object.assign(target, TabGroupDedup.mergeGroups(target, groupContent(snapshot)));
  else {
    const sameTabs = tabIdentity(target) === tabIdentity(snapshot);
    Object.assign(target, groupContent(snapshot));
    if (!sameTabs) delete target.dedupBasis;
  }
}

function tabIdentity(group) {
  return JSON.stringify(groupView(group).tabs.map((tab) => TabGroupDedup.urlKey(tab.url) ?? tab.url).sort());
}

function preserveDedupBasis(target, source) {
  if (source?.dedupBasis !== undefined && tabIdentity(target) === tabIdentity(source)) {
    target.dedupBasis = structuredClone(source.dedupBasis);
  }
  return target;
}

function groupView(group) {
  return {
    id: group?.id,
    title: typeof group?.title === 'string' ? group.title : 'Unnamed group',
    color: colors.has(group?.color) ? group.color : 'grey',
    collapsed: group?.collapsed === true,
    tabs: Array.isArray(group?.tabs) ? group.tabs.filter(isRecord).map((tab) => ({
      title: typeof tab.title === 'string' ? tab.title : '',
      url: typeof tab.url === 'string' ? tab.url : ''
    })) : []
  };
}

function groupContent(group) {
  const { id, ...content } = groupView(group);
  return content;
}

function tabSnapshot(tab, previous) {
  const url = tab.pendingUrl || tab.url || previous?.url;
  if (typeof url !== 'string' || !url.trim()) return null;
  return { id: tab.id, index: tab.index, url, title: tab.title || url };
}

function captureGroup(group, tabs, previous, preserveRemoved = false) {
  const oldTabs = Array.isArray(previous?.tabs) ? previous.tabs : [];
  const liveTabs = tabs.filter((tab) => tab.groupId === group.id)
    .sort((a, b) => a.index - b.index);
  let entries = liveTabs.map((tab) => tabSnapshot(tab, oldTabs.find((old) => old.id === tab.id))).filter(Boolean);
  if (preserveRemoved) {
    const byId = new Map(entries.map((tab) => [tab.id, tab]));
    entries = oldTabs.map((tab) => byId.get(tab.id) ?? tab)
      .concat(entries.filter((tab) => !oldTabs.some((old) => old.id === tab.id)));
  }
  return preserveDedupBasis({
    title: group.title ?? '', color: colors.has(group.color) ? group.color : 'grey',
    collapsed: group.collapsed === true, windowId: group.windowId, sessionId, tabs: entries
  }, previous);
}

function originTarget(data, origin) {
  const collection = data.collections.find((item) => item?.id === origin?.collectionId);
  return Array.isArray(collection?.groups)
    ? collection.groups.find((group) => group?.id === origin?.groupId) : undefined;
}

function coversSnapshot(target, snapshot, merged = false) {
  if (merged) {
    // Several source groups can share one close marker after consolidation.
    // Their differing names, colors and tab orders do not imply missing pages.
    const remaining = new Map();
    for (const tab of groupView(target).tabs) {
      const key = TabGroupDedup.urlKey(tab.url) ?? tab.url;
      remaining.set(key, (remaining.get(key) ?? 0) + 1);
    }
    return snapshot.tabs.every((tab) => {
      const key = TabGroupDedup.urlKey(tab.url) ?? tab.url;
      const count = remaining.get(key) ?? 0;
      if (!count) return false;
      remaining.set(key, count - 1);
      return true;
    });
  }
  if (target.title !== snapshot.title || target.color !== snapshot.color || target.collapsed !== snapshot.collapsed) return false;
  const urls = groupView(target).tabs.map((tab) => tab.url);
  let start = 0;
  return snapshot.tabs.every((tab) => {
    const index = urls.indexOf(tab.url, start);
    if (index < 0) return false;
    start = index + 1;
    return true;
  });
}

function archiveSnapshot(data, groupId) {
  prepareDepartedGroups(data);
  const previous = data.snapshots[groupId];
  const snapshot = previous && { ...previous, tabs: previous.tabs.filter((tab) => tab.movedToGroupId === undefined) };
  if (snapshot && tabIdentity(snapshot) !== tabIdentity(previous)) delete snapshot.dedupBasis;
  const origin = data.origins[groupId];
  if (snapshot?.tabs?.length) {
    // Match the snapshot's session, never an unrelated group with a reused ID.
    const target = origin && origin.sessionId === snapshot.sessionId ? originTarget(data, origin) : null;
    if (target && !origin.closing) updateOriginTarget(target, snapshot, origin);
    // A failed/interrupted close can leave live tabs behind. Keep later edits
    // as a separate archive instead of discarding them behind a close marker.
    else if (!target || !coversSnapshot(target, snapshot, origin?.mergeOnClose)) {
      data.savedGroups.unshift(preserveDedupBasis({
        id: crypto.randomUUID(), ...groupContent(snapshot), savedAt: Date.now()
      }, snapshot));
    }
  }
  delete data.snapshots[groupId];
  delete data.origins[groupId];
}

function transferDepartedGroup(data, groupId) {
  const source = data.snapshots[groupId];
  const destinationId = source?.tabs?.[0]?.movedToGroupId;
  if (!Number.isInteger(destinationId) || destinationId < 0 || Number(groupId) === destinationId ||
      !source.tabs.every((tab) => tab.movedToGroupId === destinationId)) return;
  const destination = data.snapshots[destinationId];
  if (!destination || destination.sessionId !== source.sessionId || destination.tabs.length !== source.tabs.length ||
      !source.tabs.every((old) => destination.tabs.some((tab) => tab.id === old.id && tab.movedToGroupId === undefined))) return;
  // The browser can remove both native groups before queued handlers query it.
  // Event membership still proves that a complete group changed its native ID.
  preserveDedupBasis(destination, source);
  const origin = data.origins[groupId];
  if (origin && origin.sessionId === source.sessionId && !data.origins[destinationId]) {
    data.origins[destinationId] = origin;
    delete data.origins[groupId];
  }
}

function prepareDepartedGroups(data) {
  // Resolve durable handoffs before numeric key order can remove a destination.
  for (const id of Object.keys(data.snapshots)) transferDepartedGroup(data, id);
}

async function initialize() {
  requireArchiveAPIs();
  const session = await chrome.storage.session.get('archiveSessionId');
  sessionId = session.archiveSessionId;
  if (!sessionId) {
    sessionId = crypto.randomUUID();
    await chrome.storage.session.set({ archiveSessionId: sessionId });
  }
  const data = await readTrackingState();
  prepareDepartedGroups(data);
  const [groups, tabs] = await Promise.all([chrome.tabGroups.query({}), chrome.tabs.query({})]);
  const priorSnapshots = Object.entries(data.snapshots);
  // Page titles and the collapsed/color state can change during session restore.
  // Only a unique URL identity match may inherit an association across sessions.
  const fingerprint = (snapshot) => tabIdentity({
    ...snapshot, tabs: snapshot.tabs.filter((tab) => tab.movedToGroupId === undefined)
  });
  const adopted = [];
  // Recover snapshots left behind by shutdown before reusing any numeric IDs.
  // Browser session restore (and extension reload) may also leave exact live
  // copies. Only a unique content match can inherit an old association.
  for (const [id, snapshot] of priorSnapshots) {
    if (snapshot?.sessionId === sessionId) continue;
    const key = fingerprint(snapshot);
    const matches = groups.filter((group) => fingerprint(captureGroup(group, tabs)) === key);
    const unique = priorSnapshots.filter(([, old]) => fingerprint(old) === key).length === 1;
    if (snapshot?.tabs?.some((tab) => tab.movedToGroupId === undefined) && matches.length === 1 && unique) {
      const origin = data.origins[id];
      adopted.push({ group: matches[0], snapshot, origin: origin?.sessionId === snapshot.sessionId ? origin : null });
      delete data.snapshots[id];
      delete data.origins[id];
    } else archiveSnapshot(data, id);
  }
  for (const [id, origin] of Object.entries(data.origins)) {
    if (origin?.sessionId !== sessionId) delete data.origins[id];
  }
  for (const { group, snapshot, origin } of adopted) {
    data.snapshots[group.id] = captureGroup(group, tabs, snapshot);
    if (origin && originTarget(data, origin)) data.origins[group.id] = { ...origin, sessionId, closing: false };
  }
  await persist(data, true);
  initialized = true;
  try {
    await snapshotActiveGroups();
  } catch (error) {
    initialized = false;
    throw error;
  }
}

async function snapshotActiveGroups(settleGeneration = null) {
  const data = await readTrackingState();
  const [groups, tabs] = await Promise.all([chrome.tabGroups.query({}), chrome.tabs.query({})]);
  for (const group of groups) {
    if (removedGroups.has(group.id) || rollbackGroups.has(group.id)) continue;
    const previous = data.snapshots[group.id];
    const preserve = closingWindows.has(group.windowId) || (settleGeneration !== removalGeneration &&
      previous?.tabs?.some((tab) => removingTabs.has(tab.id)));
    const snapshot = captureGroup(group, tabs, previous, preserve);
    // Queries during removal can briefly report an empty group.
    if (snapshot.tabs.length) {
      data.snapshots[group.id] = snapshot;
      const origin = data.origins[group.id];
      const target = origin?.sessionId === sessionId && !origin.closing ? originTarget(data, origin) : null;
      if (target) updateOriginTarget(target, snapshot, origin);
    }
  }
  // Also reconcile missed removal events after a service-worker restart.
  prepareDepartedGroups(data);
  for (const id of Object.keys(data.snapshots)) {
    if (!groups.some((group) => group.id === Number(id)) && !removedGroups.has(Number(id))) {
      reconcileRemoved(data, Number(id), tabs);
    }
  }
  await persist(data);
  trackingError = '';
}

function reconcileRemoved(data, groupId, tabs) {
  const snapshot = data.snapshots[groupId];
  const surviving = tabs.filter((tab) => snapshot?.tabs?.some((old) => old.id === tab.id));
  if (surviving.length) {
    // Ungrouping and moving a group between windows are not closures.
    const origin = data.origins[groupId];
    const target = origin?.sessionId === sessionId ? originTarget(data, origin) : null;
    const retained = { ...snapshot, tabs: snapshot.tabs.filter((tab) => tab.movedToGroupId === undefined) };
    if (target && !origin.closing && retained.tabs.length) updateOriginTarget(target, retained, origin);
    // A move/ungroup and a close can arrive together. Live tabs should not be
    // archived, but their survival must not discard siblings that did close.
    const closedTabs = snapshot.tabs.filter((old) => !surviving.some((tab) => tab.id === old.id));
    if (closedTabs.length && (!target || origin.closing)) {
      data.snapshots[groupId] = { ...snapshot, tabs: closedTabs };
      if (tabIdentity(snapshot) !== tabIdentity(data.snapshots[groupId])) delete data.snapshots[groupId].dedupBasis;
      archiveSnapshot(data, groupId);
      return;
    }
    const newGroupId = surviving[0].groupId;
    const targetTabs = tabs.filter((tab) => tab.groupId === newGroupId);
    const wholeGroupMoved = surviving.length === snapshot.tabs.length &&
      targetTabs.length === surviving.length && surviving.every((tab) => tab.groupId === newGroupId);
    if (newGroupId >= 0 && wholeGroupMoved && data.snapshots[newGroupId]) {
      preserveDedupBasis(data.snapshots[newGroupId], snapshot);
    }
    if (newGroupId >= 0 && wholeGroupMoved && data.origins[groupId] &&
        (!data.origins[newGroupId] || newGroupId === groupId)) {
      data.origins[newGroupId] = data.origins[groupId];
    }
    delete data.snapshots[groupId];
    if (newGroupId !== groupId) delete data.origins[groupId];
  } else {
    archiveSnapshot(data, groupId);
  }
}

async function archiveRemovedGroup(group) {
  try {
    const data = await readTrackingState();
    const [groups, tabs] = await Promise.all([chrome.tabGroups.query({}), chrome.tabs.query({})]);
    const liveGroup = groups.find((item) => item.id === group.id);
    if (rollbackGroups.has(group.id)) {
      delete data.snapshots[group.id];
      delete data.origins[group.id];
      rollbackGroups.delete(group.id);
    } else if (liveGroup) {
      data.snapshots[group.id] = captureGroup(liveGroup, tabs, data.snapshots[group.id]);
    } else {
      reconcileRemoved(data, group.id, tabs);
    }
    await persist(data);
  } finally {
    // A failed read/write must not permanently hide this group from the next
    // reconciliation. Its durable snapshot remains available for a retry.
    removedGroups.delete(group.id);
  }
}

async function retryCapture(operation) {
  try { return await operation(); }
  catch {
    // Capture updates are idempotent. Retry once in the same queue position so
    // a transient storage failure cannot drop the last edit before a close.
    return operation();
  }
}

async function recordGroup(group) {
  return retryCapture(() => recordGroupOnce(group));
}

async function recordGroupOnce(group) {
  if (rollbackGroups.has(group.id)) return;
  const data = await readTrackingState();
  const previous = data.snapshots[group.id];
  data.snapshots[group.id] = {
    ...previous, title: group.title ?? '', color: group.color,
    collapsed: group.collapsed === true, windowId: group.windowId, sessionId,
    tabs: previous?.tabs ?? []
  };
  await persist(data);
  await snapshotActiveGroups();
}

async function recordTab(tab, membershipChanged = false) {
  return retryCapture(() => recordTabOnce(tab, membershipChanged));
}

async function recordTabOnce(tab, membershipChanged = false) {
  if (tab.groupId < 0 || rollbackGroups.has(tab.groupId)) return snapshotActiveGroups();
  const data = await readTrackingState();
  if (membershipChanged && Number.isInteger(tab.groupId)) {
    for (const [id, previous] of Object.entries(data.snapshots)) {
      if (Number(id) === tab.groupId) continue;
      const departed = previous.tabs.find((old) => old.id === tab.id);
      if (departed) departed.movedToGroupId = tab.groupId;
    }
  }
  let snapshot = data.snapshots[tab.groupId];
  if (!snapshot) {
    let group;
    try { group = await chrome.tabGroups.get(tab.groupId); } catch { return; }
    snapshot = captureGroup(group, [], null);
  }
  const entry = tabSnapshot(tab, snapshot.tabs.find((old) => old.id === tab.id));
  if (entry) {
    const before = tabIdentity(snapshot);
    snapshot.tabs = snapshot.tabs.filter((old) => old.id !== tab.id).concat(entry).sort((a, b) => a.index - b.index);
    if (tabIdentity(snapshot) !== before) delete snapshot.dedupBasis;
    data.snapshots[tab.groupId] = snapshot;
    await persist(data);
  }
  await snapshotActiveGroups();
}

async function recordMove(tabId, info) {
  const data = await retryCapture(readTrackingState);
  // Preserve the event's order even if the group closes before a query runs.
  for (const snapshot of Object.values(data.snapshots)) {
    if (snapshot?.windowId !== info.windowId || !Array.isArray(snapshot.tabs)) continue;
    for (const tab of snapshot.tabs) {
      if (tab.id === tabId) tab.index = info.toIndex;
      else if (info.fromIndex < info.toIndex && tab.index > info.fromIndex && tab.index <= info.toIndex) tab.index--;
      else if (info.fromIndex > info.toIndex && tab.index >= info.toIndex && tab.index < info.fromIndex) tab.index++;
    }
    snapshot.tabs.sort((a, b) => a.index - b.index);
  }
  // Retry the same transformed state; reapplying an index shift can corrupt order.
  await retryCapture(() => persist(data));
  await retryCapture(snapshotActiveGroups);
}

async function requireWindow(windowId) {
  if (!Number.isInteger(windowId) || windowId < 0) throw new Error('Select a browser window and try again.');
  const window = await chrome.windows.get(windowId);
  if (window.type !== 'normal') throw new Error('Tab groups need a normal browser window.');
  return window;
}

async function collectionChoices(data, windowId, collectionId = null) {
  await requireWindow(windowId);
  const collection = collectionId === null ? null : data.collections.find((item) => item?.id === collectionId);
  if (collectionId !== null && !collection) throw new Error('This collection no longer exists.');
  const [tabs, groups] = await Promise.all([
    chrome.tabs.query({ windowId }), chrome.tabGroups.query({ windowId })
  ]);
  const openGroups = groups.map((group) => {
    const groupTabs = tabs.filter((tab) => tab.groupId === group.id).sort((a, b) => a.index - b.index);
    return {
      ...groupContent(captureGroup(group, tabs)), key: `open-${group.id}`, groupId: group.id,
      tabIds: groupTabs.map((tab) => tab.id), liveTabs: groupTabs
    };
  }).filter((group) => group.tabIds.length);
  return {
    openGroups,
    savedGroups: data.savedGroups.filter(isRecord).map((group) => ({
      ...groupView(group), key: `saved-${group.id}`, savedGroupId: group.id
    })),
    collectionGroups: (Array.isArray(collection?.groups) ? collection.groups : []).filter(isRecord).map((group) => ({
      ...groupView(group), key: `collection-${group.id}`, collectionGroupId: group.id
    }))
  };
}

function cleanOrigins(data) {
  for (const [id, origin] of Object.entries(data.origins)) {
    if (!originTarget(data, origin)) delete data.origins[id];
  }
}

async function saveCollection({ name, selectedKeys, collectionId = null, windowId }) {
  name = typeof name === 'string' ? name.trim() : '';
  if (!name || name.length > 80) throw new Error('Enter a collection name of 1–80 characters.');
  if (!Array.isArray(selectedKeys) || !selectedKeys.length) throw new Error('Select at least one group.');
  const data = await readTrackingState();
  const choices = await collectionChoices(data, windowId, collectionId);
  const available = [...choices.collectionGroups, ...choices.openGroups, ...choices.savedGroups];
  const selected = [...new Set(selectedKeys)].map((key) => available.find((group) => group.key === key));
  if (selected.some((group) => !group)) throw new Error('A selected group is no longer available. Refresh the choices and try again.');
  const collection = data.collections.find((item) => item?.id === collectionId);
  const id = collection?.id ?? crypto.randomUUID();
  const selectedGroups = new Map();
  // Existing entries are applied first so an explicitly selected live copy wins
  // regardless of checkbox/message ordering.
  const ordered = selected.filter((choice) => choice.groupId === undefined)
    .concat(selected.filter((choice) => choice.groupId !== undefined));
  for (const choice of ordered) {
    if (!choice.tabs.length || (choice.liveTabs && choice.tabs.length !== choice.liveTabs.length)) {
      throw new Error('A selected group has tabs whose addresses are unavailable. Wait for them to load and try again.');
    }
    const original = choice.groupId !== undefined ? choice : choice.savedGroupId === undefined
      ? collection?.groups?.find((group) => group?.id === choice.collectionGroupId)
      : data.savedGroups.find((group) => group?.id === choice.savedGroupId);
    // Never close a live group after saving addresses we cannot reopen.
    validateRestore(original);
    const origin = data.origins[choice.groupId];
    const groupId = choice.collectionGroupId ??
      (origin?.sessionId === sessionId && origin.collectionId === id ? origin.groupId : crypto.randomUUID());
    let saved = { id: groupId, ...groupContent(choice) };
    // A rename/move must keep the matching history of an existing union. Without
    // it, later saves could gradually combine increasingly unrelated groups.
    if (choice.groupId === undefined && original.dedupBasis !== undefined) {
      saved.dedupBasis = structuredClone(original.dedupBasis);
    }
    const previousTarget = originTarget(data, origin);
    if (choice.groupId !== undefined && origin?.mergeOnClose && previousTarget) {
      saved = TabGroupDedup.mergeGroups(saved, previousTarget);
    } else if (choice.groupId !== undefined && previousTarget?.dedupBasis !== undefined &&
        tabIdentity(previousTarget) === tabIdentity(choice)) {
      saved.dedupBasis = structuredClone(previousTarget.dedupBasis);
    } else if (choice.groupId !== undefined) {
      preserveDedupBasis(saved, data.snapshots[choice.groupId]);
    }
    // Selecting an open copy of an existing entry updates it rather than duplicating it.
    selectedGroups.set(groupId, saved);
    if (choice.groupId !== undefined) {
      if (previousTarget) updateOriginTarget(previousTarget, choice, origin);
      data.snapshots[choice.groupId] = preserveDedupBasis({
        ...groupContent(choice), sessionId, windowId,
        tabs: choice.liveTabs.map((tab) => tabSnapshot(tab))
      }, saved);
      data.origins[choice.groupId] = { collectionId: id, groupId, sessionId, closing: true };
    }
  }
  const updated = { ...(collection ?? {}), id, title: name, groups: [...selectedGroups.values()], savedAt: collection?.savedAt ?? Date.now() };
  if (collection) data.collections[data.collections.indexOf(collection)] = updated;
  else data.collections.unshift(updated);
  const movedIds = new Set(selected.map((group) => group.savedGroupId).filter((value) => value !== undefined));
  data.savedGroups = data.savedGroups.filter((group) => !movedIds.has(group?.id));
  cleanOrigins(data);
  // Persist the complete archive and its close markers before touching live tabs.
  await persist(data);

  const open = selected.filter((group) => group.groupId !== undefined);
  const warnings = [];
  if (open.length) {
    try {
      const windowTabs = await chrome.tabs.query({ windowId });
      const closingIds = new Set(open.flatMap((group) => group.tabIds));
      // Keep the window (and its side panel) alive when saving its last tabs.
      if (windowTabs.length && windowTabs.every((tab) => closingIds.has(tab.id))) {
        await chrome.tabs.create({ windowId, url: 'chrome://newtab/', active: false });
      }
      for (const choice of open) {
        for (const original of choice.liveTabs) {
          let live;
          try { live = await chrome.tabs.get(original.id); } catch { continue; }
          if (live.windowId !== windowId || live.groupId !== choice.groupId ||
              (live.pendingUrl || live.url) !== (original.pendingUrl || original.url)) {
            warnings.push('Some tabs changed while saving and were left open.');
            continue;
          }
          try { await chrome.tabs.remove(live.id); }
          catch { warnings.push('Some tabs could not be closed and were left open.'); }
        }
      }
    } catch (error) {
      warnings.push(`The collection was saved, but closing its open tabs could not finish: ${error.message}`);
    }
    // Also detach surviving tabs after an early failure (e.g. creating the
    // replacement tab). Their later edits must remain eligible for archiving.
    try {
      const latest = await readTrackingState();
      const [groups, tabs] = await Promise.all([chrome.tabGroups.query({}), chrome.tabs.query({})]);
      for (const choice of open) {
        delete latest.origins[choice.groupId];
        delete latest.snapshots[choice.groupId];
        const remaining = groups.find((group) => group.id === choice.groupId);
        if (remaining) latest.snapshots[choice.groupId] = captureGroup(remaining, tabs);
        else rollbackGroups.add(choice.groupId); // Ignore queued events from the intentional close.
      }
      await persist(latest);
    } catch (error) {
      warnings.push(`The collection was saved, but its open-tab tracking could not be refreshed: ${error.message}`);
    }
  }
  return { warning: [...new Set(warnings)].join(' ') };
}

function validateRestore(group) {
  if (!Array.isArray(group?.tabs) || !group.tabs.length) throw new Error('This group has no tabs to restore. The saved copy was kept.');
  for (const tab of group.tabs) {
    try {
      if (typeof tab?.url !== 'string' || !tab.url.trim()) throw new Error();
      const url = new URL(tab.url);
      if (url.protocol === 'view-source:') {
        const source = new URL(tab.url.slice(tab.url.indexOf(':') + 1));
        if (!['http:', 'https:', 'file:'].includes(source.protocol)) throw new Error();
      } else if (url.protocol === 'about:') {
        if (!['blank', 'newtab'].includes(url.pathname)) throw new Error();
      } else if (!restorableProtocols.has(url.protocol)) throw new Error();
    } catch {
      throw new Error('This group contains an invalid tab address. The saved copy was kept.');
    }
  }
}

async function rollbackRestore(created) {
  if (created.groupId !== undefined && !created.existingGroup) rollbackGroups.add(created.groupId);
  await Promise.allSettled(created.tabIds.map(async (id) => {
    const live = await chrome.tabs.get(id);
    const original = created.tabs.get(id);
    // The user may have adopted a new tab while a later restore step failed.
    // Leave moved or navigated tabs alone instead of deleting their new work.
    if (live.windowId !== original.windowId ||
        live.groupId !== (created.groupId ?? -1) ||
        (live.pendingUrl || live.url) !== original.url) return;
    await chrome.tabs.remove(id);
  }));
  const remaining = (await chrome.tabs.query({})).filter((tab) => created.tabIds.includes(tab.id));
  if (remaining.length) {
    // Only a survivor in the restored group needs tracking resumed. Tabs the
    // user moved elsewhere must not make queued removal events archive the
    // siblings we deliberately rolled back into their existing saved source.
    if (remaining.some((tab) => tab.groupId === created.groupId)) rollbackGroups.delete(created.groupId);
    return ' Some newly opened tabs changed or could not be closed and were left open; the saved copy is still available.';
  }
  return '';
}

async function completeMergedOpenCopy(data, existing, group, created) {
  const origin = data.origins[existing.id];
  if (!origin?.mergeOnClose) return;
  validateRestore(group);
  const liveTabs = await chrome.tabs.query({ groupId: existing.id });
  const counts = new Map();
  for (const tab of liveTabs) {
    const key = TabGroupDedup.urlKey(tab.pendingUrl || tab.url);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  // A saved union can have pages absent from the original live member. Opening
  // it must make those pages available before any saved entry is consumed.
  for (const tab of group.tabs) {
    const key = TabGroupDedup.urlKey(tab.url);
    const available = counts.get(key) ?? 0;
    if (available) { counts.set(key, available - 1); continue; }
    const live = await chrome.tabs.create({ windowId: existing.windowId, url: tab.url, active: false });
    created.tabIds.push(live.id);
    created.tabs.set(live.id, { windowId: existing.windowId, url: live.pendingUrl || live.url || tab.url });
  }
  if (created.tabIds.length) {
    await chrome.tabs.group({ groupId: existing.id, tabIds: created.tabIds });
    created.groupId = existing.id;
    created.existingGroup = true;
  }
  const tabs = await chrome.tabs.query({ groupId: existing.id });
  const content = { tabs: tabs.map((tab) => ({ url: tab.pendingUrl || tab.url })) };
  if (!created.tabIds.every((id) => tabs.some((tab) => tab.id === id &&
      (tab.pendingUrl || tab.url) === created.tabs.get(id).url)) || !coversSnapshot(content, group, true)) {
    // Original tabs can change while missing tabs are being opened, too. Check
    // the full saved union before consuming its only durable copy.
    throw new Error('The restored tabs changed before the group was ready.');
  }
  const hasOtherCopy = Object.entries(data.origins).some(([id, other]) => Number(id) !== existing.id &&
    other.sessionId === sessionId && !other.closing && other.collectionId === origin.collectionId && other.groupId === origin.groupId);
  // Once the sole linked live group contains the full union, ordinary tab edits
  // should again replace its archive rather than retaining deliberately removed pages.
  if (!hasOtherCopy) delete origin.mergeOnClose;
}

async function createRestoredGroup(group, windowId, created) {
  validateRestore(group);
  await requireWindow(windowId);
  for (const tab of group.tabs) {
    const live = await chrome.tabs.create({ windowId, url: tab.url, active: false });
    created.tabIds.push(live.id);
    created.tabs.set(live.id, { windowId, url: live.pendingUrl || live.url || tab.url, title: typeof tab.title === 'string' ? tab.title : '' });
  }
  created.groupId = await chrome.tabs.group({ tabIds: created.tabIds, createProperties: { windowId } });
  const content = groupContent(group);
  await chrome.tabGroups.update(created.groupId, {
    title: content.title, color: content.color, collapsed: content.collapsed
  });
  const liveTabs = await chrome.tabs.query({ groupId: created.groupId });
  if (liveTabs.length !== created.tabIds.length || !created.tabIds.every((id) => liveTabs.some((tab) => tab.id === id)) ||
      liveTabs.some((tab) => tab.windowId !== windowId ||
        TabGroupDedup.urlKey(tab.pendingUrl || tab.url) !== TabGroupDedup.urlKey(created.tabs.get(tab.id)?.url))) {
    throw new Error('The restored tabs changed before the group was ready.');
  }
  return preserveDedupBasis({
    ...content, sessionId, windowId,
    tabs: liveTabs.sort((a, b) => a.index - b.index).map((tab) => {
      const source = created.tabs.get(tab.id);
      return { ...tabSnapshot(tab, source), title: tab.title || source.title || source.url };
    })
  }, group);
}

async function findOpenCopy(data, collectionId, groupId) {
  const groups = await chrome.tabGroups.query({});
  for (const [id, origin] of Object.entries(data.origins)) {
    if (origin?.sessionId === sessionId && !origin.closing && origin.collectionId === collectionId && origin.groupId === groupId) {
      const live = groups.find((group) => group.id === Number(id));
      if (live) return live;
    }
  }
  return null;
}

async function restoreEntry({ windowId, groupId, collectionId = null }, keepInCollection = false) {
  const data = await readTrackingState();
  const collection = collectionId === null ? null : data.collections.find((item) => item?.id === collectionId);
  const source = collectionId === null ? data.savedGroups : collection?.groups;
  const group = Array.isArray(source) ? source.find((item) => item?.id === groupId) : null;
  if (!group) throw new Error('This saved group no longer exists.');
  const existing = collectionId === null ? null : await findOpenCopy(data, collectionId, groupId);
  const created = { tabIds: [], tabs: new Map() };
  try {
    if (existing) {
      await completeMergedOpenCopy(data, existing, group, created);
      const tabs = await chrome.tabs.query({ groupId: existing.id });
      if (!tabs.length) throw new Error('The open copy is closing. Try again.');
      // Commit all live tabs along with consuming the saved source. Depending on
      // queued onCreated events leaves a crash window after completing a union.
      data.snapshots[existing.id] = captureGroup(existing, tabs, data.snapshots[existing.id]);
      await chrome.windows.update(existing.windowId, { focused: true });
      await chrome.tabGroups.update(existing.id, { collapsed: false });
      await chrome.tabs.update(tabs[0].id, { active: true });
      if (keepInCollection) {
        await persist(data);
        return { reused: true, groupId: existing.id };
      }
    } else {
      const snapshot = await createRestoredGroup(group, windowId, created);
      data.snapshots[created.groupId] = snapshot;
    }
    if (keepInCollection) {
      data.origins[created.groupId] = { collectionId, groupId, sessionId };
    } else if (collection) {
      collection.groups = collection.groups.filter((item) => item?.id !== groupId);
      if (!collection.groups.length) data.collections = data.collections.filter((item) => item !== collection);
      cleanOrigins(data);
    } else {
      data.savedGroups = data.savedGroups.filter((item) => item?.id !== groupId);
    }
    await persist(data);
    return { groupId: existing?.id ?? created.groupId };
  } catch (error) {
    const cleanup = created.tabIds.length ? await rollbackRestore(created).catch(() => ' Some newly opened tabs may remain open.') : '';
    throw new Error(`Unable to restore this group: ${error.message}${cleanup}`);
  }
}

async function handleCommand(message) {
  switch (message.action) {
    case 'getState': {
      const data = await readState();
      return {
        warning: initializationError ? `Automatic archiving is paused: ${initializationError} Saved entries are still available.` :
          [trackingError ? `Automatic saving could not finish: ${trackingError} Recovery will retry automatically. Previously saved data is still available.` : '', recoveryError].filter(Boolean).join(' '),
        savedGroups: data.savedGroups.filter(isRecord).map(groupView),
        collections: data.collections.filter(isRecord).map((collection) => ({
          id: collection.id, title: typeof collection.title === 'string' ? collection.title : 'Unnamed collection',
          groups: (Array.isArray(collection.groups) ? collection.groups : []).filter(isRecord).map(groupView)
        }))
      };
    }
    case 'getChoices': return collectionChoices(await readState(), message.windowId, message.collectionId);
    case 'saveCollection': return saveCollection(message);
    case 'restoreGroup': return restoreEntry(message);
    case 'openCollectionGroup': return restoreEntry(message, true);
    case 'restoreCollection': {
      const data = await readState();
      const collection = data.collections.find((item) => item?.id === message.collectionId);
      if (!Array.isArray(collection?.groups) || !collection.groups.length) throw new Error('This collection has no groups to restore.');
      let completed = 0;
      for (const group of collection.groups) {
        try { await restoreEntry({ ...message, groupId: group.id }); completed++; }
        catch (error) { throw new Error(`${completed} group(s) restored. Remaining saved groups were kept. ${error.message}`); }
      }
      return;
    }
    case 'deleteSavedGroup':
    case 'deleteCollection':
    case 'deleteCollectionGroup': {
      const data = await readState();
      if (message.action === 'deleteSavedGroup') data.savedGroups = data.savedGroups.filter((group) => group?.id !== message.groupId);
      else if (message.action === 'deleteCollection') data.collections = data.collections.filter((collection) => collection?.id !== message.collectionId);
      else {
        const collection = data.collections.find((item) => item?.id === message.collectionId);
        if (Array.isArray(collection?.groups)) {
          collection.groups = collection.groups.filter((group) => group?.id !== message.groupId);
          if (!collection.groups.length) data.collections = data.collections.filter((item) => item !== collection);
        }
      }
      cleanOrigins(data);
      await persist(data);
      return;
    }
    default: throw new Error('Unknown archive command.');
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== 'tab-archive' || sender.id !== chrome.runtime.id) return false;
  const archiveOnly = ['getState', 'deleteSavedGroup', 'deleteCollection', 'deleteCollectionGroup'].includes(message.action);
  enqueue(() => handleCommand(message), archiveOnly).then(
    (result) => sendResponse({ ok: true, result }),
    (error) => sendResponse({ ok: false, error: error.message })
  );
  return true;
});

function requireArchiveAPIs() {
  // Some Chromium-based browsers expose only part of Chrome's extension API.
  // Keep the message listener alive so the panel receives an actionable error.
  const methods = [
    [chrome.storage?.local, ['get', 'set']],
    [chrome.storage?.session, ['get', 'set']],
    [chrome.tabGroups, ['query', 'get', 'update']],
    [chrome.tabs, ['query', 'get', 'create', 'remove', 'group', 'update']],
    [chrome.windows, ['get', 'update']]
  ];
  const requiredEvents = [
    chrome.tabGroups?.onCreated, chrome.tabGroups?.onUpdated, chrome.tabGroups?.onRemoved,
    chrome.tabs?.onCreated, chrome.tabs?.onUpdated, chrome.tabs?.onRemoved,
    chrome.tabs?.onMoved, chrome.tabs?.onAttached, chrome.tabs?.onDetached,
    chrome.windows?.onRemoved
  ];
  if (methods.some(([api, names]) => names.some((name) => typeof api?.[name] !== 'function')) ||
      requiredEvents.some((event) => typeof event?.addListener !== 'function')) {
    throw new Error('This browser does not provide the tab-group and storage APIs the archive needs. Update to Chrome 114 or newer, or a compatible browser, then reload the extension. Your saved archive has not been changed.');
  }
}

function listen(event, listener) {
  if (typeof event?.addListener === 'function') event.addListener(listener);
}

async function configurePanel() {
  try {
    await chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true });
  } catch (error) {
    console.error('Side panel:', error);
  }
}

function startArchive() {
  configurePanel();
  configureRecovery();
  enqueueTracking(() => retryCapture(snapshotActiveGroups));
}
listen(chrome.runtime.onInstalled, startArchive);
listen(chrome.runtime.onStartup, startArchive);
listen(chrome.tabGroups?.onCreated, (group) => enqueueTracking(() => recordGroup(group)));
listen(chrome.tabGroups?.onUpdated, (group) => enqueueTracking(() => recordGroup(group)));
listen(chrome.tabGroups?.onMoved, () => enqueueTracking(() => retryCapture(snapshotActiveGroups)));
listen(chrome.tabGroups?.onRemoved, (group) => {
  removedGroups.add(group.id);
  enqueueTracking(() => archiveRemovedGroup(group)).catch(() => {
    // Initialization can fail before archiveRemovedGroup reaches its finally.
    // The next event must still be able to reconcile the persisted snapshot.
    removedGroups.delete(group.id);
  });
});
listen(chrome.tabs?.onCreated, (tab) => enqueueTracking(() => recordTab(tab)));
listen(chrome.tabs?.onUpdated, (id, changes, tab) => {
  if (['url', 'pendingUrl', 'title', 'groupId', 'status'].some((key) => key in changes)) {
    enqueueTracking(() => recordTab(tab, Object.hasOwn(changes, 'groupId')));
  }
});
listen(chrome.tabs?.onMoved, (tabId, info) => enqueueTracking(() => recordMove(tabId, info)));
listen(chrome.tabs?.onAttached, () => enqueueTracking(() => retryCapture(snapshotActiveGroups)));
listen(chrome.tabs?.onDetached, () => scheduleRemovalRefresh());
listen(chrome.tabs?.onReplaced, (addedId, removedId) => enqueueTracking(() => retryCapture(async () => {
  const data = await readTrackingState();
  for (const snapshot of Object.values(data.snapshots)) {
    const entry = snapshot?.tabs?.find((tab) => tab.id === removedId);
    if (entry) entry.id = addedId;
  }
  await persist(data);
  await snapshotActiveGroups();
})));
function scheduleRemovalRefresh() {
  clearTimeout(removalRefreshTimer);
  const generation = ++removalGeneration;
  removalRefreshTimer = setTimeout(() => {
    const settle = async () => {
      if (generation === removalGeneration) await snapshotActiveGroups(generation);
    };
    enqueueTracking(settle).catch(() => enqueueTracking(settle)).finally(() => {
      // A failed query/write (or initialization) must not preserve individually
      // closed tabs forever. Keep newer removals protected until their timer.
      if (generation === removalGeneration) removingTabs.clear();
    }).catch(() => {}); // enqueue already reports the failure.
  }, 250);
}
listen(chrome.tabs?.onRemoved, (tabId, info) => {
  removingTabs.add(tabId);
  if (info.isWindowClosing) closingWindows.add(info.windowId);
  scheduleRemovalRefresh();
});
listen(chrome.windows?.onRemoved, (windowId) => {
  enqueueTracking(() => retryCapture(snapshotActiveGroups)).finally(() => closingWindows.delete(windowId)).catch(() => {});
});
async function configureRecovery() {
  try {
    if (!chrome.alarms?.get || !chrome.alarms?.create || !chrome.alarms?.onAlarm?.addListener) {
      throw new Error('This browser does not provide periodic autosave recovery. Tab changes still trigger saving.');
    }
    const alarm = await chrome.alarms.get(recoveryAlarm);
    if (!alarm || alarm.periodInMinutes !== 1) await chrome.alarms.create(recoveryAlarm, { periodInMinutes: 1 });
    recoveryError = '';
  } catch (error) {
    recoveryError = `Periodic autosave recovery is unavailable: ${error.message}`;
    console.error('Autosave recovery:', error);
  }
}
listen(chrome.alarms?.onAlarm, (alarm) => {
  if (alarm.name !== recoveryAlarm) return;
  enqueueTracking(() => retryCapture(snapshotActiveGroups));
});
// MV3 workers can restart without onStartup/onInstalled firing.
configurePanel();
configureRecovery();
enqueue(() => {});
