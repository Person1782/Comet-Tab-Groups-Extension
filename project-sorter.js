// Sorting runs only for an explicit sidebar request. Usage observations stay
// in browser session storage. Native group events still update the archive.
(() => {
  const CONFIG = 'projectSortConfig';
  const HISTORY = 'projectSortUsage';
  const REPORT = 'projectSortReport';
  const EXCLUSIONS = 'projectSortExcludedPages';
  const LEGACY_SORT_ALARM = 'project-sort-periodic';
  const MAX_EDGES = 900;
  const MAX_VISITS = 600;
  const MAX_GAP = 20 * 60 * 1000;
  const HOUR = 3600000;
  const titles = typeof module === 'object' && module.exports ? require('./group-titles') : globalThis.GroupTitles;
  const interests = typeof module === 'object' && module.exports ? require('./interest-groups') : globalThis.InterestGroups;
  const instructions = typeof module === 'object' && module.exports ? require('./sorting-instructions') : globalThis.SortingInstructions;
  const CONTENT_BATCH_SIZE = 4;
  const sortStep = Object.freeze({scan:'Check this window', read:'Read pages', prepare:'Prepare text',
    embed:'Analyze topics', compare:'Compare tabs', review:'Review groups', apply:'Update groups', save:'Save results'});
  const steps = Object.values(sortStep);
  const normalized = (name) => String(name || '').trim().normalize('NFKC').toLowerCase();
  const archivedNames = (groups, collections) => new Set(groups.concat(collections,
    collections.flatMap(collection => collection.groups || [])).map(entry => normalized(entry.title)));
  const hasPurpose = choice => choice?.interestContext === 'school' || choice?.interestContext === 'personal';
  const canRead = (tab) => Number.isInteger(tab?.id) && !tab.incognito && !tab.pinned && /^https?:\/\//i.test(tab.url || '');
  const stablePage = (tab) => canRead(tab) && !tab.pendingUrl && tab.status !== 'loading';
  const isWindow = (win) => Number.isInteger(win?.id) && !win.incognito && win.type === 'normal';
  const samePage = (a, b) => stablePage(b) && a.windowId === b.windowId && a.url === b.url && a.title === b.title;
  const emptyReport = () => ({lastRun: 0, sorted: 0, summary: '', assignments: []});

  function forgetActivity(history, id) {
    delete history.visits[id];
    delete history.lastViewed[id];
    for (const key of Object.keys(history.edges)) {
      if (key.startsWith(`${id}:`) || key.endsWith(`:${id}`)) {
        delete history.edges[key];
        delete history.lastSwitch[key];
      }
    }
    for (const [windowId, view] of Object.entries(history.active)) {
      if (view.id === id) delete history.active[windowId];
      else if (view.from === id) view.from = null;
    }
  }

  function freshness(at, now, halfLife) {
    if (!Number.isFinite(at)) return 0;
    const elapsed = Math.floor(Math.max(0, now - at) / (HOUR / 4)) / 4;
    return 2 ** (-elapsed / halfLife);
  }

  function bump(counts, times, key, limit, at, since, amount = 1) {
    counts[key] = Math.min(32, (counts[key] || 0) * freshness(times[key] ?? since, at, 12) + amount);
    times[key] = at;
    const keys = Object.keys(counts);
    if (keys.length > limit) {
      const oldest = keys.reduce((a, b) => (times[a] ?? since) <= (times[b] ?? since) ? a : b);
      delete counts[oldest];
      delete times[oldest];
    }
  }

  async function pageKey(url) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  function install({applySafely = (operation) => operation(), api = globalThis.chrome,
    model = globalThis.ProjectModel, semantic = globalThis.LocalSemantic, pageContent, language, now = Date.now} = {}) {
    const events = [api.tabs?.onActivated, api.tabs?.onUpdated, api.tabs?.onRemoved, api.windows?.onRemoved];
    if (!api.storage?.local || !api.storage?.session || events.some((event) => !event?.addListener)) {
      api.runtime.onMessage.addListener((message, sender, respond) => {
        if (message?.type !== 'project-sort' || sender.id !== api.runtime.id) return false;
        respond({ok: false, error: 'This browser does not provide the APIs needed for local tab sorting.'});
        return false;
      });
      return;
    }
    const local = api.storage.local;
    const session = api.storage.session;
    let history;
    let excludedPages;
    let report;
    let initialization;
    let prompt = '';
    let rules = [];
    let progress;
    let sortingWindowId;
    // Count workflow stages and completed batches, not elapsed time. A page
    // changing mid-sort can require another pass through earlier stages.
    async function stage(message, step, fraction = 0) {
      const index = steps.indexOf(step);
      const percent = Math.floor(100 * (index + fraction) / steps.length);
      progress = {windowId:sortingWindowId, message, startedAt:now(),
        label:`Step ${index + 1} of ${steps.length} · ${step}`, percent:Math.max(progress?.percent || 0, percent)};
      await session.set({projectSortProgress:progress});
    }
    let working = false;
    let writes = Promise.resolve();
    let pending;
    let pendingPrompt;
    const rollbacks = new Set();
    const placing = new Map();
    let manualCorrections;
    let readingPages;

    // Only obsolete sorter settings and its old periodic alarm are removed.
    // Archive recovery uses a separate alarm and independent storage keys.
    function ready() {
      if (!initialization) initialization = Promise.all([
        local.get([CONFIG, EXCLUSIONS, "projectSortPrompt"]), session.get([HISTORY, REPORT]), api.alarms?.clear?.(LEGACY_SORT_ALARM)
      ]).then(async ([settings, transient]) => {
        if (Object.hasOwn(settings, CONFIG)) await local.remove(CONFIG);
        prompt = settings.projectSortPrompt || '';
        const old = transient[HISTORY];
        history = {visits: {}, edges: {}, active: {}, excluded: {}, placed: {}, userGrouped: {},
          since: now(), lastViewed: {}, lastSwitch: {}, ...old};
        // Date the old, untimestamped counts once so they can gradually expire
        // across worker restarts. They do not count as recent tab openings.
        if (old && !Number.isFinite(old.since)) await session.set({[HISTORY]: history});
        excludedPages = new Set(settings[EXCLUSIONS] || []);
        report = transient[REPORT] || emptyReport();
        // A previous version could store the obsolete window-selection error
        // or say there were no matches after it had already grouped tabs.
        if (/(?:Choose|Open) a regular browser window\b/i.test(report.summary)) report.summary = '';
        else if (/^No confident project matches\b/.test(report.summary)) report.summary = 'No new matches.';
      }).catch((error) => { initialization = null; throw error; });
      return initialization;
    }

    function write(operation) {
      const result = writes.then(ready).then(operation);
      writes = result.catch(() => {});
      return result;
    }
    function status(windowId) {
      const other = working && sortingWindowId !== windowId;
      const receipt = report.windowId === windowId ? report : emptyReport();
      return {...receipt, mode:'on-demand', scope:'window', running:working, otherWindow:other, prompt,
        stage:working && !other ? progress : undefined};
    }
    async function setWorking(value) {
      if (working === value) return;
      working = value;
      await session.set({projectSortBusy: value});
    }

    const saveHistory = () => session.set({[HISTORY]: history});
    const ownedGroup = (tab) => {
      const placed = history.placed[tab.id];
      return placed && placed.groupId === tab.groupId && placed.windowId === tab.windowId;
    };
    const eligible = (tab) => stablePage(tab) && !manualCorrections?.has(tab.id) && !tab.autoSortExcluded;
    const current = (pass) => pass.scoredAt === pass.changed.size;
    const logFailure = (error) => console.warn('Local project sorting:', error?.message || error);
    const displayedThread = (tab) => tab?.active && stablePage(tab) && pageContent?.rememberViewed &&
      typeof pageContent.messageStatus(tab) === 'boolean';

    async function noteThread(record, tab) {
      if (displayedThread(tab)) record.threadKey = await pageKey(tab.url);
    }

    async function rememberPrevious(previous, windowId) {
      const old = await api.tabs.get(previous.id).catch(() => null);
      if (working || !old || old.active || !stablePage(old) || old.windowId !== windowId ||
          typeof pageContent.messageStatus(old) !== 'boolean' || await pageKey(old.url) !== previous.threadKey) return;
      if (old.groupId >= 0) {
        const [group, archive] = await Promise.all([api.tabGroups.get(old.groupId), local.get('activeCollectionGroups')]);
        if (group.shared || Object.hasOwn(archive.activeCollectionGroups || {}, old.groupId)) return;
      }
      await pageContent.rememberViewed(old);
    }

    async function recordActivation({tabId, windowId}, at) {
      const [tab, win] = await Promise.all([api.tabs.get(tabId).catch(() => null), api.windows.get(windowId).catch(() => null)]);
      const previous = history.active[windowId];
      if (pageContent?.rememberViewed && isWindow(win) && win.focused !== false && tab?.active && !tab.incognito &&
          previous?.threadKey && previous.id !== tabId && at - previous.at >= 1200) {
        // Reading a small excerpt must not block storage writes or postpone the
        // next switch. The reader binds it to the exact URL the user viewed.
        rememberPrevious(previous, windowId).catch(() => {});
      }
      if (!isWindow(win) || win.focused === false || tab?.windowId !== windowId || !canRead(tab)) {
        if (history.active[windowId]) { delete history.active[windowId]; await saveHistory(); }
        return;
      }
      if (previous?.id === tabId) return;
      bump(history.visits, history.lastViewed, String(tabId), MAX_VISITS, at, history.since);
      const elapsed = at - (previous?.at || 0);
      const connected = previous && elapsed >= 300 && elapsed <= MAX_GAP;
      // Deliberate quick returns count as weaker evidence. Skimming a row of
      // tabs using a shortcut does not connect every page in that row.
      if (connected && (elapsed >= 1200 || previous.from === tabId)) {
        const ids = [previous.id, tabId].sort((a, b) => a - b);
        bump(history.edges, history.lastSwitch, ids.join(':'), MAX_EDGES, at, history.since, elapsed >= 1200 ? 1 : 0.65);
      }
      history.active[windowId] = {id: tabId, at, from: connected ? previous.id : null};
      await noteThread(history.active[windowId], tab);
      await saveHistory();
    }

    async function inputFor(windowId, includeLoading = false) {
      const [win, tabs, groups, archive] = await Promise.all([
        api.windows.get(windowId), api.tabs.query({windowId}), api.tabGroups.query({windowId}),
        local.get(['savedTabGroups', 'savedTabCollections', 'activeCollectionGroups'])
      ]);
      if (!isWindow(win)) return null;
      const pages = tabs.filter(tab => eligible(tab) || includeLoading && tab.status === 'loading' &&
        !tab.pendingUrl && canRead(tab) && !tab.autoSortExcluded && !manualCorrections?.has(tab.id));
      const placements = new Set();
      await Promise.all(pages.map(async (tab) => {
        const placed = ownedGroup(tab) ? history.placed[tab.id] : null;
        if (placed && placed.pageKey === await pageKey(tab.url) && placed === history.placed[tab.id]) placements.add(tab.id);
      }));
      const origins = archive.activeCollectionGroups || {};
      if (typeof origins !== 'object' || Array.isArray(origins)) throw new Error('Could not identify open collection groups.');
      const liveGroups = groups.filter((g) => !g.shared && !Object.hasOwn(origins, g.id));
      const permitted = new Set(liveGroups.map((g) => g.id));
      const usable = pages.filter((tab) => tab.groupId < 0 || permitted.has(tab.groupId));
      const visibleIds = new Set(usable.map((tab) => tab.id));
      const subjectGroupIds = [];
      const generatedTitles = new Map();
      const interestContexts = new Map();
      const replayedTitles = new Set();
      const nativeMembers = new Map();
      for (const tab of tabs) {
        if (tab.groupId < 0) continue;
        if (!nativeMembers.has(tab.groupId)) nativeMembers.set(tab.groupId, []);
        nativeMembers.get(tab.groupId).push(tab);
      }
      for (const group of liveGroups) {
        if (group.color !== 'grey' || !group.title) continue;
        const members = nativeMembers.get(group.id) || [];
        if (!members.length || members.some((t) => !visibleIds.has(t.id) || t.autoSortExcluded || history.userGrouped[t.id])) continue;
        // Accept generated labels from current placements or an older release.
        const namedBySorter = members.every((t) => placements.has(t.id) && history.placed[t.id]?.generatedTitle === group.title);
        const replayed = !namedBySorter && model.matchesGeneratedTitle?.({group, tabs:members});
        if (namedBySorter) {
          generatedTitles.set(group.id, history.placed[members[0].id].sourceTitle || group.title);
          for (const tab of members) {
            const placed = history.placed[tab.id];
            if (hasPurpose(placed) && !placed.labelOnly) interestContexts.set(tab.id, placed.interestContext);
          }
        }
        // An extension reload loses session placements. Replay the previous
        // generator across the full group, but never over a recorded edit.
        if (!namedBySorter && members.every(t => !history.placed[t.id] && !history.excluded[t.id]) &&
            titles.needsTopicLabel(group.title, members) && (replayed || model.matchesGeneratedReferenceTitle?.({group, tabs:members}))) {
          replayedTitles.add(group.id);
          generatedTitles.set(group.id, group.title);
        }
        if (namedBySorter && members.every(t => !history.placed[t.id].labelOnly) || replayed) subjectGroupIds.push(group.id);
      }
      const usage = {visits: {}, edges: {}, recent: {}};
      const at = now();
      for (const tab of usable) {
        const seen = history.lastViewed[tab.id];
        const lastAccess = Math.max(seen || 0, tab.lastAccessed || 0);
        if (lastAccess) usage.recent[tab.id] = +freshness(lastAccess, at, 4).toFixed(2);
        if (history.visits[tab.id]) usage.visits[tab.id] =
          +(history.visits[tab.id] * freshness(seen ?? history.since, at, 12)).toFixed(2);
      }
      for (const [key, count] of Object.entries(history.edges)) {
        if (!key.split(':').every((id) => visibleIds.has(Number(id)))) continue;
        const weight = count * freshness(history.lastSwitch[key] ?? history.since, at, 12);
        if (weight >= 0.1) usage.edges[key] = +weight.toFixed(2);
      }
      return {tabs: usable, groups: liveGroups, collections: archive.savedTabCollections || [],
        savedGroups: archive.savedTabGroups || [], usage, reassessGrouped: true, subjectGroupIds, generatedTitles, replayedTitles, interestContexts,
        allGroupTitles: groups.map((group) => group.title),
        ownedTabIds: [...placements].filter(id => visibleIds.has(id) && history.placed[id] && !history.placed[id].labelOnly).sort((a, b) => a - b)};
    }

    function invalidateContent(id, removed = false, frozen = false) {
      if (readingPages && (!readingPages.ids || readingPages.ids.has(id))) readingPages.changed.add(id);
      if (removed) pageContent?.remove(id);
      else pageContent?.invalidate(id, {frozen});
    }

    async function readPages(input, pass, snippets) {
      const readable = input.tabs.filter((t) => !snippets.has(t.id) && !t.discarded && !t.autoSortExcluded);
      for (let i = 0; i < readable.length && current(pass); i += CONTENT_BATCH_SIZE) {
        const batch = readable.slice(i, i + CONTENT_BATCH_SIZE);
        const range = batch.length === 1 ? `tab ${i + 1}` : `tabs ${i + 1}–${i + batch.length}`;
        await stage(`Reading page content, ${range} of ${readable.length}…`, sortStep.read, i / readable.length);
        await Promise.all(batch.map(async (tab) => {
          try {
            const text = await pageContent.read(tab, {refresh: !pass.prepared.has(tab.id)});
            snippets.set(tab.id, typeof text === 'string' ? text.slice(0, 4096) : '');
            if (text && pass.unreadMail.get(tab.id) === tab.url && pageContent.messageStatus(tab) === true) pass.unreadMail.delete(tab.id);
          } catch { snippets.set(tab.id, ''); }
        }));
      }
      input.tabs = input.tabs.map((tab) => snippets.get(tab.id) ? {...tab, pageContent: snippets.get(tab.id)} : tab);
    }

    async function undoUnnamedGroup(groupId, originals, input) {
      const [group, members] = await Promise.all([api.tabGroups.get(groupId).catch(() => null), api.tabs.query({groupId})]);
      if (!group || group.title || !members.length || members.some((t) => !originals.some((a) => a.id === t.id && samePage(a, t)))) return;
      // A manual pass may have drawn a tab from another native group.
      // Restore that membership only if the original group remains intact.
      const origins = (await local.get('activeCollectionGroups')).activeCollectionGroups || {};
      for (const member of members) {
        const previous = originals.find((tab) => tab.id === member.id);
        if (previous.groupId >= 0) {
          const source = await api.tabGroups.get(previous.groupId).catch(() => null);
          const before = input.groups.find((g) => g.id === previous.groupId);
          if (!source || source.shared || source.windowId !== previous.windowId || source.title !== before?.title || Object.hasOwn(origins, source.id)) continue;
          const live = await api.tabs.get(member.id).catch(() => null);
          if (live?.groupId === groupId && samePage(previous, live)) await api.tabs.group({groupId:source.id, tabIds:[member.id]});
        } else {
          const live = await api.tabs.get(member.id).catch(() => null);
          if (live?.groupId !== groupId || !samePage(previous, live)) continue;
          rollbacks.add(member.id);
          try { await api.tabs.ungroup([member.id]); }
          catch (error) { rollbacks.delete(member.id); throw error; }
        }
      }
    }

    function recordChoices(choices, originals, result, moved) {
      for (const choice of choices) {
        moved.add(choice.tabId);
        result.sorted++;
        if (result.assignments.length < 12) result.assignments.push({tabTitle: (originals.get(choice.tabId).title || '').slice(0, 180), project: choice.project, reason: String(choice.reason || '').slice(0, 240)});
      }
    }

    async function applyProject(windowId, project, choices, input, pass, result, moved) {
      if (!current(pass)) return;
      const matches = (groups) => groups.filter((g) => normalized(g.title) === normalized(project));
      const originalTargets = matches(input.groups);
      const reconciled = choices.some(choice => choice.interestContext);
      const [destinations, stored, liveTabs, win] = await Promise.all([
        api.tabGroups.query({windowId}), local.get(reconciled ?
          ['activeCollectionGroups', 'savedTabGroups', 'savedTabCollections'] : 'activeCollectionGroups'),
        api.tabs.query({windowId}), api.windows.get(windowId)
      ]);
      if (!current(pass) || !isWindow(win)) return;
      const targets = matches(destinations);
      const target = targets[0];
      const origins = stored.activeCollectionGroups ?? {};
      const saved = archivedNames(stored.savedTabGroups || [], stored.savedTabCollections || []);
      if (typeof origins !== 'object' || Array.isArray(origins)) throw new Error('Could not identify open collection groups.');
      if (reconciled && saved.has(normalized(project))) return;
      if (targets.length > 1 || originalTargets.length !== targets.length || target &&
          (target.id !== originalTargets[0].id || target.shared || Object.hasOwn(origins, target.id))) return;
      function unchangedMembership(groupId) {
        const expected = input.tabs.filter(tab => (pass.placements.get(tab.id) ?? tab.groupId) === groupId);
        const actual = liveTabs.filter(tab => tab.groupId === groupId);
        return expected.length > 0 && expected.length === actual.length && expected.every(tab => {
          const currentTab = actual.find(member => member.id === tab.id);
          return currentTab && samePage(tab, currentTab) && !manualCorrections?.has(tab.id);
        });
      }
      // If the project was edited or its evidence disappeared during inference,
      // the next pass can re-evaluate the new context.
      if (target) {
        if (reconciled && !unchangedMembership(target.id)) return;
        const originalMembers = input.tabs.filter((t) => t.groupId === target.id);
        if (originalMembers.some((t) => !moved.has(t.id) && !liveTabs.some((live) => live.id === t.id && live.groupId === target.id && samePage(t, live)))) return;
      }
      const originals = new Map(input.tabs.map((t) => [t.id, t]));
      const live = new Map(liveTabs.map((t) => [t.id, t]));
      const subjectMembers = new Set(choices.filter((c) => c.subject === true).map((c) => c.tabId));
      // Consolidate only entire eligible groups with unanimous recommendations.
      // Check the complete native membership again after inference, including
      // protected or newly added tabs that the model never saw.
      const complete = new Set(subjectMembers.size && input.subjectGroupIds.length ? input.subjectGroupIds.filter((id) => {
        const before = input.groups.find((g) => g.id === id);
        const source = destinations.find((g) => g.id === id);
        if (!source || source.shared || source.color !== 'grey' || source.title !== before.title ||
            saved.has(normalized(source.title)) || Object.hasOwn(origins, id)) return false;
        const members = input.tabs.filter((t) => t.groupId === id);
        return members.length > 0 && members.length === liveTabs.filter((t) => t.groupId === id).length &&
          members.every((t) => subjectMembers.has(t.id) && live.get(t.id)?.groupId === id && samePage(t, live.get(t.id)) &&
            !history.excluded[t.id] && !manualCorrections?.has(t.id) && !history.userGrouped[t.id]);
      }) : []);
      const splitSources = new Set();
      for (const choice of choices) {
        if (!choice.interestSplit) continue;
        const id = originals.get(choice.tabId)?.groupId;
        if (!input.subjectGroupIds.includes(id) || !input.generatedTitles.has(id) || splitSources.has(id)) continue;
        const source = destinations.find(group => group.id === id);
        if (!source || source.shared || source.color !== 'grey' || saved.has(normalized(source.title)) || Object.hasOwn(origins, id) ||
            source.title !== input.groups.find(group => group.id === id)?.title || !unchangedMembership(id)) continue;
        const members = liveTabs.filter(tab => tab.groupId === id);
        if (members.every(tab => ownedGroup(tab) && history.placed[tab.id].generatedTitle === source.title &&
            !history.placed[tab.id].labelOnly && !history.userGrouped[tab.id] && !history.excluded[tab.id])) splitSources.add(id);
      }
      const verified = choices.filter((choice) => {
        const tab = live.get(choice.tabId);
        const original = originals.get(choice.tabId);
        if (!tab || tab.groupId !== original.groupId || !samePage(original, tab) || manualCorrections?.has(tab.id)) return false;
        if (choice.verifiedThreadMove) {
          const source = destinations.find(group => group.id === tab.groupId);
          const placement = input.mailSources?.get(tab.id);
          return !!placement && placement === history.placed[tab.id] && ownedGroup(tab) && !history.userGrouped[tab.id] &&
            !history.excluded[tab.id] && eligible(tab) && pageContent?.messageStatus?.(tab) === true &&
            source?.title === placement.generatedTitle && source?.color === 'grey' && !source.shared &&
            !Object.hasOwn(origins, source.id) && target && target.id !== source.id && target.title === choice.project &&
            unchangedMembership(source.id) && unchangedMembership(target.id);
        }
        if (choice.interestSplit && tab.groupId >= 0) return splitSources.has(tab.groupId);
        if (choice.subject === true && tab.groupId >= 0) return complete.has(tab.groupId);
        if (!eligible(tab)) return false;
        if (tab.groupId === -1) return true;
        const source = destinations.find((group) => group.id === original.groupId);
        const before = input.groups.find((group) => group.id === original.groupId);
        return source && !source.shared && !Object.hasOwn(origins, source.id) && source.title === before?.title && source.id !== target?.id;
      });
      const moving = new Set(verified.map((choice) => choice.tabId));
      const keptSources = new Set(liveTabs.filter((tab) => !moving.has(tab.id)).map((tab) => tab.groupId));
      const safe = verified.filter((choice) => {
        const source = originals.get(choice.tabId).groupId;
        return source < 0 || keptSources.has(source) || complete.has(source) || choice.verifiedThreadMove === true ||
          (choice.interestSplit && splitSources.has(source));
      });
      // A new inferred group needs a pair. An already grouped singleton
      // can get its own destination to correct a mixed-purpose group.
      const known = input.savedGroups.some((g) => normalized(g.title) === normalized(project)) ||
        input.collections.some((c) => normalized(c.title) === normalized(project) || (c.groups || []).some((g) => normalized(g.title) === normalized(project)));
      if (!safe.length || !current(pass)) return;
      if (!target && !known && safe.length === 1 &&
          !(safe[0].interestSplit && splitSources.has(originals.get(safe[0].tabId).groupId))) return;
      // Rename one whole group in place first. The destination survives a
      // failed second operation, and the next pass can finish the merge.
      if (!target && complete.size) {
        const [anchor] = complete;
        const renamed = await api.tabGroups.update(anchor, {title: project});
        if (renamed.title !== project || renamed.windowId !== windowId) return;
        const staying = safe.filter((choice) => originals.get(choice.tabId).groupId === anchor);
        const joining = safe.filter((choice) => originals.get(choice.tabId).groupId !== anchor);
        // Preserve evidence that the extension created this group across its
        // own rename. Subsequent sorts can still repair its school/personal split.
        if (input.generatedTitles.has(anchor)) await write(async () => {
          const oldTitle = input.groups.find(g => g.id === anchor)?.title;
          for (const choice of staying) {
            const placed = history.placed[choice.tabId];
            if (placed?.groupId !== anchor || placed.generatedTitle !== oldTitle) continue;
            placed.generatedTitle = project;
            delete placed.sourceTitle;
            if (hasPurpose(choice)) placed.interestContext = choice.interestContext;
          }
          input.generatedTitles.set(anchor, project);
          await saveHistory();
        });
        try {
          if (joining.length && current(pass)) {
            const updated = {...input, groups: input.groups.map((group) => group.id === anchor ? renamed : group),
              subjectGroupIds: input.subjectGroupIds.filter((id) => id !== anchor)};
            await applyProject(windowId, project, joining, updated, pass, result, moved);
          }
        } finally {
          recordChoices(staying, originals, result, moved);
        }
        return;
      }
      const ids = safe.map((choice) => choice.tabId);
      // A user's intervening move/navigation must never become our placement,
      // even if the tab moves away and comes back before tabs.group resolves.
      const events = new Map(ids.map((id) => [id, {seenGroup: null, interrupted: false}]));
      for (const [id, watch] of events) placing.set(id, watch);
      try {
        const groupId = await api.tabs.group(target ? {groupId: target.id, tabIds: ids} : {createProperties: {windowId}, tabIds: ids});
        if (!target) {
          try { await api.tabGroups.update(groupId, {title: project, color: 'grey'}); }
          catch (error) {
            await undoUnnamedGroup(groupId, safe.map((c) => originals.get(c.tabId)), input);
            throw error;
          }
        }
        const generated = !target || input.tabs.some((t) => t.groupId === groupId && history.placed[t.id]?.generatedTitle === project);
        await write(async () => {
          const restoredKeys = new Set();
          await Promise.all(safe.map(async choice => {
            const id = choice.tabId;
            const original = originals.get(id);
            const [liveTab, key] = await Promise.all([
              api.tabs.get(id).catch(() => null), pageKey(original.url)
            ]);
            const watch = events.get(id);
            if (!watch.interrupted && (watch.seenGroup === null || watch.seenGroup === groupId) &&
                liveTab?.groupId === groupId && samePage(original, liveTab)) {
              const originalTitle = input.generatedTitles.get(groupId) || safe[0].sourceTitle;
              history.placed[id] = {windowId, groupId, pageKey: key, ...(generated ? {generatedTitle: project} : {}),
                ...(generated && hasPurpose(choice) ? {interestContext:choice.interestContext} : {}),
                ...(generated && originalTitle && originalTitle !== project ? {sourceTitle: originalTitle} : {})};
              pass.placements.set(id, groupId);
              if (history.excluded[id] || excludedPages.has(key)) result.reconsidered++;
              delete history.excluded[id];
              if (excludedPages.has(key)) restoredKeys.add(key);
            }
          }));
          // A one-time sort reconsiders pages previously left ungrouped.
          if (restoredKeys.size) {
            const next = new Set([...excludedPages].filter((key) => !restoredKeys.has(key)));
            await local.set({[EXCLUSIONS]: [...next]});
            excludedPages = next;
          }
          await saveHistory();
        });
      } finally {
        for (const id of ids) placing.delete(id);
      }
      recordChoices(safe, originals, result, moved);
    }

    async function sortWindow(windowId, result) {
      const changed = new Set();
      const moved = new Set();
      const snippets = new Map();
      readingPages = {ids: null, changed};
      try {
        let input = await inputFor(windowId, Boolean(pageContent?.prepare));
        if (!input) throw new Error('Use Sort tabs in a regular browser window.');
        const unreadMail = new Map(input.tabs.filter(tab => typeof pageContent?.messageStatus?.(tab) === 'boolean')
          .map(tab => [tab.id, tab.url]));
        let prepared = new Set();
        const preparation = pageContent?.prepare?.(input.tabs, (done, total) => stage(
          `Waiting for sleeping or loading pages and email threads · ${done} of ${total} checked`, sortStep.scan, done / total));
        if (preparation) {
          prepared = await preparation;
          await stage('Checking which tabs finished loading in this window…', sortStep.scan);
          // A restored tab can change its title as Gmail renders the thread.
          // Read the actual window again before scoring any such changes.
          changed.clear();
          input = await inputFor(windowId);
          if (!input) return;
        } else input.tabs = input.tabs.filter(eligible);
        result.windowsChecked++;
        const ids = new Set(input.tabs.map((tab) => tab.id));
        readingPages.ids = ids;
        for (const id of changed) if (!ids.has(id)) changed.delete(id);
        let first = true;
        while (true) {
          // Even a changed example that was never a candidate must not
          // influence another page. Re-rank the remaining pages; a chat
          // updating its title repeatedly can invalidate only one tab.
          const pass = {changed, scoredAt: changed.size, prepared, unreadMail, placements:new Map()};
          const tabs = input.tabs.filter((tab) => ids.has(tab.id) && !changed.has(tab.id));
          const usage = changed.size ? {...input.usage, edges: Object.fromEntries(
            Object.entries(input.usage.edges).filter(([edge]) => !edge.split(':').some((id) => changed.has(Number(id))))
          )} : input.usage;
          const before = moved.size;
          await scoreWindow(windowId, pass, result, {...input, tabs, usage}, moved, snippets, first);
          first = false;
          if (current(pass)) {
            if (unreadMail.size) {
              const live = await api.tabs.query({windowId});
              result.unreadGmail += live.filter(tab => !tab.incognito && !tab.pinned && !tab.pendingUrl && unreadMail.get(tab.id) === tab.url).length;
            }
            return;
          }
          await stage(`Rechecking this window after ${changed.size} tab${changed.size === 1 ? '' : 's'} changed…`, sortStep.scan);
          // If native state already changed, rank against the actual new
          // memberships. Each retry drops at least one original tab.
          if (moved.size > before) {
            input = await inputFor(windowId);
            if (!input) return;
          }
        }
      } finally { readingPages = undefined; }
    }

    // An earlier label still denotes its own live group unless another
    // native or archived group owns it, or two groups claim the same alias.
    function resolvePreviousTitles(input, choices) {
      const occupied = archivedNames(input.savedGroups, input.collections);
      for (const name of input.allGroupTitles) occupied.add(normalized(name));
      const sources = new Map();
      for (const group of input.groups) {
        const source = normalized(input.generatedTitles.get(group.id));
        if (source && !occupied.has(source)) sources.set(source, sources.has(source) ? null : group.title);
      }
      return choices.map(choice => {
        const display = sources.get(normalized(choice?.project));
        return display ? {...choice, project:display, plannerLabel:choice.project} : choice;
      });
    }

    async function shortTitles(windowId, input, choices, pass, result) {
      const aliases = new Map();
      const reserved = new Set();
      const saved = archivedNames(input.savedGroups, input.collections);
      const native = new Set(input.allGroupTitles.map(normalized));
      const byName = new Map();
      const interestsInUse = new Set(choices.filter(choice => choice.interestContext).map(choice => normalized(choice.project)));
      const tabs = new Map(input.tabs.map((tab) => [tab.id, tab]));
      for (const {tabId, project} of choices) {
        if (typeof project !== 'string' || !project.trim() || !tabs.has(tabId)) continue;
        const name = project.trim().slice(0,100);
        if (!byName.has(name)) byName.set(name, []);
        byName.get(name).push(tabs.get(tabId));
      }
      for (const key of [...saved, ...native, ...[...byName.keys()].map(normalized)]) reserved.add(key);
      const sourceCounts = new Map();
      for (const source of input.generatedTitles.values()) {
        const key = normalized(source);
        sourceCounts.set(key, (sourceCounts.get(key) || 0) + 1);
      }
      for (const [id, source] of input.generatedTitles) {
        const group = input.groups.find((entry) => entry.id === id);
        const sourceKey = normalized(source);
        const displayKey = normalized(group.title);
        // The new purpose decision owns its destination. An old alias must
        // not reconnect a class project to a personal group.
        const freeSource = !native.has(sourceKey) && !saved.has(sourceKey) && !interestsInUse.has(sourceKey);
        if (freeSource) aliases.set(sourceKey, sourceCounts.get(sourceKey) === 1 ? group.title : null);
        const members = input.tabs.filter((tab) => tab.groupId === id);
        if (!titles.needsTopicLabel(group.title, members) || saved.has(sourceKey) || saved.has(displayKey) || !current(pass) ||
            input.allGroupTitles.filter(title => normalized(title) === displayKey).length !== 1) continue;
        // A subject merge is already replacing this whole group's name.
        if (members.every(tab => choices.some(choice => choice.tabId === tab.id && choice.subject &&
            normalized(choice.project) !== displayKey && normalized(choice.project) !== sourceKey))) continue;
        const available = new Set(reserved);
        available.delete(displayKey);
        const shorter = titles.shorten(titles.needsTopicLabel(source, members) ? source : group.title, members, available);
        if (shorter === group.title) continue;
        const replayed = input.replayedTitles.has(id);
        await stage(`Checking whether “${group.title}” can be shortened to “${shorter}”…`, sortStep.review, .9);
        const renamed = await applySafely(async () => {
          const [live, actual, stored] = await Promise.all([
            api.tabGroups.query({windowId}), api.tabs.query({groupId:id}),
            local.get(['activeCollectionGroups', 'savedTabGroups', 'savedTabCollections'])
          ]);
          const target = live.find((entry) => entry.id === id);
          const nowSaved = archivedNames(stored.savedTabGroups || [], stored.savedTabCollections || []);
          if (!current(pass) || !target || target.shared || target.color !== 'grey' || target.title !== group.title ||
              nowSaved.has(displayKey) || nowSaved.has(sourceKey) || nowSaved.has(normalized(shorter)) ||
              Object.hasOwn(stored.activeCollectionGroups || {}, id) || live.some(g => g.id !== id && normalized(g.title) === normalized(shorter)) ||
              actual.length !== members.length || actual.some((tab) => manualCorrections?.has(tab.id) || history.userGrouped[tab.id] ||
                (replayed ? history.placed[tab.id] || history.excluded[tab.id] :
                  !ownedGroup(tab) || history.placed[tab.id].generatedTitle !== group.title) ||
                !members.some((old) => old.id === tab.id && samePage(old, tab)))) return false;
          const updated = await api.tabGroups.update(id, {title: shorter});
          if (updated.title !== shorter) return false;
          await write(async () => {
            for (const tab of actual) {
              if (replayed && !history.placed[tab.id]) {
                // The replay proves the previous title, not a tab placement.
                history.placed[tab.id] = {groupId:id, windowId, pageKey:await pageKey(tab.url), labelOnly:true};
              }
              if (ownedGroup(tab)) {
                history.placed[tab.id].generatedTitle = shorter;
                history.placed[tab.id].sourceTitle = source;
              }
            }
            await saveHistory();
          });
          return true;
        });
        if (!renamed) continue;
        input.groups = input.groups.map((entry) => entry.id === id ? {...entry, title:shorter} : entry);
        aliases.set(displayKey, shorter);
        if (freeSource && sourceCounts.get(sourceKey) === 1) aliases.set(sourceKey, shorter);
        reserved.add(normalized(shorter));
        result.renamed = (result.renamed || 0) + 1;
      }
      for (const [name, members] of byName) {
        const key = normalized(name);
        if (!titles.needsTopicLabel(name, members) || aliases.has(key) || native.has(key) || saved.has(key)) continue;
        const shorter = titles.shorten(name, members, reserved);
        aliases.set(key, shorter);
        reserved.add(normalized(shorter));
      }
      return aliases;
    }

    async function scoreWindow(windowId, pass, result, input, moved, snippets, first) {
      const reviewable = new Set(input.subjectGroupIds);
      const candidates = new Map(input.tabs.filter((tab) => !moved.has(tab.id) &&
        (eligible(tab) || reviewable.has(tab.groupId))).map((tab) => [tab.id, tab]));
      const eligibleCount = candidates.size;
      if (!eligibleCount) return;
      if (first) result.considered += eligibleCount;
      if (pageContent) await readPages(input, pass, snippets);
      if (!current(pass)) return;
      // A generated placement is provisional when the exact conversation now has
      // a readable body. Keep the real membership for live checks before moving.
      const mailSources = new Map();
      for (const id of input.ownedTabIds) {
        const tab = candidates.get(id);
        const placed = history.placed[id];
        const source = tab && input.groups.find(group => group.id === tab.groupId);
        if (source?.color === 'grey' && placed?.generatedTitle === source.title && ownedGroup(tab) &&
            !history.userGrouped[id] && !history.excluded[id] && snippets.get(id) && pageContent?.messageStatus?.(tab) === true) {
          mailSources.set(id, placed);
        }
      }
      input.mailSources = mailSources;
      const modelTabs = mailSources.size ? input.tabs.map(tab => mailSources.has(tab.id) ? {...tab, groupId:-1} : tab) : input.tabs;
      const excerpts = modelTabs.filter(tab => tab.pageContent).length;
      const tabCount = `${modelTabs.length} tab${modelTabs.length === 1 ? '' : 's'}`;
      await stage(`Checking languages for ${tabCount} · ${excerpts} with page text`, sortStep.prepare);
      const translated = language ? await language.prepare(modelTabs, (lang, start, end, total) =>
        stage(`Translating ${lang} text locally · samples ${start}–${end} of ${total}`, sortStep.prepare)) : modelTabs;
      const modelInput = {...input, reassessmentMailIds:[...mailSources.keys()], tabs:translated};
      if (!current(pass)) return;
      const texts = model.texts(modelInput);
      if (rules.some(rule => rule.topic)) texts.push(...rules.filter(rule => rule.topic).map(rule => rule.topic), ...modelInput.tabs.map(instructions.documentText));
      await stage(`Checking cached text analysis for ${tabCount} on this device…`, sortStep.embed);
      const multilingual = texts.e5Texts?.length || texts.e5Texts?.size;
      const vectors = texts.length ? await semantic.embed(texts, {
        onBatch:(done, total) => stage(done ? `MiniLM · ${done} of ${total} new text samples analyzed` :
          `Preparing MiniLM to analyze ${total} new text samples…`, sortStep.embed, (multilingual ? .5 : 1) * done / total),
        onSecondaryBatch:(done, total) => stage(done ? `Multilingual E5 · ${done} of ${total} new text samples analyzed` :
          `Preparing multilingual E5 to analyze ${total} new text samples…`, sortStep.embed, .5 + .5 * done / total)
      }) : new Map();
      if (!current(pass)) return;
      const readableBodies = new Map(modelTabs.filter(tab => tab.pageContent &&
        normalized(tab.pageContent) !== normalized(tab.title)).map(tab => [tab.id, tab.pageContent]));
      const evidence = {...modelInput, vectors, sortingIntent:pendingPrompt, readableBodies};
      const review = {
        onWindowReview:(count, secondPass) => stage(secondPass ?
          `TabCrew is rechecking ${count} tabs in reverse order on this device…` :
          `Waiting for TabCrew to group ${count} tabs on this device…`, sortStep.review, secondPass ? .5 : 0),
        onProgress:(done, total) => stage(done ? `Qwen · ${done} of ${total} tab pairs checked on this device` :
          `Starting Qwen to check ${total} tab pairs on this device…`, sortStep.compare, done / total)
      };
      await stage(`Comparing topics and recent tab switches across ${tabCount}…`, sortStep.compare);
      const proposed = model.planAsync ? await model.planAsync(evidence, review) : model.plan(evidence);
      if (!current(pass)) return;
      await stage(rules.length ? `Applying ${rules.length} sorting instruction${rules.length === 1 ? '' : 's'} to eligible tabs…` :
        'Checking suggested groups against existing groups and saved names…', sortStep.review, .75);
      const contextTabs = mailSources.size ?
        modelInput.tabs.map(tab => ({...tab, groupId:candidates.get(tab.id)?.groupId ?? tab.groupId})) : modelInput.tabs;
      const defaults = interests.reconcile({...input, tabs:contextTabs}, resolvePreviousTitles(input, proposed));
      const custom = instructions.match(rules.length ? contextTabs.filter(tab => tab.groupId < 0 || reviewable.has(tab.groupId)) : [], rules, vectors);
      const choices = [...custom.values(), ...defaults.filter(choice => !custom.has(choice.tabId))];
      if (review.fallback) result.usedBaseline = true;
      const aliases = rules.length ? new Map() : await shortTitles(windowId, input, choices, pass, result);
      const accepted = new Map();
      const names = new Map(input.groups.map((group) => [group.id, normalized(group.title)]));
      for (const choice of choices) {
        const tab = candidates.get(choice.tabId);
        if (!tab || accepted.has(tab.id) || typeof choice.project !== 'string' || !choice.project.trim()) continue;
        const sourceTitle = choice.project.trim().slice(0, 100);
        const key = normalized(sourceTitle);
        const project = aliases.has(key) ? aliases.get(key) : sourceTitle;
        if (!project) continue;
        if (mailSources.has(tab.id)) {
          if (!choice.verifiedThreadMove || !input.groups.some(group => group.title === project)) continue;
        } else if (tab.groupId >= 0 && (choice.subject === true ? !reviewable.has(tab.groupId) : !eligible(tab))) continue;
        if (tab.groupId >= 0 && names.get(tab.groupId) === normalized(project)) continue;
        accepted.set(tab.id, {...choice, project, ...(sourceTitle !== project ? {sourceTitle} : {})});
      }
      // A project can have several outgoing recommendations. Keep an established
      // group intact when every one of its known members would otherwise leave.
      const keptSources = new Set(input.tabs.filter((t) => !accepted.has(t.id)).map((t) => t.groupId));
      const byProject = new Map();
      for (const [id, choice] of accepted) {
        const source = candidates.get(id).groupId;
        if (source >= 0 && !keptSources.has(source) && !choice.verifiedThreadMove && !(choice.subject === true && reviewable.has(source))) continue;
        if (!byProject.has(choice.project)) byProject.set(choice.project, []);
        byProject.get(choice.project).push(choice);
      }
      let updated = 0;
      for (const [project, choices] of byProject) {
        const group = `Group ${updated + 1} of ${byProject.size} · ${project}`;
        await stage(`${group} · checking and grouping ${choices.length} tab${choices.length === 1 ? '' : 's'}…`,
          sortStep.apply, updated / byProject.size);
        await writes;
        if (!current(pass)) return;
        const before = result.sorted;
        await applySafely(() => applyProject(windowId, project, choices, input, pass, result, moved));
        updated++;
        await stage(`${group} · ${result.sorted - before} of ${choices.length} tabs sorted`, sortStep.apply, updated / byProject.size);
      }
      if (!byProject.size) await stage('No new tab moves needed.', sortStep.apply);
    }

    async function run(windowId, nextPrompt) {
      await writes;
      const result = {...emptyReport(), windowId, windowsChecked: 0, considered: 0, reconsidered: 0, unreadGmail: 0};
      let failure;
      try {
        progress = undefined;
        await setWorking(true);
        await stage('Finding eligible tabs and existing groups in this window…', sortStep.scan);
        if (nextPrompt !== prompt) {
          await local.set({projectSortPrompt:nextPrompt});
          prompt = nextPrompt;
        }
        try {
          await sortWindow(windowId, result);
        } catch (error) {
          failure = error;
        }
        await stage(`Saving this window’s results · ${result.sorted} of ${result.considered} tabs sorted`, sortStep.save);
        const reviewed = `Reviewed ${result.considered} tab${result.considered === 1 ? '' : 's'}.`;
        result.summary = result.sorted ? `Sorted ${result.sorted} tab${result.sorted === 1 ? '' : 's'} in this window. ${reviewed}` :
          result.considered ? `${reviewed} No new matches.` : 'No eligible tabs to sort.';
        if (result.renamed) result.summary += ` Shortened ${result.renamed} group name${result.renamed === 1 ? '' : 's'}.`;
        if (result.reconsidered) {
          result.summary += ` Included ${result.reconsidered} previously ungrouped tab${result.reconsidered === 1 ? '' : 's'}.`;
        }
        if (failure) result.summary = `Sorting could not finish in this window. Sorted ${result.sorted} before stopping. ${failure.message || failure}`;
        if (result.unreadGmail) result.summary += ` Couldn’t read the message body in ${result.unreadGmail} Gmail conversation${result.unreadGmail === 1 ? '' : 's'}.`;
        if (result.usedBaseline) result.summary += ' Used the smaller local model where the deeper comparison couldn’t finish.';
        result.lastRun = now();
        if (!result.assignments.length && report.windowId === windowId) result.assignments = report.assignments;
        report = result;
        await session.set({[REPORT]: result});
        if (failure) throw new Error(result.summary);
        await stage(result.summary, sortStep.save, 1);
      } finally {
        await setWorking(false);
      }
    }

    function requestSort(windowId, nextPrompt = prompt) {
      if (pending && sortingWindowId !== windowId) throw new Error('Sorting another window. Try again when it finishes.');
      if (pending && nextPrompt !== pendingPrompt) throw new Error('A sort is already running. Apply your new instructions when it finishes.');
      if (!pending) {
        rules = instructions.parse(nextPrompt);
        sortingWindowId = windowId;
        pendingPrompt = nextPrompt;
        manualCorrections = new Set();
        pending = run(windowId, nextPrompt).finally(() => {
          manualCorrections = null;
          pending = undefined;
          pendingPrompt = undefined;
        });
      }
      return pending;
    }

    async function handle(message, sender) {
      const windowId = sender?.tab?.windowId ?? message.windowId ?? (await api.windows.getLastFocused()).id;
      if (!Number.isInteger(windowId) || windowId < 0) throw new Error('Reopen the sidebar in a regular browser window.');
      await ready();
      if (message.action === 'status') await writes;
      else if (message.action === 'sortNow') await requestSort(windowId, message.prompt);
      else throw new Error('Unknown local sorting command.');
      return status(windowId);
    }

    api.runtime.onMessage.addListener((message, sender, respond) => {
      if (message?.type !== 'project-sort' || sender.id !== api.runtime.id) return false;
      handle(message, sender).then((result) => respond({ok: true, result}), (error) => respond({ok: false, error: error.message}));
      return true;
    });
    api.tabs.onActivated.addListener((event) => {
      const at = now();
      write(() => recordActivation(event, at)).catch(logFailure);
    });
    api.tabs.onUpdated.addListener((id, changes, tab) => {
      if (tab.incognito) return;
      const navigated = Object.hasOwn(changes, 'url') || Object.hasOwn(changes, 'pendingUrl');
      if (navigated || changes.status === 'loading' || 'title' in changes || 'pinned' in changes ||
          'discarded' in changes || ('groupId' in changes && !placing.has(id))) invalidateContent(id);
      else if ('frozen' in changes) invalidateContent(id, false, changes.frozen);
      const ungrouped = changes.groupId === -1 && !rollbacks.delete(id);
      const regrouped = changes.groupId >= 0;
      const watch = placing.get(id);
      if (!watch && (ungrouped || regrouped)) manualCorrections?.add(id);
      if (watch) {
        if (navigated || ungrouped || regrouped && watch.seenGroup !== null && watch.seenGroup !== changes.groupId) watch.interrupted = true;
        if (regrouped) watch.seenGroup = changes.groupId;
      }
      if (navigated || ungrouped || regrouped) write(async () => {
        const placed = history.placed[id];
        // Preserve a person's explicit regroup even when its grey title
        // happens to match a name generated by an older release.
        if (regrouped && !watch && placed?.groupId !== changes.groupId) history.userGrouped[id] = true;
        if (placed && (navigated || ungrouped || regrouped && changes.groupId !== placed.groupId)) delete history.placed[id];
        // Some browsers report a temporary ungroup while moving between two
        // groups. Respect the final membership before recording an exclusion.
        if (ungrouped) {
          const currentTab = await api.tabs.get(id).catch(() => null);
          if (currentTab?.groupId !== -1) return;
          history.excluded[id] = true;
        }
        if (regrouped && !watch) delete history.excluded[id];
        if (navigated) {
          forgetActivity(history, id);
          // A reused tab can now contain a completely different task. Wait
          // for its committed URL; the exact page still has its saved hash.
          if (!ungrouped && history.excluded[id] && changes.url && changes.url === tab.url &&
              !excludedPages.has(await pageKey(changes.url))) delete history.excluded[id];
        }
        await saveHistory();

        // Keep explicit ungrouping across browser restarts without persisting
        // a browsing log. Grouping this exact page again reverses the decision.
        if (!canRead(tab) || !(ungrouped || regrouped && !watch && excludedPages.size)) return;
        const key = await pageKey(tab.url);
        const changed = ungrouped ? !excludedPages.has(key) : excludedPages.has(key);
        if (!changed) return;
        const next = new Set(excludedPages);
        if (ungrouped) next.add(key);
        else next.delete(key);
        if (next.size > 300) next.delete(next.values().next().value);
        await local.set({[EXCLUSIONS]: [...next]});
        excludedPages = next;
      }).catch(logFailure);
      // Opening a thread from the inbox keeps the same tab ID. Associate the
      // confirmed displayed URL with the focused tab, without reading its DOM.
      if ((navigated || changes.status === 'complete') && displayedThread(tab)) write(async () => {
        const [live, win] = await Promise.all([api.tabs.get(id).catch(() => null), api.windows.get(tab.windowId).catch(() => null)]);
        if (!displayedThread(live) || live.url !== tab.url || live.windowId !== tab.windowId || !isWindow(win) || win.focused === false) return;
        const record = history.active[tab.windowId];
        const active = record?.id === id ? record : {id, at:now()};
        await noteThread(active, live);
        history.active[tab.windowId] = active;
        await saveHistory();
      }).catch(logFailure);
    });
    api.windows.onFocusChanged?.addListener((id) => {
      const at = now();
      // A previous window's tab was not being used while another window/app
      // had focus. End that observation before recording another switch.
      write(async () => {
        for (const key of Object.keys(history.active)) {
          if (Number(key) !== id) delete history.active[key];
        }
        if (id >= 0) {
          const [win, tabs] = await Promise.all([api.windows.get(id).catch(() => null), api.tabs.query({windowId: id, active: true})]);
          const activeTab = tabs[0];
          if (isWindow(win) && win.focused !== false && canRead(activeTab) && history.active[id]?.id !== activeTab.id) {
            bump(history.visits, history.lastViewed, String(activeTab.id), MAX_VISITS, at, history.since);
            history.active[id] = {id: activeTab.id, at};
            await noteThread(history.active[id], activeTab);
          }
        }
        await saveHistory();
      }).catch(logFailure);
    });
    function forgetTabIdentity(id) {
      invalidateContent(id, true);
      const watch = placing.get(id);
      if (watch) watch.interrupted = true;
      write(async () => {
        forgetActivity(history, id);
        delete history.excluded[id];
        delete history.placed[id];
        delete history.userGrouped[id];
        rollbacks.delete(id);
        await saveHistory();
      }).catch(logFailure);
    }
    api.tabs.onRemoved.addListener(forgetTabIdentity);
    api.tabs.onReplaced?.addListener((added, removed) => {
      forgetTabIdentity(removed);
      forgetTabIdentity(added);
    });
    api.tabs.onDetached?.addListener((id) => {
      invalidateContent(id);
      const watch = placing.get(id);
      if (watch) watch.interrupted = true;
      write(async () => {
        if (!history.placed[id]) return;
        delete history.placed[id];
        await saveHistory();
      }).catch(logFailure);
    });
    api.windows.onRemoved.addListener((id) => {
      write(async () => { delete history.active[id]; await saveHistory(); }).catch(logFailure);
    });
    ready().catch(logFailure);
    return {handle};
  }

  globalThis.ProjectSorter = {install};
  if (typeof module !== 'undefined' && module.exports) module.exports = {install};
})();
