// Shorten only machine-generated labels. The caller allocates one distinct
// display name per inferred project and reserves every existing group name.
(() => {
  'use strict';
  const limit = 24;
  const words = (value) => (value || '').match(/[\p{L}\p{N}]+(?:[-’'][\p{L}\p{N}]+)*/gu) || [];
  const key = (name) => name.normalize('NFKC').toLowerCase();
  const padding = new Set(('a an the and are as at be by for from how in into is my of on or our that the to we what when with your ' +
    'about analysis applying beginner beginners comparing creating current discussion exploring getting guide guides introduction ' +
    'keeping learning manual meeting new next notes online overview planning project projects reference references report research ' +
    'review reviewing same studying tracking understanding update using website working').split(' '));
  const generic = new Set(['documents', 'general', 'notes', 'other', 'pages', 'projects', 'references', 'research', 'resources']);
  const siteWords = new Set(['amazon', 'docs', 'document', 'drive', 'email', 'google', 'gmail', 'inbox', 'pdf', 'slides', 'untitled']);

  function needsTopicLabel(name) {
    return name.length > limit || words(name).length > 3 || generic.has(key(name));
  }

  function shorten(name, members, occupied) {
    if (!needsTopicLabel(name)) return name;
    if (generic.has(key(name))) {
      // For a label like “Research”, use a short phrase that occurs in
      // multiple actual headings. Ignore account, site and thread suffixes.
      const support = new Map();
      for (const tab of members) {
        const seen = new Set();
        const heading = (tab.title || '').split(/\s+[|·–—-]\s+|[\w.+-]+@[\w.-]+/u)[0];
        const tokens = words(heading);
        for (let i = 0; i < tokens.length; i++) {
          for (const size of [2,1]) {
            const terms = tokens.slice(i,i + size);
            if (terms.length !== size || terms.some((word) => word.length < 3 || padding.has(key(word)) ||
                generic.has(key(word)) || siteWords.has(key(word)) || /^\d+$/.test(word))) continue;
            const phrase = terms.join(' '), normalized = key(phrase);
            if (phrase.length > limit || occupied.has(normalized) || seen.has(normalized)) continue;
            seen.add(normalized);
            const candidate = support.get(normalized) || {phrase, count:0, size};
            candidate.count++;
            support.set(normalized, candidate);
          }
        }
      }
      const topics = [...support.values()].filter((p) => p.count >= Math.max(2, Math.ceil(members.length / 2)));
      topics.sort((a,b) => b.count - a.count || b.size - a.size || a.phrase.localeCompare(b.phrase));
      const topic = topics[0]?.phrase;
      return topic ? topic.charAt(0).toUpperCase() + topic.slice(1) : name;
    }
    const tokens = words(name);
    const titles = members.map((tab) => new Set(words(tab.title).map(key)));
    const excerpts = members.map((tab) => new Set(words(tab.pageContent).map(key)));
    const weights = tokens.map((word) => {
      const term = key(word);
      if (padding.has(term)) return 0;
      return 1 + (titles.filter((set) => set.has(term)).length * 2 +
        excerpts.filter((set) => set.has(term)).length) / Math.max(1, members.length);
    });
    const candidates = [];
    for (let start = 0; start < tokens.length; start++) {
      if (!weights[start]) continue;
      let weight = 0;
      for (let end = start; end < Math.min(tokens.length, start + 3); end++) {
        const phrase = tokens.slice(start, end + 1).join(' ');
        if (phrase.length > limit) break;
        weight += weights[end];
        if (!weights[end] || occupied.has(key(phrase))) continue;
        const length = end - start + 1;
        // Prefer a short shared noun phrase, with the beginning of the
        // original heading breaking ties between otherwise equivalent terms.
        const score = weight / length + (length === 2 ? 0.48 : length === 3 ? 0.14 : 0);
        candidates.push({phrase, score, start});
      }
    }
    candidates.sort((a,b) => b.score - a.score || a.start - b.start);
    const best = candidates[0]?.phrase;
    if (best) return best.charAt(0).toUpperCase() + best.slice(1);
    const base = (tokens.find((_, i) => weights[i]) || tokens[0] || 'Tabs').slice(0, limit);
    for (let i = 1; ; i++) {
      const suffix = i === 1 ? '' : ' ' + i;
      const label = base.slice(0, limit - suffix.length).trimEnd() + suffix;
      if (!occupied.has(key(label))) return label;
    }
  }

  const api = {needsTopicLabel, shorten};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.GroupTitles = api;
})();
