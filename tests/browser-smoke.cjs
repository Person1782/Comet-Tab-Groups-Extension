const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, rm } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { chromium, expect } = require('playwright/test');

// This runs the shipped extension in a disposable browser profile. It never
// attaches to the user's browser or reads their tabs or extension storage.
test('shipped extension in a real Chromium browser', { timeout: 90000 }, async (t) => {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'tab-archive-smoke-'));
  const extension = path.resolve(__dirname, '..');
  const server = http.createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html');
    response.end(`<title>Fixture ${request.url}</title><p>Archive test page</p>`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  let context;
  let sidebar;
  let worker;
  const pageErrors = [];
  const launch = async () => {
    context = await chromium.launchPersistentContext(profile, {
      ...(process.env.TAB_ARCHIVE_BROWSER_EXECUTABLE
        ? { executablePath: process.env.TAB_ARCHIVE_BROWSER_EXECUTABLE }
        : { channel: 'chromium' }),
      headless: true,
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`]
    });
    worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    sidebar = await context.newPage();
    sidebar.on('pageerror', (error) => pageErrors.push(error.message));
    await sidebar.goto(`chrome-extension://${worker.url().split('/')[2]}/sidebar.html`);
    await expect(sidebar.locator('#saved-groups')).toHaveAttribute('aria-busy', 'false');
  };
  const command = async (action, args = {}) => {
    const reply = await sidebar.evaluate((message) => chrome.runtime.sendMessage(message), {
      type: 'tab-archive', action, ...args
    });
    assert.equal(reply.ok, true, reply.error);
    return reply.result;
  };
  const makeGroup = (urls, title = 'Research') => sidebar.evaluate(async ({ urls, title }) => {
    const windowId = (await chrome.windows.getCurrent()).id;
    const tabs = [];
    for (const url of urls) tabs.push(await chrome.tabs.create({ windowId, url, active: false }));
    const id = await chrome.tabs.group({ tabIds: tabs.map((tab) => tab.id), createProperties: { windowId } });
    await chrome.tabGroups.update(id, { title, color: 'blue' });
    return { id, tabIds: tabs.map((tab) => tab.id), windowId };
  }, { urls, title });
  const local = () => sidebar.evaluate(() => chrome.storage.local.get(null));
  const waitFor = async (read, predicate, message) => {
    await expect.poll(async () => predicate(await read()), { message, timeout: 15000 }).toBe(true);
  };
  try {
    await launch();
    await t.test('loads the sidebar, service worker, storage and periodic recovery', async () => {
      assert.equal((await command('getState')).warning, '');
      const alarm = await sidebar.evaluate(() => chrome.alarms.get('tab-archive-autosave'));
      assert.equal(alarm.periodInMinutes, 1);
      await expect(sidebar.getByRole('heading', { name: 'Saved tabs' })).toBeVisible();
    });
    await t.test('saving near-duplicate live groups through the UI keeps their union in one entry', async () => {
      await makeGroup([0, 1, 2, 3, 4].map((i) => `${base}/research/${i}`));
      await makeGroup([0, 1, 2, 3, 5].map((i) => `${base}/research/${i}`));
      await sidebar.getByRole('button', { name: 'New collection', exact: true }).click();
      await expect(sidebar.locator('[name="collection-group"]')).toHaveCount(2);
      await sidebar.locator('#collection-name').fill('Project');
      for (const checkbox of await sidebar.locator('[name="collection-group"]').all()) await checkbox.check();
      await sidebar.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(sidebar.locator('#collection-dialog')).not.toBeVisible();
      const state = await command('getState');
      assert.equal(state.collections.length, 1);
      assert.equal(state.collections[0].groups.length, 1);
      assert.equal(state.collections[0].groups[0].tabs.length, 6);
      assert.equal((await sidebar.evaluate(() => chrome.tabGroups.query({}))).length, 0);
    });
    await t.test('opening, editing and closing a collection group autosaves its latest content', async () => {
      const collection = (await command('getState')).collections[0];
      const windowId = await sidebar.evaluate(async () => (await chrome.windows.getCurrent()).id);
      const opened = await command('openCollectionGroup', { collectionId: collection.id, groupId: collection.groups[0].id, windowId });
      const tabs = await sidebar.evaluate((groupId) => chrome.tabs.query({ groupId }), opened.groupId);
      assert.equal(tabs.length, 6);
      await sidebar.evaluate(async ({ id, groupId, url }) => {
        await chrome.tabs.update(id, { url });
        await chrome.tabGroups.update(groupId, { title: 'Updated research', color: 'purple', collapsed: true });
      }, { id: tabs[0].id, groupId: opened.groupId, url: `${base}/edited` });
      await waitFor(local, (data) => data.savedTabCollections[0].groups[0].tabs.some((tab) => tab.url === `${base}/edited`), 'live collection edits persist automatically');
      await sidebar.evaluate((ids) => chrome.tabs.remove(ids), tabs.map((tab) => tab.id));
      await waitFor(local, (data) => Object.keys(data.tabGroupSnapshots).length === 0, 'closed collection group is fully reconciled');
      const state = await command('getState');
      assert.equal(state.savedGroups.length, 0);
      assert.equal(state.collections[0].groups[0].title, 'Updated research');
    });
    await t.test('automatically archived near-duplicates restore as one group without losing either unique page', async () => {
      for (const last of [4, 5]) {
        const made = await makeGroup([0, 1, 2, 3, last].map((i) => `${base}/saved/${i}`), 'Saved research');
        await waitFor(local, (data) => data.tabGroupSnapshots[made.id]?.tabs.length === 5, 'active group snapshot saved before closure');
        await sidebar.evaluate((ids) => chrome.tabs.remove(ids), made.tabIds);
        await waitFor(local, (data) => !data.tabGroupSnapshots[made.id] && data.savedTabGroups?.length === 1, 'group automatically archived');
      }
      const state = await command('getState');
      assert.equal(state.savedGroups.length, 1);
      assert.equal(state.savedGroups[0].tabs.length, 6);
      await sidebar.locator('#saved-groups').getByRole('button', { name: 'Restore', exact: true }).click();
      await waitFor(local, (data) => data.savedTabGroups.length === 0, 'restored archive consumed only after success');
      const groups = await sidebar.evaluate(() => chrome.tabGroups.query({}));
      assert.equal(groups.length, 1);
      // The restore can finish while background tabs are still committing their URLs.
      await expect.poll(async () => {
        const tabs = await sidebar.evaluate((groupId) => chrome.tabs.query({ groupId }), groups[0].id);
        return tabs.map((tab) => tab.url).sort();
      }, { timeout: 15000 }).toEqual([0, 1, 2, 3, 4, 5].map((i) => `${base}/saved/${i}`));
    });
    await t.test('a real browser restart retains autosaved tabs and existing collections', async () => {
      const expected = [0, 1, 2].map((i) => `${base}/restart/${i}`);
      const made = await makeGroup(expected, 'Restart recovery');
      await waitFor(local, (data) => data.tabGroupSnapshots[made.id]?.tabs.length === 3, 'restart fixture reaches durable storage');
      await context.close();
      await launch();
      const data = await local();
      const durable = [...Object.values(data.tabGroupSnapshots), ...data.savedTabGroups,
        ...data.savedTabCollections.flatMap((collection) => collection.groups)];
      const urls = new Set(durable.flatMap((group) => group.tabs.map((tab) => tab.url)));
      assert.ok(expected.every((url) => urls.has(url)), 'every autosaved tab survives browser process restart');
      assert.equal(data.savedTabCollections[0].title, 'Project');
      assert.equal((await command('getState')).warning, '');
    });
    await t.test('an abrupt isolated browser crash recovers the last committed automatic snapshot', async () => {
      const expected = [0, 1, 2, 3].map((i) => `${base}/crash/${i}`);
      const made = await makeGroup(expected, 'Crash recovery');
      await waitFor(local, (data) => data.tabGroupSnapshots[made.id]?.tabs.length === 4, 'crash fixture reaches durable storage');
      const cdp = await context.newCDPSession(sidebar);
      const crashed = context.waitForEvent('close', { timeout: 10000 });
      await cdp.send('Browser.crash').catch(() => {});
      await crashed;
      await context.close().catch(() => {});
      await launch();
      const data = await local();
      const durable = [...Object.values(data.tabGroupSnapshots), ...data.savedTabGroups,
        ...data.savedTabCollections.flatMap((collection) => collection.groups)];
      assert.ok(durable.some((group) => expected.every((url) => group.tabs.some((tab) => tab.url === url))),
        'last committed group survives an abrupt process crash without close events');
      assert.equal((await command('getState')).warning, '');
    });
    await t.test('real tab exchanges archive each page only in its final group', async () => {
      const urlsA = [0, 1, 2].map((i) => `${base}/swap/a/${i}`);
      const urlsB = [0, 1, 2].map((i) => `${base}/swap/b/${i}`);
      const a = await makeGroup(urlsA, 'Swap A');
      const b = await makeGroup(urlsB, 'Swap B');
      await waitFor(local, (data) => data.tabGroupSnapshots[a.id]?.tabs.length === 3 &&
        data.tabGroupSnapshots[b.id]?.tabs.length === 3, 'both pre-swap groups reach storage');
      await sidebar.evaluate(async ({ a, b }) => {
        await chrome.tabs.group({ groupId: b.id, tabIds: [a.tabIds[0]] });
        await chrome.tabs.group({ groupId: a.id, tabIds: [b.tabIds[0]] });
        await chrome.tabs.remove([...a.tabIds, ...b.tabIds]);
      }, { a, b });
      await waitFor(local, (data) => !data.tabGroupSnapshots[a.id] && !data.tabGroupSnapshots[b.id], 'exchanged groups finish archiving');
      const archived = (await command('getState')).savedGroups.filter((group) => group.tabs.some((tab) => tab.url.includes('/swap/')));
      assert.equal(archived.length, 2);
      const byTitle = new Map(archived.map((group) => [group.title, group.tabs.map((tab) => tab.url).sort()]));
      assert.deepEqual(byTitle.get('Swap A'), [urlsB[0], ...urlsA.slice(1)].sort());
      assert.deepEqual(byTitle.get('Swap B'), [urlsA[0], ...urlsB.slice(1)].sort());
    });
    await t.test('navigation during real restore setup preserves the saved address and the adopted tab', async () => {
      const original = `${base}/restore-race/original`;
      const adopted = `${base}/restore-race/adopted`;
      await sidebar.evaluate(async (url) => {
        const data = await chrome.storage.local.get('savedTabGroups');
        await chrome.storage.local.set({ savedTabGroups: [...data.savedTabGroups, {
          id: 'restore-navigation-race', title: 'Restore race', color: 'blue', collapsed: false,
          tabs: [{ title: 'Original', url }, { title: 'Second', url: `${url}/second` }]
        }] });
      }, original);
      await worker.evaluate((url) => {
        const group = chrome.tabs.group;
        globalThis.restoreRaceOriginalGroup = group;
        chrome.tabs.group = async (options) => {
          const id = await group(options);
          await chrome.tabs.update(options.tabIds[0], { url });
          return id;
        };
      }, adopted);
      try {
        const reply = await sidebar.evaluate(async () => chrome.runtime.sendMessage({
          type: 'tab-archive', action: 'restoreGroup', groupId: 'restore-navigation-race',
          windowId: (await chrome.windows.getCurrent()).id
        }));
        assert.equal(reply.ok, false);
        assert.match(reply.error, /changed/);
      } finally {
        await worker.evaluate(() => {
          chrome.tabs.group = globalThis.restoreRaceOriginalGroup;
          delete globalThis.restoreRaceOriginalGroup;
        });
      }
      const state = await command('getState');
      assert.equal(state.savedGroups.find((group) => group.id === 'restore-navigation-race').tabs[0].url, original);
      const live = await sidebar.evaluate(() => chrome.tabs.query({}));
      assert.ok(live.some((tab) => (tab.pendingUrl || tab.url) === adopted), 'the user navigation survives restore cleanup');
    });
    assert.deepEqual(pageErrors, []);
  } finally {
    await context?.close().catch(() => {});
    await new Promise((resolve) => server.close(resolve));
    await rm(profile, { recursive: true, force: true });
  }
});
