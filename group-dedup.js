(function (root) {
  'use strict';

  const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  const normalizedTitle = (value) => typeof value === 'string'
    ? value.trim().replace(/\s+/g, ' ').toLowerCase() : '';

  // Only browser-equivalent spellings are normalized. Query strings, fragments,
  // paths (including their trailing slash), and URL credentials retain meaning.
  function urlKey(value) {
    if (typeof value !== 'string' || !value.trim()) return null;
    try { return new URL(value).href; } catch { return null; }
  }

  function countsFor(group) {
    if (!record(group) || !Array.isArray(group.tabs) || !group.tabs.length) return null;
    const counts = new Map();
    for (const tab of group.tabs) {
      const key = record(tab) ? urlKey(tab.url) : null;
      if (key === null) return null;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }

  const sizeOf = (counts) => [...counts.values()].reduce((sum, count) => sum + count, 0);
  function intersect(left, right) {
    const shared = new Map();
    for (const [key, count] of left) {
      const common = Math.min(count, right.get(key) ?? 0);
      if (common) shared.set(key, common);
    }
    return shared;
  }

  function basisFor(group, counts) {
    if (group.dedupBasis === undefined) {
      return { counts, maxSize: sizeOf(counts), title: normalizedTitle(group.title) };
    }
    const basis = group.dedupBasis;
    if (!record(basis) || !Array.isArray(basis.urls) ||
        !Number.isSafeInteger(basis.maxSize) || basis.maxSize < 1 ||
        basis.maxSize > sizeOf(counts) || basis.urls.length > basis.maxSize ||
        !(basis.title === null || typeof basis.title === 'string')) return null;
    const core = new Map();
    for (const value of basis.urls) {
      const key = urlKey(value);
      if (key === null) return null;
      const count = (core.get(key) ?? 0) + 1;
      if (count > (counts.get(key) ?? 0)) return null;
      core.set(key, count);
    }
    return { counts: core, maxSize: basis.maxSize, title: basis.title };
  }

  function profileFor(group) {
    const counts = countsFor(group);
    if (!counts) return null;
    return {
      fingerprint: JSON.stringify([...counts].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)),
      basis: basisFor(group, counts)
    };
  }

  function profilesMatch(left, right) {
    if (!left || !right) return false;
    if (left.fingerprint === right.fingerprint) return true;
    const leftBasis = left.basis;
    const rightBasis = right.basis;
    // Invalid optional metadata disables approximate matching without touching
    // the original entry. Identical valid tab lists remain safe to consolidate.
    if (!leftBasis || !rightBasis) return false;
    let common = 0;
    for (const [key, count] of leftBasis.counts) {
      common += Math.min(count, rightBasis.counts.get(key) ?? 0);
    }
    if (common < 2) return false;
    const largest = Math.max(leftBasis.maxSize, rightBasis.maxSize);
    if (common * 5 >= largest * 4) return true;
    return Boolean(leftBasis.title && leftBasis.title === rightBasis.title &&
      largest - common <= 1 && common * 3 >= largest * 2);
  }

  function areDuplicateGroups(left, right) {
    return profilesMatch(profileFor(left), profileFor(right));
  }

  function mergeGroups(primary, secondary) {
    const primaryCounts = countsFor(primary);
    const secondaryCounts = countsFor(secondary);
    if (!primaryCounts || !secondaryCounts) {
      throw new TypeError('Groups with missing or invalid tab addresses cannot be combined.');
    }
    const tabs = primary.tabs.map((tab) => ({ ...tab }));
    const encountered = new Map();
    for (const tab of secondary.tabs) {
      const key = urlKey(tab.url);
      const occurrence = (encountered.get(key) ?? 0) + 1;
      encountered.set(key, occurrence);
      if (occurrence > (primaryCounts.get(key) ?? 0)) tabs.push({ ...tab });
    }
    const first = basisFor(primary, primaryCounts);
    const second = basisFor(secondary, secondaryCounts);
    const merged = { ...secondary, ...primary, tabs };
    if (first && second) {
      const core = intersect(first.counts, second.counts);
      // The compact intersection keeps future matches close to every original
      // member, even after a restart. Union-only matching can drift via chains.
      merged.dedupBasis = {
        urls: [...core].sort(([a], [b]) => a.localeCompare(b))
          .flatMap(([key, count]) => Array(count).fill(key)),
        maxSize: Math.max(first.maxSize, second.maxSize),
        title: first.title === second.title ? first.title : null
      };
    } else {
      // Keep invalid provenance invalid, so a union cannot accidentally make it
      // eligible for broader approximate consolidation on the next autosave.
      merged.dedupBasis = null;
    }
    return merged;
  }

  function coalesceGroups(input) {
    if (!Array.isArray(input)) throw new TypeError('Expected a list of groups.');
    const groups = input.slice();
    const profiles = groups.map(profileFor);
    const aliases = new Map();
    const mergedIds = new Set();
    const frequencies = new Map();
    for (const group of groups) {
      if (record(group)) frequencies.set(group.id, (frequencies.get(group.id) ?? 0) + 1);
    }
    const hasIdentity = (group) => record(group) && typeof group.id === 'string' &&
      group.id.length > 0 && frequencies.get(group.id) === 1;
    // Repeat after each pass to make a second call a no-op. The durable basis
    // prevents a union from bridging otherwise unrelated groups between passes.
    let changed;
    do {
      changed = false;
      for (let index = 0; index < groups.length; index += 1) {
        if (!hasIdentity(groups[index])) continue;
        for (let other = index + 1; other < groups.length;) {
          if (!hasIdentity(groups[other]) || !profilesMatch(profiles[index], profiles[other])) {
            other += 1;
            continue;
          }
          const removed = groups[other];
          groups[index] = mergeGroups(groups[index], removed);
          profiles[index] = profileFor(groups[index]);
          aliases.set(removed.id, groups[index].id);
          mergedIds.add(groups[index].id);
          groups.splice(other, 1);
          profiles.splice(other, 1);
          changed = true;
        }
      }
    } while (changed);
    const resolve = (id) => {
      while (aliases.has(id)) id = aliases.get(id);
      return id;
    };
    for (const [removed, survivor] of aliases) aliases.set(removed, resolve(survivor));
    return { groups, aliases, mergedIds: new Set([...mergedIds].map(resolve)) };
  }

  const api = { urlKey, areDuplicateGroups, mergeGroups, coalesceGroups };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TabGroupDedup = api;
})(globalThis);
