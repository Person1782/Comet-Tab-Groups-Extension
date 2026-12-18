// Runs in the isolated world of a single top-level page. Keep this function
// self-contained because chrome.scripting serializes it before injecting it.
function collectPageExcerpt(expectedUrl, expiresAt) {
  const url = location.href;
  const empty = {url, text: ''};
  if (Date.now() >= expiresAt || url !== expectedUrl || !document.body || !/^https?:/.test(location.protocol)) return empty;
  const privateElements = 'form,input,textarea,select,[hidden],[inert],[aria-hidden="true"],[role="textbox"],' +
    '[contenteditable]:not([contenteditable="false"])';
  const omit = privateElements + ',script,style,template,noscript,nav,aside,footer,button,dialog,iframe,canvas,svg,' +
    '[role="navigation"],[role="menu"],[role="menubar"],[role="toolbar"],[role="banner"],[role="dialog"],[role="search"]';
  function visible(element) {
    const s = getComputedStyle(element);
    return s.display !== 'none' && s.visibility !== 'hidden' && s.visibility !== 'collapse' && s.opacity !== '0' &&
      s.contentVisibility !== 'hidden';
  }
  const normalize = (text) => (text || '').slice(0, 1800).replace(/\s+/g, ' ').trim();
  if (document.body.closest(omit) || !visible(document.body)) return empty;
  if (location.hostname === 'mail.google.com') {
    const threadOmit = omit + ',blockquote,.gmail_quote,.gmail_quote_container,.gmail_signature,' +
      '[data-smartmail="gmail_signature"],[data-smartmail="gmail_quote"]';
    function shown(element) {
      if (element.closest(threadOmit)) return false;
      for (let ancestor = element; ancestor; ancestor = ancestor.parentElement) {
        if (!visible(ancestor)) return false;
      }
      return true;
    }
    function readMessage(element, limit) {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
          return node.matches(threadOmit) || !visible(node) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
        }
      });
      let result = '';
      for (let node, count = 0; count < 500 && result.length < limit && (node = walker.nextNode()); count++) {
        const text = normalize(node.nodeValue);
        if (text) result += (result ? ' ' : '') + text;
      }
      return result.slice(0, limit);
    }
    const main = [...document.querySelectorAll('[role="main"], main')].find(shown) || document.body;
    const subject = [...main.querySelectorAll('h2.hP, h2[data-thread-perm-id], [role="heading"].hP')].find(shown);
    const bodies = [...main.querySelectorAll('.a3s, [data-message-id] [role="document"], [data-legacy-message-id] [role="document"]')]
      .filter((node) => shown(node) && !node.parentElement?.closest('.a3s, [role="document"]')).slice(-3).reverse();
    // Read newest visible replies first. Quotes, signatures, compose boxes,
    // recipient lists and other threads never become topic evidence.
    const messages = bodies.map((node) => readMessage(node, 900)).filter(Boolean);
    const parts = [subject && readMessage(subject, 220), ...messages];
    return {url, text: parts.filter(Boolean).join(' ').slice(0, 1800), waitingForMessage: !messages.length};
  }
  // Google Docs draws its document on a canvas but often exposes the
  // document outline as readable HTML. Prefer those actual section headings.
  const docs = location.hostname === 'docs.google.com' && location.pathname.startsWith('/document/');
  const outline = docs && document.querySelector('[role="treeitem"]')?.closest('[role="tree"]');
  let root = outline || document.querySelector('main, [role="main"], article') || document.body;
  for (let parent = root; parent && parent !== document.body; parent = parent.parentElement) {
    if (parent.matches(outline ? privateElements : omit) || !visible(parent)) { root = document.body; break; }
  }

  const headings = [];
  const paragraphs = [];
  const seen = new Set();
  let bodyLength = 0;
  let visited = 0;
  let node = root;
  let heading = null;
  let headingText = '';
  function finishHeading() {
    const text = normalize(headingText).slice(0, 150);
    if (text && !seen.has(text) && headings.length < 4) {
      headings.push(text);
      seen.add(text);
    }
    heading = null;
    headingText = '';
  }
  // Walk visible text nodes without copying a whole document or causing a
  // full-page innerText layout. Skipping a subtree also skips editable values.
  while (node && visited++ < 1600 && bodyLength < 1600) {
    let descend = false;
    if (node.nodeType === Node.ELEMENT_NODE) {
      descend = !node.matches(omit) && visible(node);
      if (descend && !heading && node.matches('h1,h2,h3,[role="heading"],#productTitle')) heading = node;
      if (descend && root === outline && node.matches('[role="treeitem"]')) {
        const label = normalize(node.getAttribute('aria-label')).slice(0, 150);
        if (label && !seen.has(label) && !/^tab \d+\b/i.test(label) && headings.length < 6) {
          headings.push(label);
          seen.add(label);
        }
      }
    } else if (node.nodeType === Node.TEXT_NODE) {
      const part = normalize(node.nodeValue);
      if (part && heading) headingText = (headingText + ' ' + part).slice(0, 180);
      else if (part.length >= 3 && !seen.has(part)) {
        seen.add(part);
        paragraphs.push(part.slice(0, 420));
        bodyLength += paragraphs.at(-1).length + 1;
      }
    }
    if (descend && node.firstChild) { node = node.firstChild; continue; }
    while (node && node !== root && !node.nextSibling) {
      if (node === heading) finishHeading();
      node = node.parentNode;
    }
    if (node === heading) finishHeading();
    node = !node || node === root ? null : node.nextSibling;
  }
  if (heading) finishHeading();
  const description = normalize(document.querySelector('meta[name="description"], meta[property="og:description"]')?.content).slice(0, 220);
  const parts = [...headings];
  if (description && !seen.has(description)) parts.push(description);
  return {url, text: parts.concat(paragraphs).join(' ').slice(0, 1800)};
}

