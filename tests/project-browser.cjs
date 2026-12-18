const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { execFileSync } = require('node:child_process');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { chromium, expect } = require('playwright/test');

// Real MV3 worker, model, tab activation events, and native tab groups. The
// local fixture router serves all page content while the browser is offline.
async function withOfflineBrowser(run, localPort) {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'comet-offline-sort-'));
  const extension = path.resolve(__dirname, '..');
  let context;
  try {
    context = await chromium.launchPersistentContext(profile, {
      ...(process.env.TAB_ARCHIVE_BROWSER_EXECUTABLE
        ? { executablePath: process.env.TAB_ARCHIVE_BROWSER_EXECUTABLE }
        : { channel: 'chromium' }),
      headless: true,
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`,
        '--no-proxy-server', '--host-resolver-rules=MAP mail.google.com 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
        ...(localPort ? ['--ignore-certificate-errors'] : [])]
    });
    let worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    const panelUrl = new URL('sidebar.html', worker.url()).href;
    const openPanel = async () => {
      const page = await context.newPage();
      await page.goto(panelUrl);
      return page;
    };
    const documents = new Map();
    await context.route(/^https:\/\//, (route) => {
      if (localPort && new URL(route.request().url()).port === String(localPort)) return route.continue();
      const html = documents.get(route.request().url());
      return html ? route.fulfill({contentType: 'text/html; charset=utf-8', body: html}) : route.abort();
    });
    await context.setOffline(!localPort);

    const addTab = async (windowId, host, title, fixtureUrl, body = '') => {
      const url = fixtureUrl || `https://${host}.example.test/${documents.size + 1}`;
      documents.set(url, `<!DOCTYPE html><title>${title}</title>${body}`);
      // Match by a unique staging URL since other native windows can create
      // tabs at the same time. Navigate only after Playwright has attached.
      const staging = 'about:blank#fixture-' + documents.size;
      const id = await worker.evaluate(async ({ windowId, staging }) =>
        (await chrome.tabs.create({ windowId, active: false, url: staging })).id, { windowId, staging });
      await expect.poll(() => context.pages().some((page) => page.url() === staging)).toBe(true);
      const page = context.pages().find((page) => page.url() === staging);
      // HTTP requests omit fragments. Gmail threads in different tabs share
      // a document URL, but each tab displays its own thread after navigation.
      if (new URL(url).hash) {
        await page.route(url.split('#')[0], (route) =>
          route.fulfill({contentType: 'text/html; charset=utf-8', body: documents.get(url)}));
      }
      await page.goto(url);
      await expect.poll(() => worker.evaluate(async (id) => {
        const tab = await chrome.tabs.get(id);
        return tab.status === 'complete' ? tab.title : '';
      }, id)).toBe(title);
      return id;
    };
    const memberships = (ids) => worker.evaluate(async (tabIds) => {
      const groups = new Map((await chrome.tabGroups.query({})).map((group) => [group.id, group.title]));
      return Promise.all(tabIds.map(async (id) => {
        const tab = await chrome.tabs.get(id);
        return { id: tab.groupId, name: groups.get(tab.groupId) || '' };
      }));
    }, ids);
    const coldStart = async () => {
      // Simulate the empty session storage of an upgrade while keeping the
      // native tab groups. A real worker stop discards its in-memory state.
      const browserPage = await context.newPage();
      const cdp = await context.newCDPSession(browserPage);
      try {
        // A new browser tab itself generates usage events. Drain those writes
        // before clearing the old worker's session and terminating it.
        await browserPage.goto(panelUrl);
        await browserPage.evaluate(() => chrome.runtime.sendMessage({type: 'project-sort', action: 'status'}));
        const {targetInfos} = await cdp.send('Target.getTargets');
        const target = targetInfos.find((t) => t.type === 'service_worker' && t.url === worker.url());
        assert.ok(target);
        await worker.evaluate(async () => {
          globalThis.__beforeColdStart = true;
          await chrome.storage.session.clear();
        });
        await cdp.send('Target.closeTarget', {targetId: target.targetId});
        await browserPage.reload();
        await expect(browserPage.getByRole('button', {name: 'Sort tabs'})).toBeEnabled();
        // Comet can retain the same DevTools target while starting a fresh JS
        // global. Check the global itself instead of expecting a close event.
        await expect.poll(async () => {
          for (const candidate of context.serviceWorkers()) {
            if (candidate.url() === target.url && await candidate.evaluate(() => !globalThis.__beforeColdStart).catch(() => false)) {
              worker = candidate;
              return true;
            }
          }
          return false;
        }).toBe(true);
      } finally {
        await cdp.detach();
        await browserPage.close();
      }
      return worker;
    };
    await run({ worker, context, openPanel, addTab, memberships, coldStart });
  } finally {
    await context?.close();
    await rm(profile, { recursive: true, force: true });
  }
}

