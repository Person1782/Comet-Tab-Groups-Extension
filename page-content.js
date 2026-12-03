// Runs in the isolated world of a single top-level page. Keep this function
// self-contained because chrome.scripting serializes it before injecting it.
function collectPageExcerpt() {
  const url = location.href;
  const empty = {url, text: ''};
  if (!document.body || !/^https?:/.test(location.protocol)) return empty;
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
    const address = new URL(url);
    const route = address.hash.slice(1).split('?')[0];
    // Gmail keeps the account and often the mailbox in a thread's address.
    // A folder or search view contains snippets from many unrelated emails.
    const thread = /^(?:inbox|all|starred|snoozed|sent|important|spam|trash|scheduled)\/[^/]+\/?$/.test(route) ||
      /^(?:label|search|category)\/.+\/[^/]+\/?$/.test(route) || /^(?:thread|msg)-[af]:[^/]+$/.test(route) ||
      Boolean(address.searchParams.get('th'));
    if (!thread || address.searchParams.get('view') === 'cm' ||
        address.searchParams.has('compose') || /[?&]compose=/.test(address.hash)) return empty;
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
    const main = document.querySelector('[role="main"], main') || document.body;
    const subject = [...main.querySelectorAll('h2.hP, h2[data-thread-perm-id], [role="heading"].hP')].find(shown);
    const bodies = [...main.querySelectorAll('.a3s, [data-message-id] [role="document"], [data-legacy-message-id] [role="document"]')]
      .filter((node) => shown(node) && !node.parentElement?.closest('.a3s, [role="document"]')).slice(-3).reverse();
    // Read newest visible replies first. Quotes, signatures, compose boxes,
    // recipient lists and other threads never become topic evidence.
    const parts = [subject && readMessage(subject, 220), ...bodies.map((node) => readMessage(node, 900))];
    return {url, text: parts.filter(Boolean).join(' ').slice(0, 1800)};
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
  function create({api, now = Date.now, timeoutMs = 2200}) {
    const entries = new Map();
    api.permissions?.onRemoved?.addListener(() => entries.clear());
    api.permissions?.onAdded?.addListener(() => entries.clear());
    function invalidate(id) { entries.delete(id); }
    async function read(tab, {refresh = false} = {}) {
      if (!api.scripting?.executeScript || !Number.isInteger(tab?.id) || tab.incognito || tab.pinned ||
          tab.discarded || tab.frozen || tab.pendingUrl || tab.status === 'loading' || !/^https?:\/\//i.test(tab.url)) return '';
      const prior = entries.get(tab.id);
      const at = now();
      // A completed page can still be rendering its article. Share pending
      // reads, but retry an empty result soon. A new sort also picks up edits
      // and new messages on pages that kept the same URL.
      const refreshAfter = prior?.empty ? 8000 : tab.active ? 60000 : 5 * 60000;
      if (prior?.url === tab.url && at - prior.at < refreshAfter && !(refresh && prior.settled)) return prior.read;
      const entry = {url: tab.url, at};
      entries.set(tab.id, entry);
      if (entries.size > 600) entries.delete(entries.keys().next().value);
      entry.read = (async () => {
        let timer;
        try {
          const capture = api.scripting.executeScript({
            target: {tabId: tab.id, frameIds: [0]}, world: 'ISOLATED', func: collectPageExcerpt
          });
          const deadline = new Promise((resolve) => { timer = setTimeout(() => resolve([]), timeoutMs); });
          const result = await Promise.race([capture, deadline]);
          const page = result?.[0]?.result;
          if (entries.get(tab.id) === entry && page?.url === entry.url && typeof page.text === 'string' && page.text.trim()) return page.text.slice(0, 1800);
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
    return {read, invalidate, remove: invalidate};
  }
  return {create};
})();
if (typeof module !== 'undefined' && module.exports) module.exports = globalThis.LocalPageContent;
