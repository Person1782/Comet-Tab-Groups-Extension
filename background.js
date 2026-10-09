const snapshotsKey = 'tabGroupSnapshots';
const savedGroupsKey = 'savedTabGroups';
const collectionsKey = 'savedTabCollections';
const collectionOriginsKey = 'activeCollectionGroups';
let eventQueue = Promise.resolve();
let removalRefreshTimer;

function enqueue(operation) {
  eventQueue = eventQueue.then(operation).catch((error) => {
    console.error('Unable to save tab groups:', error);
  });
  return eventQueue;
}

async function snapshotActiveGroups() {
  const [groups, tabs, stored] = await Promise.all([
    chrome.tabGroups.query({}),
    chrome.tabs.query({}),
    chrome.storage.local.get(snapshotsKey)
  ]);
  const snapshots = stored[snapshotsKey] ?? {};

  for (const group of groups) {
    const groupTabs = tabs
      .filter((tab) => tab.groupId === group.id && tab.url)
      .sort((first, second) => first.index - second.index)
      .map((tab) => ({ title: tab.title || tab.url, url: tab.url }));

    snapshots[group.id] = {
      title: group.title || 'Unnamed group',
      color: group.color,
      collapsed: group.collapsed,
      tabs: groupTabs
    };
  }

  await chrome.storage.local.set({ [snapshotsKey]: snapshots });
}

async function archiveRemovedGroup(groupId) {
  const stored = await chrome.storage.local.get([snapshotsKey, savedGroupsKey, collectionsKey, collectionOriginsKey]);
  const snapshots = stored[snapshotsKey] ?? {};
  const snapshot = snapshots[groupId];
  const collections = stored[collectionsKey] ?? [];
  const origins = stored[collectionOriginsKey] ?? {};
  const origin = origins[groupId];
  const collectionGroups = collections.flatMap((collection) => collection.groups);
  const isSavedInCollection = collectionGroups.some((group) => group.sourceGroupId === groupId);

  if (origin && snapshot?.tabs.length) {
    const collection = collections.find((item) => item.id === origin.collectionId);
    const savedGroup = collection?.groups.find((group) => group.id === origin.groupId);
    if (savedGroup) {
      Object.assign(savedGroup, {
        title: snapshot.title,
        color: snapshot.color,
        collapsed: snapshot.collapsed,
        tabs: snapshot.tabs
      });
      await chrome.storage.local.set({ [collectionsKey]: collections });
    }
  } else if (!origin && snapshot?.tabs.length && !isSavedInCollection) {
    const savedGroups = stored[savedGroupsKey] ?? [];
    savedGroups.unshift({
      id: `${Date.now()}-${groupId}`,
      title: snapshot.title,
      color: snapshot.color,
      collapsed: snapshot.collapsed,
      tabs: snapshot.tabs,
      savedAt: Date.now()
    });
    await chrome.storage.local.set({ [savedGroupsKey]: savedGroups });
  }

  delete origins[groupId];
  delete snapshots[groupId];
  await chrome.storage.local.set({
    [snapshotsKey]: snapshots,
    [collectionOriginsKey]: origins
  });
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  enqueue(snapshotActiveGroups);
});

chrome.runtime.onStartup.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  enqueue(snapshotActiveGroups);
});

chrome.tabGroups.onCreated.addListener(() => enqueue(snapshotActiveGroups));
chrome.tabGroups.onUpdated.addListener(() => enqueue(snapshotActiveGroups));
chrome.tabGroups.onRemoved.addListener((group) => {
  enqueue(() => archiveRemovedGroup(group.id));
});
chrome.tabs.onCreated.addListener(() => enqueue(snapshotActiveGroups));
chrome.tabs.onUpdated.addListener(() => enqueue(snapshotActiveGroups));
chrome.tabs.onRemoved.addListener(() => {
  clearTimeout(removalRefreshTimer);
  removalRefreshTimer = setTimeout(() => enqueue(snapshotActiveGroups), 200);
});