test('observes project usage locally and sorts only the window where the user clicks', { timeout: 150000 }, async () => {
  await withOfflineBrowser(async ({ worker, context, openPanel, addTab, memberships }) => {
    const useTabsTogether = async (anchor, product) => {
      for (const id of [anchor, product, anchor, product, anchor, product, anchor]) {
        await worker.evaluate(async (tabId) => {
          const tab = await chrome.tabs.get(tabId);
          await chrome.windows.update(tab.windowId, { focused: true });
          await chrome.tabs.update(tab.id, { active: true });
        }, id);
        await wait(1350); // A real focused dwell, recorded by the background listener.
      }
    };

    let panel = await openPanel();
    const windowId = await panel.evaluate(async () => (await chrome.windows.getCurrent()).id);
    await expect(panel.getByRole('switch')).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Sort tabs', exact: true })).toBeEnabled();

    // All five pages start ungrouped. The extension must discover the project
    // names from ordinary page titles and connect the same-store purchases
    // through use. No extension settings, project records, or groups are seeded.
    const conrad = await addTab(windowId, 'work', 'Conrad Challenge | Wearable gaze tracking project notebook');
    const vex = await addTab(windowId, 'work', 'VEX Robotics | Competition lift design notebook');
    const camera = await addTab(windowId, 'amazon', 'Amazon.com: OmniVision OV261S module');
    const cord = await addTab(windowId, 'amazon', 'Amazon.com: UHMWPE line, 100 ft');
    const cart = await addTab(windowId, 'amazon', 'Amazon.com: Your shopping cart');
    const originalTabs = [conrad, vex, camera, cord, cart];
    assert.ok((await memberships(originalTabs)).every((group) => group.id === -1));

    await panel.close();
    await useTabsTogether(conrad, camera);
    await useTabsTogether(vex, cord);
    assert.ok((await memberships(originalTabs)).every((group) => group.id === -1), 'browsing alone cannot move tabs');
    panel = await openPanel();
    const once = panel.getByRole('button', { name: 'Sort tabs', exact: true });
    await once.click();
    await expect.poll(async () => {
      const [a, b, c, d, e] = await memberships(originalTabs);
      return { camera: a.id >= 0 && a.id === c.id, cord: b.id >= 0 && b.id === d.id,
        separate: a.id !== b.id, conrad: /conrad/i.test(a.name), vex: /vex/i.test(b.name), cart: e.id };
    }, { timeout: 40000, message: 'The button uses recorded switches to assign products to their distinct projects offline' })
      .toEqual({ camera: true, cord: true, separate: true, conrad: true, vex: true, cart: -1 });

    // An explicit ungroup is respected until the user requests a fresh sort.
    await worker.evaluate((id) => chrome.tabs.ungroup(id), cord);
    await expect(once).toBeEnabled();
    const [, secondWindow] = await Promise.all([
      context.waitForEvent('page'),
      worker.evaluate(async () => (await chrome.windows.create({ url: 'about:blank' })).id)
    ]);
    const left = [
      await addTab(windowId, 'work', 'Orchard irrigation sensor layout'),
      await addTab(windowId, 'supply', 'Orchard irrigation drip line guide')
    ];
    const right = [
      await addTab(secondWindow, 'photo', 'Darkroom exposure test strips'),
      await addTab(secondWindow, 'work', 'Darkroom exposure times and test strips')
    ];
    const pairs = [...left, ...right];
    await wait(10500); // Exceeds the previous automatic event debounce.
    assert.ok((await memberships([...pairs, cord])).every((group) => group.id === -1), 'new and ungrouped tabs stay put until the next click');

    await once.click();
    await expect.poll(async () => {
      const [a, b, c, d] = await memberships(pairs);
      return a.id >= 0 && a.id === b.id && c.id === -1 && d.id === -1;
    }, { timeout: 30000, message: 'only the window containing the sidebar is sorted' }).toBe(true);
    await expect(once).toBeEnabled();
    const firstGroups = await memberships(left);
    assert.ok((await memberships(right)).every(group => group.id === -1));
    const [sortedCord, vexProject] = await memberships([cord, vex]);
    assert.ok(vexProject.id >= 0 && sortedCord.id === vexProject.id, 'the one-shot sort can reconsider the cord');
    const [otherPanel] = await Promise.all([
      context.waitForEvent('page'),
      worker.evaluate(({windowId, url}) => chrome.tabs.create({windowId, url}), {windowId:secondWindow, url:panel.url()})
    ]);
    const otherButton = otherPanel.getByRole('button', {name:'Sort tabs'});
    await otherButton.click();
    await expect(otherButton).toBeEnabled({timeout:40000});
    const [c, d] = await memberships(right);
    assert.ok(c.id >= 0 && c.id === d.id);
    assert.deepEqual(await memberships(left), firstGroups);
    await panel.reload();
    await expect(panel.getByRole('switch')).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Sort tabs', exact: true })).toBeEnabled();
  });
});

