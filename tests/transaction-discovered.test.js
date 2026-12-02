const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness } = require('./chrome-harness');

function durableOrLiveURLs(harness) {
  return [
    ...(harness.local.savedTabGroups ?? []).flatMap((group) => group.tabs),
    ...(harness.local.savedTabCollections ?? []).flatMap((collection) => collection.groups.flatMap((group) => group.tabs)),
    ...Object.values(harness.local.tabGroupSnapshots ?? {}).flatMap((group) => group.tabs),
    ...harness.liveTabs.values()
  ].map((tab) => tab.url);
}

test('a newly restored tab navigating during group creation cannot consume its only saved URL', async () => {
  const source = { id: 'source', title: 'Work', color: 'blue', collapsed: false, tabs: [
    { title: 'Original one', url: 'https://transactions.invalid/original-one' },
    { title: 'Original two', url: 'https://transactions.invalid/original-two' }
  ] };
  const harness = await createHarness({ storage: { savedTabGroups: [source] } }).start();
  const originalGroup = harness.chrome.tabs.group;
  harness.chrome.tabs.group = async (options) => {
    const id = await originalGroup(options);
    await harness.chrome.tabs.update(options.tabIds[0], { url: 'https://transactions.invalid/user-navigation' });
    return id;
  };
  await harness.command('restoreGroup', { groupId: 'source', windowId: 1 });
  assert.ok(durableOrLiveURLs(harness).includes(source.tabs[0].url), 'the original saved URL remains recoverable');
  assert.ok([...harness.liveTabs.values()].some((tab) => tab.url === 'https://transactions.invalid/user-navigation'),
    'the user navigation is left open during rollback');
});
