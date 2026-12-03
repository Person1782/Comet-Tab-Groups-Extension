const assert = require('node:assert/strict');
const { expect } = require('playwright/test');

// Independent of the training corpus. These are open browser tabs, backed
// by offline fixture responses, with groups created through the real UI path.
module.exports = async function checkPurposes({ worker, openPanel, addTab, memberships }) {
  const panel = await openPanel();
  const windowId = await panel.evaluate(async () => (await chrome.windows.getCurrent()).id);
  const sort = panel.getByRole('button', { name: 'Sort all tabs' });
  await expect(sort).toBeEnabled();
  const page = (url, title, html) => addTab(windowId, 'fixture', title, url, html);

  const anchor = await page('https://lu.ma/harbor-sprint', 'Harbor Hackathon');
  const target = await worker.evaluate(async (id) => {
    const groupId = await chrome.tabs.group({ tabIds: [id] });
    await chrome.tabGroups.update(groupId, { title: 'Hacks', color: 'blue' });
    return groupId;
  }, anchor);
  const registrations = [
    await page('https://campusforge.devpost.com/rules', 'Eligibility and judging'),
    await page('https://lu.ma/bayside', 'Bayside Hacks | Luma'),
    await page('https://events.example.test/weekend', 'Saturday registration',
      '<main><h1>Foundry build weekend</h1><p>At this hackathon, form a team, build a prototype, and submit your demo to the judges.</p></main>')
  ];
  // Previously ungrouped event pages should be eligible for an explicit
  // retry, including on an independent domain with only a one-word title.
  const retryEvents = [
    await page('https://luma.com/design-sprint', 'ITCHATHON - Solve actual problems | Sponsored by Base44 · Luma'),
    await page('https://luma.com/physical-ai', 'Physical AI Hack · Luma'),
    await page('https://www.eventbrite.com/e/civic-innovation-weekend-tickets-1776', '1776 Labs at Stanford | Civic Innovation Weekend Tickets',
      '<main>Meet your teammates, build a civic technology prototype together and pitch to judges at the end of the weekend.</main>'),
    await page('https://luma.com/beacon', 'Beacon Hacks · Luma'),
    await page('https://luma.com/sales-copilot', 'AI Hackathon: Sales Copilot AI · Luma'),
    await page('https://www.cruzhacks.com/', 'CruzHacks'),
    await page('https://luma.com/milpitas', 'Milpitas CyberHacks · Luma')
  ];
  await worker.evaluate(async ({ids, target}) => {
    await chrome.tabs.group({tabIds:ids, groupId:target});
    await chrome.tabs.ungroup(ids);
  }, {ids:retryEvents, target});
  await expect.poll(() => worker.evaluate(async () =>
    (await chrome.storage.local.get('projectSortExcludedPages')).projectSortExcludedPages?.length)).toBe(retryEvents.length);
  const others = [
    await page('https://lu.ma/writers-circle', 'Meet the visiting novelist',
      '<main>Read the novel in advance and join the bookstore for an author discussion.</main>'),
    await page('https://study.example.test/desk', 'Life hacks for a tidy desk')
  ];
  const clothes = [
    await page('https://www.amazon.com/dp/B011111111', 'Merino wool sweater'),
    await page('https://www.amazon.com/dp/B022222222', 'Linen trousers with pockets')
  ];
  const housewares = [
    await page('https://www.amazon.com/dp/B033333333', 'Stainless steel saucepan'),
    await page('https://www.amazon.com/dp/B044444444', 'Stoneware kettle')
  ];

  await sort.click();
  const events = [...registrations, ...retryEvents];
  await expect.poll(async () => (await memberships(events)).map((g) => g.id),
    { timeout: 35000, message: 'New and previously ungrouped events join the existing Hacks group' }).toEqual(events.map(() => target));
  await expect(sort).toBeEnabled();
  assert.ok((await memberships(others)).every((g) => g.id !== target));
  const shopping = await memberships([...clothes, ...housewares]);
  assert.deepEqual(shopping.map((g) => g.name), ['Shopping · Clothing', 'Shopping · Clothing', 'Shopping · Home', 'Shopping · Home']);
  assert.ok(shopping[0].id !== shopping[2].id);

  const documentTab = await page('https://docs.google.com/document/d/fixture/edit', 'Untitled document',
    '<div role="toolbar">Editing controls</div><aside><div role="tree"><div role="treeitem" aria-label="The Protestant Reformation"></div>' +
    '<div role="treeitem">Religion in early modern Europe</div></div></aside><canvas></canvas>');
  const outline = await worker.evaluate(async (id) =>
    LocalPageContent.create({api: chrome}).read(await chrome.tabs.get(id)), documentTab);
  assert.match(outline, /Protestant Reformation/);
  assert.match(outline, /early modern Europe/);
  assert.doesNotMatch(outline, /Editing controls/);
};