test('an upgrade retires automatic sorting and a button press merges old topics into History', { timeout: 70000 }, async () => {
  await withOfflineBrowser(async ({ worker, openPanel, addTab, memberships, coldStart }) => {
    const panel = await openPanel();
    const windowId = await panel.evaluate(async () => (await chrome.windows.getCurrent()).id);
    await expect(panel.getByRole('button', { name: 'Sort tabs', exact: true })).toBeEnabled();
    // Reproduce two gray groups produced by the old sorter. On upgrade an
    // existing window can have those groups with no per-tab ownership records.
    const historyPages = [
      await addTab(windowId, 'search', 'catholic church ap world history - Google Search'),
      await addTab(windowId, 'assistant', 'tell me everything about the catholic churfhc from ap world unit 4'),
      await addTab(windowId, 'school', 'Efforts at Industrialization outside of Europe - Classroom',
        'https://classroom.google.com/c/123456789012/a/456789012345/details'),
      await addTab(windowId, 'docs', 'Alex Rivera - Efforts at Industrialization outside of Europe - Google Docs',
        'https://docs.google.com/document/d/1FictitiousDocumentIdentifier12345678/edit')
    ];
    const oldNames = ['Ap world', 'Efforts Industrialization outside'];
    const oldIds = await worker.evaluate(async ({ ids, names }) => {
      const groupIds = [];
      for (const [i, title] of names.entries()) {
        const groupId = await chrome.tabs.group({ tabIds: ids.slice(2 * i, 2 * i + 2) });
        await chrome.tabGroups.update(groupId, { title, color: 'grey' });
        groupIds.push(groupId);
      }
      return groupIds;
    }, { ids: historyPages, names: oldNames });
    const browserHelp = await addTab(windowId, 'help', 'How to clear your browsing history');

    // Wake a fresh worker without the previous build's session-only records.
    await worker.evaluate(async () => {
      await chrome.storage.local.set({projectSortConfig: {enabled: true}});
      await chrome.alarms.create('project-sort-periodic', {periodInMinutes: 1});
    });
    await panel.close();
    worker = await coldStart();
    const updated = await openPanel();
    const sort = updated.getByRole('button', {name: 'Sort tabs'});
    await expect(sort).toBeEnabled();
    assert.deepEqual(await worker.evaluate(async () => ({
      oldSetting: Object.hasOwn(await chrome.storage.local.get('projectSortConfig'), 'projectSortConfig'),
      oldAlarm: !!await chrome.alarms.get('project-sort-periodic'),
      archiveAlarm: !!await chrome.alarms.get('tab-archive-autosave')
    })), {oldSetting: false, oldAlarm: false, archiveAlarm: true});
    assert.deepEqual((await memberships(historyPages)).map((group) => group.name), [oldNames[0], oldNames[0], oldNames[1], oldNames[1]]);
    await sort.click();
    await expect.poll(async () => {
      const groups = await memberships(historyPages);
      return { names: [...new Set(groups.map((group) => group.name))], groupCount: new Set(groups.map((group) => group.id)).size };
    }, { timeout: 40000, message: 'Old AP World and Industrialization groups should converge on History' })
      .toEqual({ names: ['History'], groupCount: 1 });
    assert.notEqual((await memberships([browserHelp]))[0].name, 'History');
    const survivingGroups = await worker.evaluate(async (id) =>
      (await chrome.tabGroups.query({ windowId: id })).map((group) => group.title), windowId);
    assert.equal(survivingGroups.filter((name) => name === 'History').length, 1);
    assert.ok(oldNames.every((name) => !survivingGroups.includes(name)));
    const [{ id: historyGroup }] = await memberships(historyPages);
    await expect.poll(() => worker.evaluate(async ({ historyGroup, oldIds, oldNames }) => {
      const { tabGroupSnapshots = {}, savedTabGroups = [] } = await chrome.storage.local.get(['tabGroupSnapshots', 'savedTabGroups']);
      return tabGroupSnapshots[historyGroup]?.tabs.length === 4 &&
        oldIds.every((id) => id === historyGroup || !tabGroupSnapshots[id]) &&
        !savedTabGroups.some((group) => oldNames.includes(group.title));
    }, { historyGroup, oldIds, oldNames }), { message: 'Merging open tabs must not archive a duplicate' }).toBe(true);

    await expect(sort).toBeEnabled();
    const newLesson = await addTab(windowId, 'school', 'Haitian Revolution | AP World History');
    const documentHelp = await addTab(windowId, 'help', 'Review version history in Google Docs');
    await sort.click();
    await expect.poll(async () => (await memberships([newLesson]))[0].id).toBe(historyGroup);
    await expect(sort).toBeEnabled();
    assert.ok((await memberships([browserHelp, documentHelp])).every((group) => group.id !== historyGroup));
  });
});

test('separates History and Biology using visible page text despite identical tab titles', {timeout: 80000}, async () => {
  await withOfflineBrowser(async ({openPanel, addTab, memberships}) => {
    const panel = await openPanel();
    const windowId = await panel.evaluate(async () => (await chrome.windows.getCurrent()).id);
    const once = panel.getByRole('button', {name: 'Sort tabs'});
    await expect(once).toBeEnabled();

    // Same origin, generic title and numeric paths. No preexisting groups,
    // switch history, project labels in the sidebar or meaningful URL words.
    const lesson = (body) => addTab(windowId, 'portal', 'Lesson', undefined, body);
    const ids = [
      await lesson('<main><h1>World History</h1><p>The Ottoman Empire grew through conquest and trade. The course compares the expansion of empires across earlier centuries.</p></main>'),
      await lesson('<article><h1>Industrialization outside of Europe</h1><p>The Meiji Restoration changed factory production and trade in Japan. Compare these reforms with those of the Industrial Revolution in Britain.</p></article>'),
      await lesson('<main><h1>Biology</h1><p>Photosynthesis uses chloroplasts to capture energy. These living cells make sugar from sunlight, water and carbon dioxide.</p></main>'),
      await lesson('<article><h1>How cells divide</h1><p>During mitosis, chromosomes separate and each daughter cell inherits genetic material. Observe cell division and compare it with meiosis.</p></article>'),
      await lesson('<main><h1>Welcome</h1><p>Use the buttons to continue.</p><section hidden><h2>World History</h2><p>Ottoman Empire and industrialization.</p></section><form><textarea>Biology course. Photosynthesis and mitosis.</textarea></form></main>')
    ];
    await once.click();
    await expect.poll(async () => (await memberships(ids)).slice(0, 4).map((m) => m.name), {
      timeout: 35000, message: 'Read the four lessons locally, then organize their different subjects'
    }).toEqual(['History', 'History', 'Biology', 'Biology']);
    const [a, b, c, d, neutral] = await memberships(ids);
    assert.equal(a.id, b.id);
    assert.equal(c.id, d.id);
    assert.notEqual(a.id, c.id);
    assert.ok(neutral.id !== a.id && neutral.id !== c.id, 'hidden and form text must not determine a tab’s subject');
    await expect(once).toBeEnabled();
  });
});

