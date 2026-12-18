// The service worker sends text only to its own offscreen document. Keep
// scalar results under content hashes so the cache need not retain excerpts.
(() => {
  'use strict';
  const cache = new Map();
  const maxScores = 8192;
  const stats = { requests: 0, cacheHits: 0, computed: 0, unavailable: 0, lastFailure: '' };
  let busy = false;
  let creating;
  let closing;
  let idleTimer;
  let retryAfter = 0;
  let nextId = 0;

  const hostPage = 'qwen-offscreen.html';
  async function hostExists() {
    const url = chrome.runtime.getURL(hostPage);
    if (chrome.runtime.getContexts) {
      return (
        (await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [url] }))
          .length > 0
      );
    }
    const pages = await self.clients.matchAll({ includeUncontrolled: true, type: 'window' });
    return pages.some((page) => page.url === url);
  }
  async function startHost() {
    if (closing) await closing;
    if (await hostExists()) return;
    if (!creating) {
      creating = chrome.offscreen
        .createDocument({
          url: hostPage,
          reasons: ['WORKERS'],
          justification: 'Compare open tabs locally using the bundled language model.'
        })
        .finally(() => {
          creating = undefined;
        });
    }
    await creating;
  }
  function releaseLater() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (busy) return;
      closing = hostExists()
        .then((exists) => exists && chrome.offscreen.closeDocument())
        .catch(() => {})
        .finally(() => {
          closing = undefined;
        });
    }, 60000);
  }
  async function compare(query, refs, budget) {
    const id = ++nextId;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const result = await chrome.runtime.sendMessage({ to: 'qwen-host', id, query, refs, budget });
        if (result) return result;
      } catch (error) {
        if (!/Receiving end does not exist/i.test(error.message)) throw error;
      }
      await new Promise((done) => setTimeout(done, 60));
    }
    return { failure: 'host-unavailable' };
  }
  async function digest(text) {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  }
  function remember(key, value) {
    cache.delete(key);
    cache.set(key, value);
    if (cache.size > maxScores) cache.delete(cache.keys().next().value);
  }

  async function scorePairs(docs, pairs, onProgress) {
    if (!Array.isArray(pairs)) return [];
    const scores = Array(pairs.length).fill(null);
    if (!pairs.length || !Array.isArray(docs)) return scores;
    const clean = docs.map((text) =>
      typeof text === 'string'
        ? text
            .slice(0, 1000)
            .replace(/<\|[^|<>]{1,64}\|>/g, ' ')
            .trim()
        : ''
    );
    const hashes = await Promise.all(clean.map((text) => (text ? digest(text) : '')));
    const queries = new Map();
    stats.requests++;
    for (const [position, pair] of pairs.entries()) {
      if (!Array.isArray(pair) || pair.length !== 2) continue;
      const [a, b] = pair;
      if (!Number.isInteger(a) || !Number.isInteger(b) || a === b || !hashes[a] || !hashes[b]) continue;
      const key = hashes[a] + ':' + hashes[b];
      if (cache.has(key)) {
        scores[position] = cache.get(key);
        remember(key, scores[position]);
        stats.cacheHits++;
        continue;
      }
      if (!queries.has(a)) queries.set(a, new Map());
      const refs = queries.get(a);
      if (!refs.has(key)) refs.set(key, { text: clean[b], key, positions: [] });
      refs.get(key).positions.push(position);
    }
    if (!queries.size || busy || Date.now() < retryAfter || !globalThis.chrome?.offscreen) return scores;
    busy = true;
    clearTimeout(idleTimer);
    const deadline = Date.now() + 90000;
    let completed = scores.filter(Number.isFinite).length;
    try {
      if (onProgress) await onProgress(completed, pairs.length);
      await startHost();
      for (const [a, refs] of queries) {
        const distinct = [...refs.values()];
        for (let start = 0; start < distinct.length; start += 8) {
          const batch = distinct.slice(start, start + 8);
          const budget = Math.min(75000, deadline - Date.now());
          if (budget < 1000) throw new Error('window-time-budget');
          const reply = await compare(
            clean[a],
            batch.map((entry) => entry.text),
            budget
          );
          if (
            reply.failure ||
            !Array.isArray(reply.scores) ||
            reply.scores.length !== batch.length ||
            reply.scores.some((value) => !Number.isFinite(value))
          )
            throw new Error(reply.failure || 'invalid-scores');
          for (const [i, entry] of batch.entries()) {
            const value = reply.scores[i];
            remember(entry.key, value);
            for (const index of entry.positions) scores[index] = value;
            completed += entry.positions.length;
            stats.computed++;
          }
          if (onProgress) await onProgress(completed, pairs.length);
        }
      }
      stats.lastFailure = '';
    } catch (error) {
      stats.lastFailure = String(error.message).slice(0, 80);
      stats.unavailable++;
      if (['gpu-unavailable', 'model-unavailable', 'host-unavailable'].includes(stats.lastFailure))
        retryAfter = Date.now() + 30000;
    } finally {
      busy = false;
      releaseLater();
    }
    return scores;
  }
  globalThis.LocalQwen = Object.freeze({ scorePairs, getStats: () => ({ ...stats, cached: cache.size }) });
})();
