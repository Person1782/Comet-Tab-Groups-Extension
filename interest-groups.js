// The planner matches projects and documents. Reconcile its proposals in one
// window using shared interests and the purpose for which a page is being used.
(() => {
  'use strict';
  const key = value => (typeof value === 'string' ? value : '').normalize('NFKC').trim().toLowerCase();
  const interests = [
    ['VEX', /\bvex(?:code| robotics| v5| iq)?\b/i],
    ['Conrad', /\bconrad (?:challenge|project|innovation|team)\b|^conrad$/i],
    ['Hackathons', /\b(?:hackathons?|makeathons?|codeathons?|hack[- ]a[- ]thons?)\b/i],
    ['Chess', /\bchess\b/i],
    ['Photography', /\b(?:photography|photographers?|photo (?:walks?|editing|portfolio|composition))\b/i],
    ['Reading', /\b(?:outside reading|independent reading|recreational reading|assigned reading|book clubs?|reading (?:lists?|assignments?|for (?:fun|pleasure)))\b|^reading$/i],
    ['Cycling', /\b(?:cycling|bicycling|bike riding|mountain bik(?:es?|ing))\b/i],
    ['Climbing', /\b(?:rock climbing|bouldering|sport climbing|climbing)\b/i],
    ['Cooking', /\b(?:cooking|cookery|recipes?)\b/i],
    ['Gardening', /\b(?:gardening|horticulture|vegetable garden)\b/i],
    ['Astronomy', /\b(?:astronomy|stargazing|astrophotography)\b/i],
    ['Running', /\b(?:marathons?|trail running|running (?:routes?|races?|training))\b|^running$/i],
    ['Soccer', /\b(?:soccer|association football)\b/i],
    ['Basketball', /\bbasketball\b/i],
    ['Tennis', /\btennis\b/i],
    ['Guitar', /\bguitars?\b/i],
    ['Piano', /\bpiano\b/i]
  ];
  const schoolSite = /(^|\.)(?:classroom\.google\.com|instructure\.com|schoology\.com|aeries\.(?:com|net))$/;
  const schoolText = /\b(?:coursework|homework|syllabus|graded|instructor|class handouts?|marking scheme|comprehension check|book report|required reading|independent study|for (?:my |our |the )?(?:class|course|teacher)|class(?:room)? (?:assignment|project|reading)|reading assignment|assigned (?:chapters?|reading)|assignment(?:s)? (?:due|rubric)|(?:grading|assignment) rubric|lesson plan|submit (?:your|my|the) assignment|(?:my|our) (?:teacher|professor)|school (?:assignment|project|team|curriculum)|AP (?:world|history|english|biology|physics|chemistry|calculus)|PE class)\b/i;
  const personalText = /\b(?:personal|hobb(?:y|ies|yists?)|weekend|for (?:fun|pleasure)|extracurricular|recreational|outside (?:reading|school)|book club|leisure|fan club|vacation)\b/i;
  const nativeCourse = /\b(?:class|course|coursework|school|homework|assignment)\b/i;
  const schoolWord = /\b(?:class|course|school)\b/i;
  const facets = /(?:\s+(?:practice|training|club|tactics|events?|tutorials?|equipment|gear|supplies|techniques?|maps?|glazing|kilns?|knots?|workshops?|tournaments?|lessons?|patterns?|projects?|class|courses?|tools|meetups?|basics|materials?|reference|resources|repairs?|competitions?|pruning|watering|designs?|portfolio|assignments?|hobby|personal))+$/i;
  const vague = /\b(?:account|annual|basic|beginner|clinical|design|documents?|general|guide|home|introduction|monthly|online|planning|research|school|science|shopping|software|study|technical|training|weekly|work|world)\b/i;

  function append(map, id, value) {
    if (!map.has(id)) map.set(id, []);
    map.get(id).push(value);
  }
  function host(tab) {
    try { return new URL(tab.url).hostname.toLowerCase(); } catch { return ''; }
  }
  function matches(text) {
    return interests.filter(([name, pattern]) => pattern.test(text) &&
      !(name === 'Running' && /\b(?:movie|film|tv|gaming|coding|streaming|dance|reading) marathons?\b/i.test(text))).map(([name]) => name);
  }
  const weakLabel = /^(?:|research|resources|references|notes|documents|pages|school|interests|general|shopping|sports)$/i;
  function ownTopic(label, tab) {
    const heading = (tab.title || '').split(/\s[|·–—]\s|\s-\s/)[0];
    const fromName = matches(label.replace(/\s+(?:class|hobby)$/i, '').replace(/^personal /i, ''));
    const fromHeading = matches(heading);
    // Explicit project identities take precedence over a shared hobby or shop.
    for (const project of ['VEX', 'Conrad']) if (fromName.includes(project)) return project;
    for (const project of ['VEX', 'Conrad']) if (fromHeading.includes(project)) return project;
    if (fromName.length === 1) return fromName[0];
    if (fromHeading.length === 1) return fromHeading[0];
    const fromText = matches((tab.pageContent || '').slice(0, 1800));
    if (label && weakLabel.test(label) && !fromHeading.length && !fromName.length && fromText.length === 1) return fromText[0];
    return '';
  }
  function purpose(tab, hostname, proposal, nativeName, previous) {
    const text = (tab.title || '') + ' ' + (tab.pageContent || '').slice(0, 1800);
    if (schoolSite.test(hostname) || schoolText.test(text)) return 'school';
    if (personalText.test(text) || /(^|\.)(?:goodreads\.com|thestorygraph\.com)$/.test(hostname)) return 'personal';
    // A named class can identify coursework even on an ordinary notes site.
    // In code and API references "class" is usually part of the subject.
    const namedClass = /\b([\p{L}]+) (?:class|course)\b/iu.exec(text);
    if (namedClass && interests.some(([name]) => key(name) === key(namedClass[1]))) return 'school';
    if (previous === 'school' || previous === 'personal') return previous;
    if (nativeCourse.test(nativeName)) return 'school';
    if (personalText.test(nativeName)) return 'personal';
    // In the planner's purpose catalog "Reading" is assigned reading and
    // "Outside reading" is leisure. Explicit purpose on the page wins.
    if (nativeCourse.test(proposal) || /\bassigned reading\b/i.test(proposal) || key(proposal) === 'reading' && !nativeName) return 'school';
    if (personalText.test(proposal)) return 'personal';
    return '';
  }
  function onlyScope(rows) {
    const scopes = new Set(rows.map(row => row.scope).filter(Boolean));
    return scopes.size === 1 ? [...scopes][0] : '';
  }

  // Unlisted interests can come from the planner's own project names.
  // Accept a common base when different labels add recognizable activities,
  // rather than merging projects simply because their first word matches.
  function commonNames(rows) {
    const bases = new Map();
    for (const row of rows) {
      if (row.topic || row.frozen) continue;
      const heading = (row.tab.title || '').split(/\s[|·–—]\s|\s-\s/)[0].trim();
      const name = weakLabel.test(row.label) ? heading : row.label;
      const base = name.replace(facets, '').trim();
      if (!base || base.length > 28 || !/^[\p{L}\p{N} ’'-]+$/u.test(base) || base.split(/\s+/).length > 3 || vague.test(base)) continue;
      append(bases, key(base), {row, name, base});

    }
    for (const group of bases.values()) {
      if (new Set(group.map(({name}) => key(name))).size < 2) continue;
      for (const {row, base} of group) row.topic = base;
    }
  }

  function reconcile(input, choices) {
    const proposals = new Map();
    for (const choice of choices) {
      if (!Number.isInteger(choice?.tabId) || typeof choice.project !== 'string' ||
          !choice.project.trim() || proposals.has(choice.tabId)) continue;
      proposals.set(choice.tabId, choice);
    }
    const output = new Map(proposals);
    const groups = new Map((input.groups || []).map(group => [group.id, group]));
    const movable = new Set(input.subjectGroupIds || []);
    const saved = new Set([...(input.savedGroups || []), ...(input.collections || []),
      ...(input.collections || []).flatMap(collection => collection.groups || [])].map(entry => key(entry.title)));
    const verifiedTargets = new Set([...proposals.values()].filter(choice => choice.verifiedThreadMove).map(choice => key(choice.project)));
    const rows = [];
    const byLabel = new Map(), byGroup = new Map(), byInterest = new Map(), byId = new Map();
    const liveNames = new Set((input.allGroupTitles || []).map(key));
    for (const group of groups.values()) liveNames.add(key(group.title));
    for (const tab of input.tabs || []) {
      if (tab.pinned || tab.incognito || tab.autoSortExcluded || !/^https?:\/\//i.test(tab.url)) continue;
      const pick = proposals.get(tab.id);
      const native = groups.get(tab.groupId);
      const label = (pick?.project || native?.title || '').trim();
      const hostname = host(tab);
      if (!Number.isInteger(tab.id) || (hostname === 'mail.google.com' && !label) || (!label && /^(?:new tab|untitled|home|inbox)$/i.test(tab.title?.trim()))) continue;
      const frozen = !!(pick?.verifiedThreadMove || verifiedTargets.has(key(native?.title)) ||
        native && (!movable.has(native.id) || native.shared || saved.has(key(native.title))));
      const row = {tab, pick, native, label, frozen, topic:ownTopic(label, tab),
        scope:purpose(tab, hostname, pick?.plannerLabel || pick?.project || '', native?.title || '', input.interestContexts?.get(tab.id))};
      rows.push(row);
      byId.set(tab.id, row);
      if (label) append(byLabel, key(label), row);
      if (native) append(byGroup, native.id, row);
    }
    commonNames(rows);
    // A nondescript reference page can inherit the topic of a project the
    // planner already established. A multi-interest cluster cannot lend one.
    const labelScopes = new Map(), labelTopics = new Map();
    for (const [label, group] of byLabel) {
      labelScopes.set(label, onlyScope(group));
      const withTopic = group.filter(row => row.topic);
      const seen = new Set(withTopic.map(row => key(row.topic)));
      const exemplar = group.find(row => row.topic);
      labelTopics.set(label, seen);
      if (seen.size === 1 && !weakLabel.test(label) && withTopic.length >= 2 && withTopic.length >= group.length * 0.75) {
        for (const row of group) {
          if (!row.topic && /^(?:untitled|overview|open document|new tab|shared page|notes|activity)$/i.test(row.tab.title || '')) {
            row.topic = exemplar.topic;
          }
        }
      }
    }
    for (const row of rows) {
      const interest = row.topic || row.label;
      if (interest) append(byInterest, key(interest), row);
    }

    const nativeByName = new Map();
    for (const group of groups.values()) append(nativeByName, key(group.title), group);
    const linked = new Map();
    for (const [pair, weight] of Object.entries(input.usage?.edges || {})) {
      if (weight < 2) continue;
      const [a, b] = pair.split(':').map(Number);
      append(linked, a, b);
      append(linked, b, a);
    }
    for (const family of byInterest.values()) {
      const base = family.find(row => row.topic)?.topic || family[0].label;
      const native = nativeByName.get(key(base)) || [];
      const baseMembers = native.length === 1 ? byGroup.get(native[0].id) || [] : [];
      const schoolOwnsBase = baseMembers.length > 0 && baseMembers.every(row => row.scope === 'school');
      const explicit = new Set(family.map(row => row.scope).filter(Boolean));
      // Native destinations can be named manually and contain no topical
      // wording in their page titles. Their observed purpose still counts.
      for (const group of native) for (const row of byGroup.get(group.id) || []) if (row.scope) explicit.add(row.scope);
      const conflict = explicit.size > 1;
      const labels = new Set(family.map(row => key(row.label)).filter(Boolean));
      const splitOriginal = family.some(row => row.topic && labelTopics.get(key(row.label))?.size > 1);
      const untouched = !splitOriginal && !conflict && (labels.size <= 1 && family.every(row => row.label) ||
        !family.some(row => row.topic));
      if (untouched) continue;

      // A shared hobby word can occur in several independently named tasks.
      // Preserve those partitions unless purpose or a project identity overrides them.
      if (!explicit.size && !['VEX', 'Conrad', 'Hackathons'].includes(base) && family.some(row =>
        !weakLabel.test(row.label) && key(row.label.replace(facets, '')) !== key(base) &&
        byLabel.get(key(row.label))?.length >= 2)) continue;

      // Resolve uncertainty only from an exclusive, already-inferred project,
      // an opener, or strong direct switches within this same interest.
      const partitions = new Map();
      const familyIds = new Set(family.map(row => row.tab.id));
      for (const row of family) {
        let scope = row.scope;
        if (!scope && row.label) scope = labelScopes.get(key(row.label));
        if (!scope) {
          const neighbors = [row.tab.openerTabId, ...(linked.get(row.tab.id) || [])]
            .filter(id => familyIds.has(id)).map(id => byId.get(id));
          scope = onlyScope(neighbors);
        }
        if (!scope && explicit.size === 1 && explicit.has('personal')) scope = 'personal';
        append(partitions, scope, row);
      }
      // If all pages lack personal/school markers, they can share the plain
      // interest name. With conflicting markers, unknowns cannot bridge it.
      for (const [scope, members] of partitions) {
        const editable = members.filter(row => !row.frozen && !row.pick?.verifiedThreadMove &&
          !verifiedTargets.has(key(row.label)) && !saved.has(key(row.label)));
        if (!editable.length) continue;
        if (conflict && !scope) {
          for (const row of editable) output.delete(row.tab.id);
          continue;
        }
        let name = base;
        const className = base + ' class';
        if (scope === 'school' && !schoolOwnsBase && !schoolWord.test(base) && (conflict ||
            native.length && nativeByName.has(key(className)))) name = className;
        // Do not route a personal page into a school-owned destination or
        // manufacture consent to add a page to a user-managed group.
        function available(candidate) {
          if (saved.has(key(candidate)) || verifiedTargets.has(key(candidate))) return false;
          const existing = nativeByName.get(key(candidate)) || [];
          if (!existing.length) return !liveNames.has(key(candidate));
          if (existing.length !== 1 || existing[0].shared) return false;
          const target = existing[0], membersNow = byGroup.get(target.id) || [];
          const known = onlyScope(membersNow);
          if (scope && known && scope !== known) return false;
          if (!movable.has(target.id)) return membersNow.length > 0 && (!conflict || known === scope) &&
            editable.every(row => key(row.pick?.project) === key(target.title));
          return true;
        }
        if (!available(name)) {
          const alternates = scope === 'school' ? [base + ' class', base + ' school'] :
            [base + ' hobby', 'Personal ' + base];
          name = alternates.find(candidate => available(candidate));
        }
        if (!name || (!scope && explicit.size && !conflict)) {
          // Keep neutral pages' original planner decisions, but avoid adding
          // them to a school cluster merely because a hobby word recurred.
          if (conflict) for (const row of editable) output.delete(row.tab.id);
          continue;
        }
        const existing = (nativeByName.get(key(name)) || [])[0];
        const hasPartners = new Set(members.map(row => row.tab.url)).size >= 2;
        for (const row of editable) {
          if (key(row.native?.title) === key(name)) {
            output.delete(row.tab.id);
            continue;
          }
          const split = !!(conflict && row.native && movable.has(row.native.id) &&
            new Set((byGroup.get(row.native.id) || []).map(member => member.scope).filter(Boolean)).size > 1);
          if (!existing && !hasPartners && !split) {
            if (conflict || splitOriginal) output.delete(row.tab.id);
            continue;
          }
          output.set(row.tab.id, {...row.pick, tabId:row.tab.id, project:name, subject:true,
            interestContext:scope || 'unknown', ...(split ? {interestSplit:true} : {}),
            reason:scope === 'school' ? 'These pages share a subject and are used for school.' :
              'These pages cover the same interest.'});
        }
      }
    }
    // Different inferred topics can still share a raw planner label. Check
    // actual destination names, including stationary native tabs, once all
    // rewrites are known. A verified email may only stay with its exact target.
    const destinations = new Map();
    for (const row of rows) {
      const destination = output.get(row.tab.id)?.project || row.native?.title;
      if (destination) append(destinations, key(destination), row);
    }
    for (const [destination, members] of destinations) {
      if (!members.some(row => row.scope === 'school') || !members.some(row => row.scope === 'personal')) continue;
      const targets = nativeByName.get(destination) || [];
      const residentScope = onlyScope(targets.flatMap(group => byGroup.get(group.id) || []));
      const keptScope = residentScope || (schoolWord.test(destination) ? 'school' : 'personal');
      for (const row of members) {
        const move = output.get(row.tab.id);
        if (!move || row.scope === keptScope) continue;
        output.delete(row.tab.id);
        if (!row.scope || row.frozen || move.verifiedThreadMove || row.native ||
            members.filter(other => other.scope === row.scope && !other.frozen).length < 2) continue;
        const alternative = move.project + (row.scope === 'school' ? ' class' : ' hobby');
        if (!destinations.has(key(alternative)) && !liveNames.has(key(alternative)) && !saved.has(key(alternative))) {
          output.set(row.tab.id, {...move, project:alternative, subject:true, interestContext:row.scope});
        }
      }
    }
    return [...output.values()];
  }

  const api = {reconcile};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.InterestGroups = api;
})();