test('organizes hackathons and different shopping purposes offline', { timeout: 90000 },
  () => withOfflineBrowser(require('./purpose-scenarios.cjs')));

test('groups an open Gmail research thread with medical physics and keeps the mailbox and clinic billing separate', {timeout: 100000}, async () => {
  await withOfflineBrowser(async ({worker, openPanel, addTab, memberships}) => {
    const panel = await openPanel();
    const windowId = await panel.evaluate(async () => (await chrome.windows.getCurrent()).id);
    const sort = panel.getByRole('button', {name: 'Sort tabs'});
    await expect(sort).toBeEnabled();
    const subject = 'A follow-up on your figure';
    const message = 'For our liver radioembolization study, compare the absorbed dose in the tumor to the surrounding tissue. The MIRD calculation uses Y-90 activity measured before treatment.';
    const scienceWords = 'Research notes on Y-90 liver dosimetry and absorbed dose using a Monte Carlo simulation.';
    const thread = (heading, body, quote) =>
      `<div role="main"><h2 class="hP">${heading}</h2><div class="adn" data-message-id="msg-f:123">` +
      `<span class="gD" email="private@example.test">Recipient header</span><div class="a3s aiL">${body}` +
      `<div class="gmail_quote">${quote}</div><div class="gmail_signature">Office signature</div></div></div>` +
      '<div role="textbox" contenteditable="true">Private unsent draft</div></div>';
    const mail = (route, body) => addTab(windowId, 'mail', 'Conversation – student@example.invalid – Gmail',
      'https://mail.google.com/mail/u/0/#' + route, body);
    const research = await mail('label/Lab/abcdef1234567890', thread(subject, message, 'Previous discussion about geology'));
    const billingSubject = 'Your next visit';
    const billingMessage = 'The clinic rescheduled your annual eye exam. Please bring your insurance card to the reception desk and confirm your billing address.';
    const billing = await mail('inbox/abcdef1234567891', thread(billingSubject, billingMessage, scienceWords));
    const inbox = await mail('inbox', `<div role="main"><div role="listitem">Your lab report. ${scienceWords}</div></div>`);
    const paper = await addTab(windowId, 'library', 'Treatment planning',
      undefined, '<article><h1>Yttrium-90 microsphere dosimetry</h1><p>Calculate the absorbed dose following liver radioembolization using a MIRD compartment model. Map the spatial distribution of activity for the radiation physics study.</p></article>');
    const notebook = await addTab(windowId, 'notebooks', 'Simulation results', undefined,
      '<main><h1>Monte Carlo dose simulation</h1><p>Compare voxel dose maps for Y-90 radioembolization in a liver phantom and validate the absorbed dose against a medical physics reference.</p></main>');

    const excerpts = await worker.evaluate(async (ids) => {
      const reader = LocalPageContent.create({api: chrome});
      return Promise.all(ids.map(async (id) => reader.read(await chrome.tabs.get(id))));
    }, [research, billing, inbox]);
    assert.deepEqual(excerpts, [subject + ' ' + message, billingSubject + ' ' + billingMessage, '']);
    const classifierText = await worker.evaluate(async ({id, excerpt}) => {
      const tab = await chrome.tabs.get(id);
      return ProjectModel.texts({tabs:[{...tab, pageContent:excerpt}], groups:[]});
    }, {id:research, excerpt:excerpts[0]});
    assert.ok(classifierText.some(text => text.includes('radioembolization')));
    assert.ok(classifierText.every(text => !/student@example|student invalid Gmail/i.test(text)));
    const ids = [research, paper, notebook, billing, inbox];
    assert.ok((await memberships(ids)).every((group) => group.id === -1));
    await sort.click();
    await expect(sort).toBeEnabled({timeout: 35000});
    const [email, reference, simulation, clinic, mailbox] = await memberships(ids);
    assert.ok(email.id >= 0, 'the open research thread should belong to a project');
    assert.deepEqual([reference, simulation], [email, email], 'both research references belong with the email');
    assert.notEqual(clinic.id, email.id, 'the billing conversation has a different purpose');
    assert.notEqual(mailbox.id, email.id, 'the inbox list contains no project evidence');
    assert.match(email.name, /medical physics|dosimetry|radioembolization|absorbed dose|radiation (physics|dose)|yttrium.?90/i);

    await worker.evaluate((id) => chrome.tabGroups.update(id, {title: 'Medical Physics', color: 'blue'}), email.id);
    const followup = await mail('inbox/abcdef1234567892', thread('Please check the comparison',
      'The calculated dose in our liver phantom changed when we switched the Y-90 microsphere distribution. Could you send the updated MIRD dosimetry table for the medical physics research meeting?', 'Unrelated archived correspondence'));
    assert.equal((await memberships([followup]))[0].id, -1);
    await sort.click();
    await expect(sort).toBeEnabled({timeout: 35000});
    assert.deepEqual((await memberships([followup]))[0], {id: email.id, name: 'Medical Physics'});
  });
});