globalThis.LocalPageContent = (() => {
  const pause = (ms) => new Promise(resolve => setTimeout(resolve, ms));
  // Match only a conversation. A discarded mailbox or editable draft has
  // no thread evidence, so it does not need a background reload.
  function gmail(url) {
    try { return new URL(url).hostname === 'mail.google.com'; }
    catch { return false; }
  }
  function isThread(url) {
    const address = new URL(url);
    if (/(?:[?&#]|^)compose=|[?&]view=cm(?:&|$)/i.test(url)) return false;
    const route = address.hash.slice(1).split('?')[0];
    return /^(?:inbox|all|starred|snoozed|sent|important|spam|trash|scheduled)\/[^/]+\/?$/.test(route) ||
      /^(?:label|search|category)\/.+\/[^/]+\/?$/.test(route) || /^(?:thread|msg)-[af]:[^/]+$/.test(route) ||
      address.searchParams.has('th');
  }
  function create({api, now = Date.now, timeoutMs = 4500, loadTimeoutMs = 8000, windowTimeoutMs = 20000,
    viewedTtlMs = 15 * 60 * 1000}) {
    const entries = new Map();
    const viewedTimers = new Map();
    function clearViewedTimer(id) {
      clearTimeout(viewedTimers.get(id));
      viewedTimers.delete(id);
    }
    function clearAll() {
      for (const timer of viewedTimers.values()) clearTimeout(timer);
      viewedTimers.clear();
      entries.clear();
    }
    api.permissions?.onRemoved?.addListener(clearAll);
    api.permissions?.onAdded?.addListener(clearAll);
    function invalidate(id, {frozen = false} = {}) {
      // A freeze pauses the same document. A confirmed excerpt can still be
      // read from memory until a title, URL, permission or other change.
      if (!frozen || !entries.get(id)?.settled) {
        clearViewedTimer(id);
        entries.delete(id);
      }
    }
    function messageStatus(tab) {
      if (!gmail(tab.url) || !isThread(tab.url) || tab.incognito || tab.pinned || tab.pendingUrl) return null;
      const entry = entries.get(tab.id);
      return entry?.url === tab.url && entry.settled && entry.messageBody === true;
    }
    async function read(tab, {refresh = false, waitForContent = false, viewed = false} = {}) {
      if (!api.scripting?.executeScript || !Number.isInteger(tab?.id) || tab.incognito || tab.pinned ||
          tab.discarded || tab.pendingUrl || tab.status === 'loading' || !/^https?:\/\//i.test(tab.url) ||
          gmail(tab.url) && !isThread(tab.url)) return '';
      const prior = entries.get(tab.id);
      if (tab.frozen) {
        if (prior?.url === tab.url && prior.settled && !prior.empty) return prior.read;
        if (!refresh) return '';
      }
      const at = now();
      // A completed page can still be rendering its article. Share pending
      // reads, but retry an empty result soon. A new sort also picks up edits
      // and new messages on pages that kept the same URL.
      const refreshAfter = prior?.empty ? 8000 : tab.active ? 60000 : 5 * 60000;
      if (prior?.url === tab.url && at - prior.at < refreshAfter && !(refresh && (prior.settled || prior.viewed && !viewed))) return prior.read;
      clearViewedTimer(tab.id);
      const entry = {url: tab.url, at, viewed};
      entries.set(tab.id, entry);
      if (entries.size > 600) invalidate(entries.keys().next().value);
      entry.read = (async () => {
        let timer;
        try {
          // A frozen renderer normally queues scripts until thawed. Give a
          // tab whose reported state just changed one short chance to respond.
          // The injected deadline also suppresses stale work after a late thaw.
          const budget = tab.frozen || viewed ? Math.min(350, timeoutMs) : timeoutMs;
          const deadline = new Promise(resolve => { timer = setTimeout(resolve, budget); });
          let latest = '';
          let delay = 150;
          const until = Date.now() + budget;
          while (entries.get(tab.id) === entry && Date.now() < until) {
            const capture = api.scripting.executeScript({
              target: {tabId: tab.id, frameIds: [0]}, world: 'ISOLATED', func: collectPageExcerpt, args: [entry.url, until]
            });
            const result = await Promise.race([capture, deadline]);
            if (!result) break;
            const page = result[0]?.result;
            if (page?.url !== entry.url || typeof page.text !== 'string') { latest = ''; break; }
            latest = page.text.trim().slice(0, 1800);
            entry.messageBody = Boolean(latest) && page.waitingForMessage === false;
            if (viewed || !(refresh && page.waitingForMessage) && !(waitForContent && !latest)) break;
            await pause(Math.min(delay, Math.max(0, until - Date.now())));
            delay = Math.min(750, delay * 2);
          }
          if (entries.get(tab.id) === entry && latest) return latest;
        } catch {
          // Restricted pages, withheld site access and closed tabs are normal.
        } finally {
          clearTimeout(timer);
          entry.settled = true;
        }
        entry.empty = true;
        return '';
      })();
      return entry.read;
    }
    // One snapshot when a previously viewed conversation is left. Never wake
    // the page here; sorting remains a separate explicit operation.
    async function rememberViewed(tab) {
      if (tab.active || tab.discarded || tab.frozen || tab.status === 'loading' || messageStatus(tab) === null ||
          !await api.permissions?.contains({origins:[new URL(tab.url).origin + '/*']})) return;
      // Permission checks can finish after the tab was reopened, moved or
      // replaced with another account's thread. Check its identity again.
      if (api.tabs?.get) {
        const live = await api.tabs.get(tab.id).catch(() => null);
        if (!live || live.active || live.url !== tab.url || live.groupId !== tab.groupId || live.windowId !== tab.windowId ||
            live.discarded || live.frozen || live.status === 'loading' || messageStatus(live) === null) return;
      }
      const pending = read(tab, {refresh:true, viewed:true});
      const entry = entries.get(tab.id);
      await pending;
      if (!entry?.viewed || entries.get(tab.id) !== entry) return;
      if (!entry.messageBody) { invalidate(tab.id); return; }
      clearViewedTimer(tab.id);
      const timer = setTimeout(invalidate, viewedTtlMs, tab.id);
      timer.unref?.();
      viewedTimers.set(tab.id, timer);
      if (viewedTimers.size > 16) invalidate(viewedTimers.keys().next().value);
    }
    // Prepare before the planner snapshots titles and memberships. A reload
    // legitimately emits loading, title and discarded events for the same tab.
    // A fresh snapshot after these events keeps the usual navigation-race checks.
    function prepare(tabs, onProgress) {
      if (!api.tabs?.get || !api.scripting?.executeScript) return;
      const candidates = tabs.filter(tab => !tab.incognito && !tab.pinned && !tab.pendingUrl &&
        !tab.autoSortExcluded && /^https?:\/\//i.test(tab.url) && (gmail(tab.url)
          ? isThread(tab.url) : tab.discarded || tab.status === 'loading'));
      if (!candidates.length) return;
      candidates.sort((a, b) => Number(gmail(b.url)) - Number(gmail(a.url)) || (b.lastAccessed || 0) - (a.lastAccessed || 0));
      const prepared = new Set();
      const end = Date.now() + windowTimeoutMs;
      let next = 0;
      let checked = 0;
      async function attempt(original) {
        const until = Math.min(end, Date.now() + loadTimeoutMs);
        const sameTab = current => current && current.url === original.url && current.windowId === original.windowId &&
          current.groupId === original.groupId && !current.pendingUrl && !current.pinned && !current.incognito;
        let current = await api.tabs.get(original.id);
        if (!sameTab(current)) return;
        if (current.discarded) {
          if (current.active || !api.tabs.reload || !await api.permissions?.contains({origins: [new URL(current.url).origin + '/*']})) return;
          current = await api.tabs.get(original.id);
          if (!sameTab(current)) return;
          if (current.discarded && !current.active) await api.tabs.reload(current.id);
        }
        while (sameTab(current) && (current.discarded || current.status === 'loading') && Date.now() < until) {
          await pause(150);
          current = await api.tabs.get(original.id);
        }
        if (!sameTab(current) || current.discarded || current.frozen || current.status === 'loading') return;
        await read(current, {refresh: true, waitForContent: original.discarded || gmail(current.url)});
        const entry = entries.get(current.id);
        if (entry?.url === current.url && entry.settled) prepared.add(current.id);
      }
      async function drain() {
        while (next < candidates.length && Date.now() < end) {
          try { await attempt(candidates[next++]); }
          catch { /* A closed, protected or unavailable page can still use metadata. */ }
          await onProgress?.(++checked, candidates.length);
        }
      }
      return Promise.resolve(onProgress?.(0, candidates.length)).then(() => Promise.all([drain(), drain()])).then(() => prepared);
    }
    return {read, prepare, rememberViewed, messageStatus, invalidate, remove: invalidate};
  }
  return {create};
})();
if (typeof module !== 'undefined' && module.exports) module.exports = globalThis.LocalPageContent;
