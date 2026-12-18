// Compare actual tab group memberships from an offline, disposable browser.
// Supply TabCrew mixed/final_test.jsonl and the unpacked extension to evaluate.
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {chromium, expect} = require('playwright/test');

// Some public Mozilla fixtures contain a hostname and path without a scheme.
function fixtureURL(value) {
  return URL.canParse(value) ? new URL(value) : new URL('https://' + value);
}

async function evaluate(dataset, extension, count = 10, offset = 0) {
  const rows = (await fs.readFile(dataset, 'utf8')).trim().split('\n').map(JSON.parse);
  const hash = row => createHash('sha256').update(row.id).digest('hex');
  const mixed = process.env.TAB_ARCHIVE_MIXED === '1';
  const shuffled = process.env.TAB_ARCHIVE_SHUFFLE === '1';
  const split = path.basename(dataset, '.jsonl');
  const eligible = rows.filter(row => row.split === split &&
    (mixed || row.locale === 'en' && row.tab_count <= 16)).sort((a,b) => hash(a).localeCompare(hash(b)));
  const original = new Set(mixed && split === 'final_test' ? eligible.filter(row => row.locale === 'en' &&
    row.tab_count <= 16).slice(0,10).map(row => row.id) : []);
  const selected = eligible.filter(row => !original.has(row.id)).slice(offset, offset + count);
  if (selected.length !== count) throw Error('Insufficient eligible sessions');
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'tabcrew-browser-'));
  const executablePath = process.env.TAB_ARCHIVE_BROWSER_EXECUTABLE;
  const directory = path.resolve(extension);
  const counts = {correct:0, wrong:0, missed:0};
  let browser, used = 0, exact = 0;
  const details = [];

  try {
    browser = await chromium.launchPersistentContext(profile, {channel:'chromium', executablePath, headless:true,
      args:['--disable-background-networking', '--disable-extensions-except=' + directory, '--load-extension=' + directory]});
    const worker = browser.serviceWorkers()[0] || await browser.waitForEvent('serviceworker');
    const panel = await browser.newPage();
    await panel.goto(new URL('sidebar.html',worker.url()).href);
    const fixtures = new Map();
    await browser.route(/^https?:/, route => {
      const title = fixtures.get(route.request().url());
      return title ? route.fulfill({contentType:'text/html',body:'<title>' +
        title.replaceAll('&','&amp;').replaceAll('<','&lt;') + '</title>'}) : route.abort();
    });
    await browser.setOffline(true);
    for (const row of selected) {
      // Only URL and title reach the sorter. Task IDs stay in this evaluator.
      if (shuffled) {
        const order = tab => createHash('sha256').update(row.id + '/' + tab.ref).digest('hex');
        row.tabs.sort((a,b) => order(a).localeCompare(order(b)));
      }
      const pages = [];
      const oldIds = await worker.evaluate(async () => (await chrome.tabs.query({})).map(tab => tab.id));
      for (const tab of row.tabs) {
        const url = fixtureURL(tab.url);
        fixtures.set(url.href.split('#')[0],tab.title);
        const page = await browser.newPage();
        await page.goto(url.href);
        pages.push(page);
      }
      const ids = await worker.evaluate(async old => (await chrome.tabs.query({}))
        .filter(tab => !old.includes(tab.id)).sort((a,b) => a.index-b.index).map(tab => ({id:tab.id,url:tab.url})),oldIds);
      if (ids.length !== row.tabs.length || ids.some((tab,i) => tab.url !== fixtureURL(row.tabs[i].url).href)) {
        throw Error('Could not associate fixture pages with browser tab IDs');
      }
      const initial = await worker.evaluate(() => globalThis.LocalTabCrew?.stats.completed || 0);
      const before = {...counts};
      const button = panel.getByRole('button', {name:'Sort tabs'});
      await button.click();
      await expect(button).toBeEnabled({timeout:Number(process.env.TAB_ARCHIVE_SORT_TIMEOUT_MS || 120000)});
      const report = await panel.locator('#sort-feedback').innerText();
      if (/could not finish|reconnect|unknown command/i.test(report)) throw Error(report);
      const groups = new Map(await worker.evaluate(async () => (await chrome.tabs.query({})).map(t => [t.id,t.groupId])));
      const membership = ids.map(tab => groups.get(tab.id));
      if (membership.some(id => !Number.isInteger(id))) throw Error('Incomplete browser memberships');
      const truth = row.reference.assignments;
      for (let i=0; i<row.tabs.length; i++) for (let j=0; j<i; j++) {
        const expected = truth[row.tabs[i].ref] === truth[row.tabs[j].ref] && truth[row.tabs[i].ref] >= 0;
        const actual = membership[i] >= 0 && membership[i] === membership[j];
        if (actual && expected) counts.correct++;
        if (actual && !expected) counts.wrong++;
        if (!actual && expected) counts.missed++;
      }
      const native = await worker.evaluate(() => globalThis.LocalTabCrew?.stats.completed || 0) > initial;
      used += Number(native);
      if (before.wrong === counts.wrong && before.missed === counts.missed) exact++;
      details.push({id:row.id,tabs:row.tab_count,native,correct:counts.correct-before.correct,
        wrong:counts.wrong-before.wrong,missed:counts.missed-before.missed});
      console.log(JSON.stringify(details.at(-1)));
      await Promise.all(pages.map(page => page.close()));
      fixtures.clear();
    }
    const result = {split, mixed, shuffled, sessions:count, tabs:details.reduce((s,r) => s+r.tabs,0),
      nativeSessions:used, exact, ...counts, precision:counts.correct / (counts.correct + counts.wrong),
      recall:counts.correct / (counts.correct + counts.missed), details};
    if (process.env.TAB_ARCHIVE_REPORT) await fs.writeFile(process.env.TAB_ARCHIVE_REPORT, JSON.stringify(result,null,2)+'\n');
    console.log(JSON.stringify({...result, details:undefined}));
  } finally {
    await browser?.close();
    await fs.rm(profile,{recursive:true,force:true});
  }
}
evaluate(process.argv[2],process.argv[3] || '.',Number(process.argv[4] || 10),Number(process.argv[5] || 0)).catch(error => {console.error(error);process.exitCode=1;});