test('one click reads a discarded background Gmail thread and reference without switching away from the sidebar', {timeout: 100000}, async t => {
  // Chromium replaces the renderer when discarding a tab. Serve its restored
  // document on loopback before DevTools has attached to the new renderer.
  const directory = await mkdtemp(path.join(os.tmpdir(), 'comet-discard-fixture-'));
  t.after(() => rm(directory, {recursive:true, force:true}));
  const key = path.join(directory, 'key.pem');
  const cert = path.join(directory, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
    '-keyout', key, '-out', cert], {stdio:'ignore'});
  const fixtures = new Map();
  const server = https.createServer({key:await readFile(key), cert:await readFile(cert)}, (req, res) => {
    const body = fixtures.get(req.url);
    res.writeHead(body ? 200 : 404, {'Content-Type':'text/html; charset=utf-8'});
    res.end(body || '');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = server.address().port;
  await withOfflineBrowser(async ({worker, openPanel, addTab, memberships}) => {
    const panel = await openPanel();
    const windowId = await panel.evaluate(async () => (await chrome.windows.getCurrent()).id);
    const sort = panel.getByRole('button', {name: 'Sort tabs'});
    await expect(sort).toBeEnabled();
    const base = `https://mail.google.com:${port}/mail/u/0/`;
    const title = 'Following up – student@example.invalid – Gmail';
    const body = '<main><h2 class="hP">Following up</h2><div class="a3s"></div></main>' +
      '<script>setTimeout(() => { document.querySelector(".a3s").textContent = ' +
      '"Can we compare the absorbed dose in liver and tumor tissue? The Y-90 microsphere study needs the MIRD dosimetry estimates and the Monte Carlo phantom simulation."; }, 600)</script>';
    fixtures.set('/mail/u/0/', '<title>' + title + '</title>' + body);
    const email = await addTab(windowId, 'mail', title, base + '#inbox/FictionalThread', body);
    const reference = await addTab(windowId, 'library', 'Simulation notes', undefined,
      '<main>Medical physics research. Calculate absorbed dose in a liver phantom for a Y-90 radioembolization Monte Carlo simulation.</main>');
    const guideBody = '<main>Yttrium-90 microsphere dosimetry. Validate MIRD absorbed dose in tumor and liver tissue for radiation treatment.</main>';
    fixtures.set('/manual', '<title>Technical guide</title>' + guideBody);
    const guide = await addTab(windowId, 'lab', 'Technical guide', `https://127.0.0.1:${port}/manual`, guideBody);
    const unrelated = await addTab(windowId, 'portal', 'Appointment confirmation', undefined,
      '<main>The eye clinic moved your appointment. Please bring your insurance card to the front desk.</main>');
    const [medical, sleeping, sleepingGuide, focused] = await worker.evaluate(async ({windowId, email, reference, guide}) => {
      const medical = await chrome.tabs.group({tabIds:[reference]});
      await chrome.tabGroups.update(medical, {title:'Medical Physics', color:'blue'});
      const [active] = await chrome.tabs.query({windowId,active:true});
      return [medical, await chrome.tabs.discard(email), await chrome.tabs.discard(guide), active.id];
    }, {windowId, email, reference, guide});
    assert.ok(sleeping.discarded && sleepingGuide.discarded);
    await worker.evaluate(() => {
      const method = ProjectModel.planAsync ? 'planAsync' : 'plan';
      const plan = ProjectModel[method];
      ProjectModel[method] = input => {
        globalThis.testExcerpts = new Map(input.tabs.map(tab => [tab.id, tab.pageContent]));
        return plan.call(ProjectModel, input);
      };
    });
    await sort.click();
    await expect(sort).toBeEnabled({timeout: 45000});
    const [thread, document, clinic] = await memberships([sleeping.id, sleepingGuide.id, unrelated]);
    const [mailText, guideText] = await worker.evaluate(ids => ids.map(id => testExcerpts.get(id)), [sleeping.id, sleepingGuide.id]);
    assert.match(mailText, /MIRD dosimetry estimates/);
    assert.match(guideText, /Validate MIRD absorbed dose/);
    assert.equal(thread.id, medical, 'the previously discarded thread joins its existing medical group');
    assert.equal(document.id, medical, 'the generic-title reference contributes its restored body');
    assert.notEqual(clinic.id, medical);
    const [focusAfter, mailAfter] = await worker.evaluate(async ({windowId, thread}) =>
      [(await chrome.tabs.query({windowId,active:true}))[0].id, await chrome.tabs.get(thread)], {windowId,thread:sleeping.id});
    assert.equal(focusAfter, focused);
    assert.equal(mailAfter.discarded, false);
    assert.equal(mailAfter.active, false);
  }, port);
});

test('a Spanish research conversation joins its English simulation reference on one offline click', {timeout: 100000}, async () => {
  await withOfflineBrowser(async ({openPanel, addTab, memberships}) => {
    const panel = await openPanel();
    const win = await panel.evaluate(async () => (await chrome.windows.getCurrent()).id);
    const mail = (fragment, text) => addTab(win, 'mail', 'Re: resultados – estudiante@example.invalid – Gmail',
      'https://mail.google.com/mail/u/0/#inbox/' + fragment,
      '<main role="main"><h2 class="hP">Resultados</h2><div data-message-id="msg-f:1"><div class="a3s aiL">' + text + '</div></div></main>');
    const research = await mail('c1234aaaa1111', 'Para el proyecto de física médica, hay que comparar la distribución de la dosis de radiación absorbida en el tumor del hígado con los resultados de la simulación Monte Carlo.');
    const reference = await addTab(win, 'physics', 'Monte Carlo dose calculation', undefined, '<main><p>Medical physics research notebook. Calculate the absorbed dose and simulate radiation transport in the liver phantom.</p></main>');
    const billing = await mail('c1234bbbb2222', 'Su factura del hospital todavía está pendiente. Revise el importe y actualice su dirección de facturación antes de pagar con la tarjeta.');
    const sort = panel.getByRole('button', {name: 'Sort tabs'});
    await expect(sort).toBeEnabled();
    await sort.click();
    await expect(sort).toBeEnabled({timeout: 55000});
    const [conversation, simulation, invoice] = await memberships([research, reference, billing]);
    assert.ok(conversation.id >= 0, 'research conversation should get a group on the first click');
    assert.equal(conversation.id, simulation.id);
    assert.notEqual(invoice.id, simulation.id);
  });
});

test('art market inventory and a school yearbook get separate native groups on the first sort', {timeout: 130000}, async () => {
  await withOfflineBrowser(async ({openPanel, addTab, memberships}) => {
    const panel = await openPanel();
    const win = await panel.evaluate(async () => (await chrome.windows.getCurrent()).id);
    const pages = [
      ["Draft notes", "https://docs.google.com/document/d/e7777b4fee2f25bb/edit",
        "The print seller reconciles sales receipts and remaining art print inventory after the market closes."],
      ["Preparing art prints for a market stall", "https://classroom.google.com/view/002272809b48d6bf",
        "The artist inventories print sizes, backing boards, clear sleeves and price labels for a weekend sale."],
      ["Checking the portrait index", "https://www.youtube.com/view/89b9057dca808f95",
        "The school publication team verifies names and pages before approving the bound yearbook run."],
      ["Yearbook print proof", "https://forum.example.invalid/view/0728087140800d3e",
        "The yearbook editors check bleeds, page order, binding margins and color in the printer's proof."]
    ];
    const ids = [];
    for (const [title,url,body] of pages) {
      ids.push(await addTab(win, '', title, url, '<main><p>' + body + '</p></main>'));
    }
    const inbox = await addTab(win, 'mail', 'Inbox - Gmail', 'https://mail.google.com/mail/u/0/#inbox',
      '<div role="main"><div role="listitem">Other messages</div></div>');
    const sort = panel.getByRole('button', {name:'Sort tabs'});
    await expect(sort).toBeEnabled();
    await sort.click();
    await expect(sort).toBeEnabled({timeout:55000});
    const [inventory,market,portraits,proof,mailbox] = await memberships([...ids,inbox]);
    assert.ok(inventory.id >= 0 && portraits.id >= 0);
    assert.equal(inventory.id,market.id);
    assert.equal(portraits.id,proof.id);
    assert.notEqual(inventory.id,portraits.id);
    assert.notEqual(inventory.name.toLowerCase(),portraits.name.toLowerCase());
    assert.equal(mailbox.id,-1);
  });
});

test('one click groups recreational chess across activities and keeps coursework separate', {timeout: 90000}, async () => {
  await withOfflineBrowser(async ({openPanel, addTab, memberships}) => {
    const panel = await openPanel();
    const win = await panel.evaluate(async () => (await chrome.windows.getCurrent()).id);
    const pages = [
      ['Chess puzzles', 'Daily chess tactics for fun. Try a fork or a pin in a weekend practice game.'],
      ['Saturday chess open', 'Sign up for the weekend chess tournament at our local recreation club.'],
      ['My chess games', 'My personal notes from playing the weekend tournament and studying chess puzzles.'],
      ['Chess analysis assignment', 'For chess class, submit your annotated endgame to your teacher for grading.'],
      ['Endgame rubric', 'Chess class homework. Use this grading rubric to finish the endgame analysis assignment.']
    ];
    const ids = [];
    for (const [i, [title, body]] of pages.entries()) {
      ids.push(await addTab(win, 'site-' + i, title, undefined, '<main><p>' + body + '</p></main>'));
    }
    const sort = panel.getByRole('button', {name:'Sort tabs'});
    await expect(sort).toBeEnabled();
    await sort.click();
    await expect.poll(async () => {
      const [puzzle, event, notes, school, rubric] = await memberships(ids);
      return {hobby:puzzle.name, sameHobby:puzzle.id === event.id && event.id === notes.id,
        sameClass:school.id >= 0 && school.id === rubric.id, separate:puzzle.id !== school.id};
    }, {timeout:60000}).toEqual({hobby:'Chess', sameHobby:true, sameClass:true, separate:true});
  });
});

test('the sidebar refresh icon completes a visible turn and respects reduced motion', async () => {
  await withOfflineBrowser(async ({openPanel}) => {
    const panel = await openPanel();
    await panel.setViewportSize({width:350,height:700});
    const refresh = panel.getByRole('button', {name:'Refresh saved groups'});
    await expect(refresh).toBeEnabled();
    await panel.emulateMedia({reducedMotion:'no-preference'});
    const completed = await refresh.evaluate(async (button) => {
      button.click();
      const [spin] = button.querySelector('svg').getAnimations();
      if (!spin) return false;
      await spin.finished;
      return spin.effect.getComputedTiming().iterations >= 1 && !button.disabled;
    });
    assert.equal(completed, true);
    await panel.emulateMedia({reducedMotion:'reduce'});
    assert.equal(await refresh.evaluate((button) => {
      button.click();
      return button.querySelector('svg').getAnimations().length;
    }), 0);
    const footer = panel.getByRole('contentinfo');
    await expect(footer).toContainText('Made by Rishab Manas');
    await expect(footer.getByRole('link')).toHaveAttribute('href','https://github.com/Person1782');
    const rect = await footer.boundingBox();
    assert.equal(Math.round(rect.y + rect.height), 700);
  });
});

test('a second click corrects a generated Gmail placement when the body becomes available', {timeout:120000}, async () => {
  await withOfflineBrowser(async ({worker,context,openPanel,addTab,memberships}) => {
    const panel = await openPanel();
    const window = await panel.evaluate(async () => (await chrome.windows.getCurrent()).id);
    const sort = panel.getByRole('button',{name:'Sort tabs'});
    const url = 'https://mail.google.com/mail/u/0/#inbox/abcdef1234567890';
    const mail = await addTab(window,'mail','Follow up – Gmail',url,'<main role="main"><h2 class="hP">Follow up</h2></main>');
    const shopping = await addTab(window,'store','Canvas bag order',undefined,'<article>Cotton tote bags for the club fundraiser. View the shipping estimate and checkout.</article>');
    const handbook = await addTab(window,'library','Y-90 dosimetry handbook',undefined,'<article>Compare tumor and healthy liver absorbed dose for Y-90 radioembolization using the MIRD model.</article>');
    const simulation = await addTab(window,'lab','Monte Carlo dose simulation',undefined,'<article>Compute absorbed dose in a liver phantom with yttrium-90 microspheres. Validate the simulation against the MIRD equation.</article>');
    const target = await worker.evaluate(async ({mail,shopping,handbook,simulation})=>{
      const target=await chrome.tabs.group({tabIds:[handbook,simulation]});
      await chrome.tabGroups.update(target,{title:'Medical Physics',color:'blue'});
      // Reproduce an older incorrect placement using the normal ownership writes.
      const actual=ProjectModel.planAsync;
      ProjectModel.planAsync=async()=>{ProjectModel.planAsync=actual;return [mail,shopping].map(tabId=>({tabId,project:'Shopping',subject:true}));};
      return target;
    },{mail,shopping,handbook,simulation});
    await sort.click(); await expect(sort).toBeEnabled({timeout:45000});
    const [old,sibling]=await memberships([mail,shopping]);
    assert.equal(old.name,'Shopping');assert.equal(old.id,sibling.id);
    await context.pages().find(tab=>tab.url()===url).evaluate(()=>{
      const message=document.createElement('div');message.className='adn';message.setAttribute('data-message-id','msg-f:42');
      message.innerHTML='<div class="a3s aiL">For our Y-90 medical physics simulation, compare the absorbed dose in the tumor and healthy liver. Please send the MIRD dosimetry table for our Monte Carlo phantom study.</div>';
      document.querySelector('main').append(message);
    });
    await sort.click(); await expect(sort).toBeEnabled({timeout:65000});
    const [fixed,still]=await memberships([mail,shopping]);
    assert.equal(fixed.id,target,'the native local verifier can change the previous individual assignment');
    assert.equal(still.id,old.id);
  });
});

test('editing a sorting prompt updates native groups and reports live stages', {timeout:100000}, async () => {
  await withOfflineBrowser(async ({openPanel, addTab, memberships}) => {
    const panel = await openPanel();
    const windowId = await panel.evaluate(async () => (await chrome.windows.getCurrent()).id);
    const ids = [await addTab(windowId, 'build', 'Robotics controller'),
      await addTab(windowId, 'build', 'Robotics drivetrain')];
    const field = panel.getByLabel('Sorting instructions', {exact:false});
    const sort = panel.getByRole('button', {name:'Sort tabs'});
    await expect(field).toBeEnabled();
    await panel.evaluate(() => {
      window.stages = [];
      window.barValues = [];
      const status = document.querySelector('#sort-feedback');
      const bar = document.querySelector('#sort-progress');
      new MutationObserver(() => {
        window.stages.push(status.textContent);
        if (!bar.hidden) window.barValues.push(bar.value);
      }).observe(status, {childList:true});
    });
    await field.fill('Group robotics tabs into Build Team');
    await sort.click();
    await expect.poll(async () => (await memberships(ids)).map(group => group.name), {timeout:40000})
      .toEqual(['Build Team', 'Build Team']);
    await expect(sort).toBeEnabled();
    const stages = await panel.evaluate(() => window.stages);
    for (const pattern of [/Reading page content, tabs 1–2 of 2/, /MiniLM · \d+ of \d+/, /Applying 1 sorting instruction/,
      /Group 1 of 1 · Build Team/, /Saving this window’s results/]) {
      assert.ok(stages.some(stage => pattern.test(stage)), stages.join('\n'));
    }
    const values = await panel.evaluate(() => window.barValues);
    assert.ok(values.some(value => value > 0 && value < 100), 'Visible progress from the running worker');
    assert.deepEqual(values, [...values].sort((a,b) => a-b));
    assert.equal(values.at(-1), 100);
    await expect(panel.getByRole('progressbar', {name:'Sorting progress', includeHidden:true})).toBeHidden();
    await panel.reload();
    await expect(field).toHaveValue('Group robotics tabs into Build Team');
    await field.fill('Group by website');
    await sort.click();
    await expect.poll(async () => (await memberships(ids)).map(group => group.name), {timeout:40000})
      .toEqual(['build.example.test', 'build.example.test']);
    await expect(sort).toBeEnabled();
  });
});

test('default sorting connects the VEX build to engineering references across sites', {timeout:100000}, async () => {
  await withOfflineBrowser(async ({openPanel, addTab, memberships}) => {
    const panel = await openPanel();
    const windowId = await panel.evaluate(async () => (await chrome.windows.getCurrent()).id);
    const ids = [];
    for (const [host, title, text] of [
      ['manual', 'VEX V5 competition kit', 'Selecting a motor cartridge for the team robot.'],
      ['engineering', 'Calculating gear reduction', 'Mechanical engineering guide to balancing wheel speed and stall torque on a mobile robot.'],
      ['design', 'Onshape assembly clearance', 'Checking a competition drivetrain CAD model before machining the chassis.'],
      ['course', 'Civil engineering assignment', 'Submit the pedestrian bridge bending moment diagram for structural analysis class.'],
      ['reading', 'Poetry annotation', 'Identify the speaker in the poem.']
    ]) ids.push(await addTab(windowId, host, title, undefined, '<main><p>' + text + '</p></main>'));
    const button = panel.getByRole('button', {name:'Sort tabs'});
    await button.click();
    await expect(button).toBeEnabled({timeout:65000});
    const groups = await memberships(ids);
    assert.ok(groups[0].id >= 0, JSON.stringify(groups));
    assert.deepEqual(groups.slice(0,3).map(group => group.id), Array(3).fill(groups[0].id), JSON.stringify(groups));
    assert.ok(groups.slice(3).every(group => group.id !== groups[0].id), JSON.stringify(groups));
  });
});

test('default sorting links engineering references to VEX when only the titles are available', {timeout:100000}, async () => {
  await withOfflineBrowser(async ({openPanel, addTab, memberships}) => {
    const panel = await openPanel();
    const windowId = await panel.evaluate(async () => (await chrome.windows.getCurrent()).id);
    const ids = [];
    for (const [host, title] of [
      ['vendor', 'VEX V5 Smart Motor cartridges'],
      ['build', 'Engineering a high-torque swerve drivetrain'],
      ['cad', 'Competition robot chassis assembly in CAD'],
      ['class', 'Civil engineering homework: suspension bridge loading'],
      ['recipes', 'Fresh noodles for two']
    ]) ids.push(await addTab(windowId, host, title));
    const button = panel.getByRole('button', {name:'Sort tabs'});
    await button.click();
    await expect(button).toBeEnabled({timeout:65000});
    const groups = await memberships(ids);
    assert.ok(groups[0].id >= 0 && groups.slice(1,3).every(group => group.id === groups[0].id), JSON.stringify(groups));
    assert.ok(groups.slice(3).every(group => group.id !== groups[0].id), JSON.stringify(groups));
  });
});

test('the default sorter recognizes a robotics platform used in an engineering course', {timeout:90000}, async () => {
  await withOfflineBrowser(async ({openPanel, addTab, memberships}) => {
    const panel = await openPanel();
    const win = await panel.evaluate(async () => (await chrome.windows.getCurrent()).id);
    const ids = [];
    for (const [site,title,body] of [
      ['course','Principles of Engineering · automation lab','Wire the sensor test bed, then submit the control sequence for your sorting machine.'],
      ['docs','VEX V5 inputs and outputs worksheet','Record your observations from the sensor lab in your PLTW engineering notebook.'],
      ['tools','VEXcode V5','Program the controller and download the sorting machine sequence to the test bed.'],
      ['design','Engineering design journal: sorting mechanism','Document the optical sensor, actuator, and control program for the automation lab.'],
      ['class','Industrial Revolution essay','Compare economic changes in the nineteenth century.']
    ]) ids.push(await addTab(win,site,title,undefined,'<main>'+body+'</main>'));
    const sort = panel.getByRole('button',{name:'Sort tabs'});
    await sort.click();
    await expect(sort).toBeEnabled({timeout:65000});
    const groups = await memberships(ids);
    assert.ok(groups[0].id >= 0 && groups.slice(1,4).every(group => group.id === groups[0].id),JSON.stringify(groups));
    assert.notEqual(groups[4].id,groups[0].id);
  });
});

test('a new default sort repairs an old generated VEX group', {timeout:90000}, async () => {
  await withOfflineBrowser(async ({openPanel, addTab, memberships}) => {
    const panel = await openPanel();
    const win = await panel.evaluate(async () => (await chrome.windows.getCurrent()).id);
    const ids = [];
    for (const title of ['VEX V5 Smart Motor cartridges', 'Engineering a high-torque swerve drivetrain',
      'Competition robot chassis assembly in CAD', 'Civil engineering homework: suspension bridge loading']) {
      ids.push(await addTab(win, 'workspace', title));
    }
    const prompt = panel.getByLabel('Sorting instructions', {exact:false});
    const sort = panel.getByRole('button',{name:'Sort tabs'});
    await prompt.fill('Group workspace tabs into VEX');
    await sort.click();
    await expect(sort).toBeEnabled({timeout:50000});
    assert.deepEqual((await memberships(ids)).map(group => group.name), Array(4).fill('VEX'));
    await prompt.fill('');
    await sort.click();
    await expect(sort).toBeEnabled({timeout:50000});
    const groups = await memberships(ids);
    assert.ok(groups[0].id >= 0 && groups.slice(1,3).every(group => group.id === groups[0].id),JSON.stringify(groups));
    assert.notEqual(groups[3].id, groups[0].id, JSON.stringify(groups));
  });
});
