// Display names are allocated after the planner decides which tabs belong together.
(() => {
  'use strict';
  const limit = 24;
  const key = (name) => name.normalize('NFKC').toLowerCase();
  const tokens = (text) => text.match(/[\p{L}\p{N}]+(?:[-’'][\p{L}\p{N}]+)*/gu) || [];
  const ignore = new Set((
    'a an and are as at be by for from how in into is it my of on or our that the their them there these this to we what when which who with you your ' +
    'about all also am any are been being can could did do does going had has have he her here him his i if its just like me more most much must need ' +
    "only out please should so some than then they those through was were will would best better tell find make give whats what's what’s " +
    'account accounts applying beginner beginners board chapter click compare comparing consent contact continue cookie cookies copyright ' +
    'creating current dashboard default details discussion docs document documentation documents draft email explore exploring file files ' +
    'forum getting gmail google guide guides help home homepage inbox introduction learn learning login main manual menu message messages my ' +
    'new next notebook notes official online open overview page pages pdf plan planning policy portal posted privacy project projects ' +
    'read reference references related report research resource resources results review reviewing school search service services settings ' +
    'sheet sheets sign signin site sitemap skip slides start steps student studying summary support tab tabs terms the thread ' +
    'understanding untitled update updates use user using version view website welcome work working worksheet'
  ).split(/\s+/));
  const services = new Set('aeries amazon bing canvas classroom docs drive ebay etsy github gmail google luma microsoft onshape perplexity reddit walmart youtube'.split(' '));
  const generic = /^(?:general|other|home|resources?|projects?|documents?|notes|pages|references?|research|user guide|untitled|next steps|weekly update|new tab|search results|inbox|dashboard|student dashboard|school portal)$/i;
  const wrapper = /^(?:(?:re|fw|fwd)\s*:|(?:we|i|what(?:['’]?s)?|which|how|can|does|should|please|tell me|help me|find me|give me|guide to|introduction to)\s)|\b(?:dashboard|homepage|student portal|google search|sign in)\b|\s[|–—]|\s-\s|[?@]|https?:\/\//i;
  const platform = /^(?:google (?:docs|drive|sheets|slides|classroom)|gmail|amazon|perplexity|github|reddit|youtube)$/i;
  const titleConnector = /^(?:of|the|in|de|la)$/i;
  const fillerSuffix = /(?:\s+(?:notes?|research|planning|plans?|tutorials?|guides?|resources?|references?|bookmarks?|links?|projects?|practice|workbooks?|worksheets?|updates?|overviews?|tips|ideas|basics|fundamentals))+$/i;
  const shortAliases = new Map([
    ['vex robotics', 'VEX'], ['conrad challenge', 'Conrad'], ['clinical dosimetry', 'Dosimetry'],
    ['hackathon events', 'Hackathons'], ['artificial intelligence', 'AI'], ['computer science', 'CS'],
    ['computer-aided design', 'CAD'], ['computer aided design', 'CAD'], ['mathematics', 'Math'],
    ['physical education', 'PE']
  ]);
  // A context supplied by the grouping pass is part of the identity of the
  // group. A shorter name must still distinguish the two sides of that split.
  const contextLabel = /^(?:(school|personal)\s+(.+)|(.+)\s+(class))$/i;

  function compactTopic(name) {
    if (/^shopping\s*·\s*home$/i.test(name)) return 'Homewares';
    const topic = name.replace(/^shopping\s*·\s*/i, '').replace(fillerSuffix, '').trim();
    if (!topic || /\b(?:and|of|for|to|in|the)$/i.test(topic)) return name;
    if (topic !== name && !tokens(topic).some(useful)) return name;
    return shortAliases.get(key(topic)) || topic;
  }

  // Keep a course or personal qualifier even when the underlying topic loses
  // its wrappers, e.g. "VEX robotics class" becomes "VEX class".
  function labelParts(name) {
    const context = contextLabel.exec(name);
    const topic = context ? context[2] || context[3] : name;
    const format = value => !context ? value : context[1] ? context[1] + ' ' + value : value + ' ' + context[4];
    return {topic, format, qualified: Boolean(context)};
  }

  function standaloneTopic(topic, members) {
    const terms = tokens(topic);
    if (members.length < 2 || terms.length < 2 || activity.test(topic) ||
        terms.every(w => /^[\p{Lu}]/u.test(w)) || terms.some(w => titleConnector.test(w))) return '';
    const headings = members.map(tab => sections(tab.title).map(part => key(compactTopic(part.trim()))));
    for (const term of terms) {
      if (!useful(term)) continue;
      const word = key(term);
      if (headings.some(parts => parts.includes(word)) &&
          headings.filter(parts => parts.some(part => tokens(part).includes(word))).length > members.length / 2) return term;
    }
    return '';
  }
  const activity = /^(?:history|math|biology|chemistry|physics|english|economics|hackathons?|sports|outside reading|reading|medical physics|vex robotics|school|shopping(?:\s*·.*)?)$/i;
  const coursePortal = /\b(?:school|student (?:dashboard|portal)|aeries|classroom|canvas lms)\b/i;
  const schoolHost = /(^|\.)(?:classroom\.google\.com|aeries\.(?:net|com)|instructure\.com|schoology\.com)$/i;
  const schoolPage = (tab) => {
    if (coursePortal.test(tab.title || '')) return true;
    try { return schoolHost.test(new URL(tab.url).hostname); } catch { return false; }
  };

  // Keep email addresses, URLs, and long identifiers out of the words that
  // might be shown in the tab strip. Split at punctuation to keep phrases local.
  function sections(text) {
    return (text || '').replace(/(?:https?:\/\/|www\.)\S+|[\w.+%-]+@[\w.-]+\.[a-z]{2,}/gi, ' | ')
      .split(/\s+[-–—]\s+|[|·:;.!?()[\]{}\n/]/u);
  }

  function useful(word) {
    const term = key(word);
    return !ignore.has(term) && !services.has(term) && !/^\d+$|^[\da-f]{12,}$/i.test(term) &&
      word.length <= limit && (word.length >= 3 || /^[\p{Lu}]{2}$/u.test(word));
  }

  // A short model label can still describe the wrong project. A repeated
  // named assignment across a majority of member headings is stronger evidence.
  function hasDifferentProject(name, members) {
    if (members.length < 2 || activity.test(name)) return false;
    const named = new Set(tokens(name).map(key));
    const counts = new Map();
    for (const tab of members) {
      const topics = new Set();
      for (const part of sections(tab.title)) {
        const suffix = /\s+(?:project|assignment|rubric|notebook|prototype|specification)(?:\s|$)/i.exec(part);
        if (!suffix) continue;
        const phrase = tokens(part.slice(0, suffix.index).trim());
        const terms = phrase.filter(useful);
        if (terms.length < 2 || terms.some(w => named.has(key(w))) || phrase.join(' ').length > limit) continue;
        topics.add(key(phrase.join(' ')));
      }
      for (const topic of topics) counts.set(topic, (counts.get(topic) || 0) + 1);
    }
    return [...counts.values()].some(n => n > members.length / 2);
  }

  function needsEvidence(name, members) {
    const terms = tokens(name);
    const joinedName = terms.length === 4 && titleConnector.test(terms[1]) && titleConnector.test(terms[2]);
    return name.length > limit || (terms.length > 3 && !joinedName) || generic.test(name) || wrapper.test(name) ||
      platform.test(name) || hasDifferentProject(name, members);
  }

  function needsTopicLabel(name, members = []) {
    const {topic} = labelParts(name);
    return name.length > limit || compactTopic(topic) !== topic || needsEvidence(topic, members) ||
      Boolean(standaloneTopic(topic, members));
  }

  function display(phrase) {
    const first = tokens(phrase)[0] || '';
    return /^[a-z]+$/.test(first) ? phrase.charAt(0).toUpperCase() + phrase.slice(1) : phrase;
  }

  function shorten(name, members, occupied) {
    if (!needsTopicLabel(name, members)) return name;
    const {topic, format, qualified} = labelParts(name);
    const concise = compactTopic(topic);
    const compact = concise !== topic ? concise : standaloneTopic(topic, members) || topic;
    if (compact !== topic && !needsEvidence(compact, members)) {
      const brief = format(display(compact));
      if (brief.length <= limit && !occupied.has(key(brief))) return brief;
      if (name.length <= limit) return name;
    }
    const fits = phrase => format(phrase).length <= limit && !occupied.has(key(format(phrase)));
    const candidates = new Map();
    function collect(value, field, index) {
      for (const section of sections(value)) {
        const words = tokens(section);
        const whole = field === 'heading' ? key(compactTopic(section.trim())) : '';
        for (let start = 0; start < words.length; start++) {
          let substantive = 0;
          for (let end = start; end < Math.min(start + 4, words.length); end++) {
            if (!useful(words[end])) {
              if (end > start && titleConnector.test(words[end])) continue;
              break;
            }
            if (++substantive > 3) break;
            const phrase = words.slice(start, end + 1).join(' ');
            if (format(phrase).length > limit) break;
            const normalized = key(phrase);
            if (!fits(phrase)) continue;
            let candidate = candidates.get(normalized);
            if (!candidate) {
              candidate = {phrase, size:substantive, source:false, headings:new Set(), support:new Set()};
              candidates.set(normalized, candidate);
            } else if (field === 'heading' && phrase !== candidate.phrase && phrase !== phrase.toUpperCase() &&
                (phrase.match(/\p{Lu}/gu) || []).length > (candidate.phrase.match(/\p{Lu}/gu) || []).length) {
              candidate.phrase = phrase;
            }
            if (field === 'source') candidate.source = true;
            else {
              candidate.support.add(index);
              if (field === 'heading') candidate.headings.add(index);
              if (whole === normalized && substantive === 1) candidate.standalone = true;
            }
          }
        }
      }
    }
    collect(compact, 'source');
    for (const [index, tab] of members.entries()) collect(tab.title, 'heading', index);
    for (const [index, tab] of members.entries()) collect((tab.pageContent || '').slice(0, 1800), 'body', index);

    const threshold = Math.max(2, Math.ceil(members.length / 2));
    const ranked = [...candidates.values()].filter((c) => c.support.size >= threshold);
    // Each tab gets one vote, even if the page repeats its own heading many
    // times. Favor a word that serves as a complete heading. Otherwise keep
    // compound topics together instead of picking one fragment of their name.
    function score(c) {
      const sizeBonus = c.standalone ? 2 : c.size === 2 ? 1.5 : c.size === 3 ? 0.9 : 0;
      return 4 * c.headings.size + 2 * c.support.size + Number(c.source) + sizeBonus;
    }
    ranked.sort((a, b) => score(b) - score(a) || key(a.phrase).localeCompare(key(b.phrase)));
    if (ranked.length) {
      const best = ranked[0].phrase;
      const brief = compactTopic(best);
      return format(display(fits(brief) ? brief : best));
    }

    if (!qualified && members.length >= 2 && members.every(schoolPage)) {
      const schoolLabel = ['School', 'School portals', 'School resources'].find(label => !occupied.has(key(label)));
      if (schoolLabel) return schoolLabel;
    }
    // When members have very little text, the model's own topic can still
    // contain a useful name. Never take the only distinctive word from one page.
    const seeded = [...candidates.values()].filter((c) => c.source);
    seeded.sort((a, b) => score(b) - score(a));
    if (seeded.length) return format(display(seeded[0].phrase));
    if (name.length <= limit && !wrapper.test(name) && !platform.test(name)) return name;
    let fallback = 'Tabs';
    for (let i = 2; !fits(fallback); i++) fallback = 'Tabs ' + i;
    return format(fallback);
  }

  const api = {needsTopicLabel, shorten};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.GroupTitles = api;
})();
