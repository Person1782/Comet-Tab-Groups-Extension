(function (root) {
  'use strict';

  // Marketplace and browser boilerplate is common to unrelated projects. Keep
  // product descriptions, part numbers and document titles, but never use a
  // shared hostname as evidence that two pages belong together.
  const noise = new Set((
    'a an and are as at be by for from how in is of on or that the this to with your our ' +
    'about account amazon amazoncom buy cart checkout cheap com deals delivery ebay etsy home homepage ' +
    'online order pack page price product products review reviews sale search shop shopping store walmart ' +
    'google docs sheets slides drive microsoft youtube github reddit login sign signin new tab tabs ' +
    'document untitled default groups group collection unnamed project projects my research notes reference ' +
    'guide introduction overview reference references official website site pdf draft edit view file files ' +
    'html htm blog wiki ref dp listing item index articles article board boards src blob main results ' +
    'free shipping details best bestsellers www https http dashboard inbox video videos tutorial howto'
  ).split(/\s+/));
  const modifiers = new Set('high low strong strength lightweight heavy light cheap durable resistant special premium quality sized new pack home quick mini portable large small long short'.split(' '));
  const MAX_PROFILES = 48;
  const MAX_SAMPLES = 12;
  const MAX_CLUSTER_TABS = 72;
  const THRESHOLD = 0.63;
  const MARGIN = 0.14;

  // Course names identify the subject directly. A lesson topic can identify
  // the same subject without repeating the course name on every assignment.
  const subjects = [
    ['History', /\b(?:(?:ap|world|us|u s|american|european|ancient|modern|global|art) history|ap (?:world|euro|ush)|apush|apwh|history (?:class|course|unit|lesson|exam|homework)|historiography)\b/,
      /\b(?:industrial revolution|industrialization|imperialism|decolonization|feudalism|silk roads?|cold war|world war|civil war|renaissance|reformation|ottoman empire|roman empire|french revolution|meiji restoration)\b/,
      'History course: past civilizations, empires, colonialism, revolutions, historical events and social change',
      'Medieval European society: serfdom, the clergy, landed nobility and trade guilds',
      'The rise and fall of royal dynasties, monarchies and empires in China and Japan',
      'Industrial change, factory labor, slavery, colonial trade and resistance in earlier centuries'],
    ['Math', /\b(?:mathematics|ap calc(?:ulus)?|ap stat(?:istic)?s|algebra|precalculus|calculus|trigonometry|geometry|math (?:class|course|unit|homework))\b/,
      /\b(?:quadratic equations?|polynomial functions?|unit circle|derivatives?|integrals?|hypothesis testing|linear equations?)\b/,
      'Mathematics course: algebraic equations, geometry, calculus, probability and numerical reasoning',
      'Solving quadratic equations, taking derivatives, proofs and graphing mathematical functions'],
    ['Biology', /\b(?:biology|ap bio)\b/, /\b(?:cellular respiration|photosynthesis|mitosis|meiosis|gene expression|natural selection|mendelian genetics)\b/,
      'Biology course: living organisms, cells, genetics, heredity, ecosystems and evolution',
      'Cell division, membrane transport, DNA transcription and organelle function'],
    ['Chemistry', /\b(?:chemistry|ap chem)\b/, /\b(?:stoichiometry|covalent bonds?|periodic table|molar mass|acid base titration|electron configurations?)\b/,
      'Chemistry course: atoms, chemical bonds, molecules, reactions and laboratory analysis',
      'Balancing reaction equations, acids, bases, titrations and molecular structure'],
    ['Physics', /\b(?:physics|mechanics course)\b/, /\b(?:newton.?s laws?|kinematics|projectile motion|conservation of momentum|electromagnetic induction)\b/,
      'Physics course: forces, energy, motion, electricity, waves and thermodynamics',
      'Newtonian mechanics, free body diagrams, momentum, electric fields and optics'],
    ['English', /\b(?:english literature|language arts|english (?:class|course|essay|assignment)|ap (?:english|lang|lit))\b/,
      /\b(?:literary analysis|character analysis|poetry analysis|rhetorical analysis|literary devices|iambic pentameter)\b/,
      'English literature course: novels, poetry, rhetoric, narrative, themes, characters and literary criticism',
      'Interpreting a poem or novel, symbolism, imagery, metaphor and close reading'],
    ['Economics', /\b(?:economics|microeconomics|macroeconomics|ap (?:econ|micro|macro))\b/,
      /\b(?:supply and demand|opportunity cost|price elasticity|market equilibrium|monetary policy)\b/,
      'Economics course: markets, scarcity, price elasticity, macroeconomics and trade',
      'Inflation, incentives, costs, market supply, consumer demand and fiscal policy']
  ].map(([name, course, topic, ...examples]) => ({ name, course, topic, examples }));
  const subjectNames = new Set(subjects.map((subject) => subject.name.toLowerCase()));
  const bodyNoise = new Set(('all any but can have has here into it its learn more most only other out over some than their them these they those was we were what when which who you ' +
    'accept accessibility advertise advertising contact consent cookie cookies copyright decline footer header homepage legal menu navigation policy privacy rights reserved settings sidebar sitemap skip subscribe terms newsletter click read share continue options sign register join log content enable javascript welcome buttons support now start use').split(' '));
  const genericTitle = /^(?:assignment|chapter|classroom|course|dashboard|draft|file|handout|home|homepage|learning|lesson|material|module|notebook|overview|page|portal|reader|reading|resource|sheet|unit|untitled|worksheet|workspace|\d+|[a-z])$/i;
  const lessonWords = /\b(?:classroom|worksheet|syllabus|homework|assignment|textbook|dbq|exam|quiz|lecture|lesson|chapter|unit \d+|ap (?:world|bio|chem|lang|lit|physics|calc|us)|course)\b/;
  // Purpose exemplars share the same local embedding space as the user's own
  // tabs. Retail purposes are a fallback after specific project evidence.
  const activities = [
    ['Hackathons', 'Register for a hackathon, join a team, build a prototype, submit a demo and compete for prizes'],
    ['Reading', 'Read the assigned chapters of a book or article, follow the class reading list and annotate a passage'],
    ['Outside reading', 'Personal reading list, book club picks, novels to read for pleasure and independent reading journal'],
    ['Sports', 'Sports teams, athletes, match fixtures, standings, tournament scores, training sessions and practice drills']
  ];
  const purchaseTypes = [
    ['Clothing', /\b(?:shirt|sweater|hoodie|jeans|jacket|dress|trousers|sneakers?|socks|footwear)\b/, 'Shop for clothes, shoes, apparel, sizes and outfits'],
    ['Electronics', /\b(?:usb|keyboard|headphones|charger|laptop|webcam|earbuds|monitor|adapter)\b/, 'Compare consumer electronics, computer peripherals, chargers and audio devices'],
    ['Home', /\b(?:bedding|sheets|furniture|saucepan|kettle|cutlery|sofa|cookware|mattress|curtains)\b/, 'Purchase household furnishings, bedding, kitchen utensils and cookware'],
    ['Books', /\b(?:paperback|hardcover|kindle|isbn|bookstore)\b/, 'Buy books, compare hardcover and paperback editions and ebook prices'],
    ['Sports gear', /\b(?:cleats|shin guards?|tennis rackets?|goalkeeper gloves|basketball shoes|football boots|hockey sticks?)\b/, 'Compare sporting equipment for games, practice, gym training and matches'],
    ['Outdoor gear', /\b(?:tent|camping|backpack|hiking boots|sleeping bag|trekking poles)\b/, 'Shop for hiking equipment, camping tents and backpacks for the outdoors']
  ];
  const purposeExamples = new Map([...activities, ...purchaseTypes.map(([name, , example]) => ['Shopping · ' + name, example])]);
  const purposeName = (name) => /^(?:hacks|hackathon|hackathons)$/i.test(name) ? 'hackathons' : keyFor(name);
  const purposeNames = new Set([...purposeExamples.keys()].map(purposeName));
  const devpostEventHost = /^(?!www\.|info\.|help\.|blog\.|support\.|education\.)[^.]+\.devpost\.com$/;

  function cleanName(value) {
    return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, 80) : '';
  }

  function keyFor(name) { return cleanName(name).toLowerCase(); }

  function words(text, extraNoise) {
    return (text.normalize('NFKC').match(/[\p{L}\p{N}]+/gu) || []).filter((word) => {
      const key = word.toLowerCase();
      return key.length > 1 && key.length < 36 && !noise.has(key) && !extraNoise?.has(key) &&
        !/^\d+$/.test(key) && !/^[a-f\d]{12,}$/i.test(key) && !/^b0[\da-z]{8}$/i.test(key);
    });
  }

  function stem(value) {
    const key = value.toLowerCase();
    if (key.length > 5 && key.endsWith('ies')) return key.slice(0, -3) + 'y';
    if (key.length > 4 && key.endsWith('s') && !key.endsWith('ss')) return key.slice(0, -1);
    return key;
  }

  // The extra embedding keeps distinctive nouns and actions from the subject
  // and excerpt. Mail greetings, review instructions and article furniture can
  // otherwise occupy most of a short encoder input.
  const discourse = new Set(('after again almost along already another anyone around ask asked asking attachment attachments attached away back before ' +
    'begins best better bring brought call came changes chapters check checking choosing clarify clarification clip collected comparing comparison concern concerning considered ' +
    'continued correction could covers current currently decide decide details different discussion discussions does doing done during edition end example examples experience ' +
    'explain explained explains explore explores exploring feedback file find finding findings finished first focus follow followed following forward friday further gave given ' +
    'going good guest handout happen has have having highlight highlights include included includes including independent information interested introduction involved know knowing known ' +
    'last later latest learned learning left let like link linked links list listing listings look looking looks made mainly many may meeting meetings member members ' +
    'mentioned message might monday month morning much must need needed next night note noted notes open options original others our ours outstanding paragraph ' +
    'part particular passage piece place point pointers post poster previous previously progress question questions quick recently recommended recorded reference related replies ' +
    'reply replay request requested revised revising revision reviewed reviewing reviewer right said saved scratchpad second section see segment send sent session ' +
    'several shall shared sharing short should shows side since small someone something speaker started starting step steps still such suggested suggestions ' +
    'summary sure take tackle taking talked talking tell thank thanks then there therefore these thing things those thought thoughts through thursday ' +
    'time today together topic topics tried trying turning twice understanding update updated updates upcoming us used using version versions wanted wants ' +
    'week weekday weekend whenever where whether whole why will wishing within words worked working works worth would write writer yesterday yet ' +
    'also am de del el en es et la le les los que nos pour avec une sur nous vous um uma una para por dos das').split(' '));

  function focusText(title, excerpt, weights = root.LocalPurposeHead?.idf || {}) {
    const body = typeof excerpt === 'string' ? excerpt : '';
    const seen = new Set();
    const keep = [];
    for (const word of words(String(title || '').slice(0, 210) + ' ' + body.slice(0, 1250), bodyNoise)) {
      const key = stem(word);
      if (seen.has(key) || discourse.has(key) || discourse.has(word.toLowerCase()) ||
          (Object.hasOwn(weights, key) && weights[key] < 2.65)) continue;
      seen.add(key);
      keep.push(word);
      if (keep.length === 52) break;
    }
    return keep.join(' ');
  }

  function documentFor(title, extras = '', extraNoise) {
    const tokens = words(title.slice(0, 350), extraNoise);
    const seen = new Set(tokens.map(stem));
    // Preserve the title's word order for the encoder. Add meaningful URL
    // words only once, excluding catalog IDs, tracking parameters and hashes.
    for (const word of words(extras.slice(0, 400), extraNoise)) {
      const key = stem(word);
      if (!seen.has(key)) {
        tokens.push(word);
        seen.add(key);
      }
    }
    const bounded = tokens.slice(0, 32);
    return { text: bounded.join(' '), words: bounded, keys: new Set(bounded.map(stem)) };
  }

  function bodyDocument(excerpt) {
    if (typeof excerpt !== 'string' || !excerpt.trim()) return null;
    const raw = excerpt.slice(0, 3000)
      .replace(/\b(?:all rights reserved|terms of (?:use|service)|manage (?:cookies|consent)|sign (?:in|up)|skip to (?:main )?content)\b/gi, ' ');
    const tokens = words(raw, bodyNoise);
    if (new Set(tokens.map(stem)).size < 2 && !tokens.some((token) => /(?=.*\d)(?=.*[a-z])[a-z0-9]{4,}/i.test(token))) return null;
    // Leave room for subword tokenization in MiniLM's 80-token input. Include
    // a later passage when a long heading or introduction opens the excerpt.
    const brief = tokens.length <= 52 ? tokens : [...tokens.slice(0, 32), ...tokens.slice(-20)];
    return { text: brief.join(' '), words: tokens.slice(0, 150), keys: new Set(tokens.slice(0, 150).map(stem)),
      subjectText: raw.normalize('NFKC').toLowerCase().replace(/[-_+]/g, ' ') };
  }

  function webDocument(tab) {
    if (!tab || tab.incognito || (tab.pendingUrl && tab.url && tab.pendingUrl !== tab.url)) return null;
    let url;
    try { url = new URL(tab.pendingUrl || tab.url); } catch { return null; }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    let path = url.pathname;
    try { path = decodeURIComponent(path); } catch { /* Use the literal path. */ }
    // Opaque document IDs add no topic information. Exact URLs are compared
    // separately, in memory, against examples in named groups.
    path = path.replace(/\/[\w-]{24,}(?=\/|$)/g, (segment) =>
      segment.includes('-') && !/[A-Z\d]{3}|[\d_]{3}/.test(segment) ? segment : '');
    const query = ['q', 'query', 'search', 'search_query', 'keywords', 'k']
      .map((key) => url.searchParams.get(key) || '').join(' ');
    let title = tab.title && !/^(?:https?:\/\/|www\.)/i.test(tab.title) ? tab.title : '';
    const gmail = url.hostname === 'mail.google.com';
    if (gmail) {
      // Mailbox summaries, search results and compose windows contain many
      // unrelated messages. Only the conversation actually opened is evidence.
      const view = url.hash.slice(1).split('?')[0];
      const thread = /^(?:inbox|all|starred|snoozed|sent|important|spam|trash|scheduled)\/[^/]+\/?$/.test(view) ||
        /^(?:label|search|category)\/.+\/[^/]+\/?$/.test(view) || /^(?:thread|msg)-[af]:[^/]+$/.test(view) ||
        Boolean(url.searchParams.get('th'));
      if (!thread || /(?:[?&#]|^)compose=|[?&]view=cm(?:&|$)/i.test(url.href)) return null;
      title = String(title).replace(/(?:\s*[-–—|]\s*(?:Gmail|[^\s@]+@[^\s@]+|(?:Inbox|Boîte de réception)(?:\s*\(\d+\))?))+\s*$/i, '')
        .replace(/^(?:Gmail|Inbox(?:\s*\(\d+\))?)(?:\s*[-–—|]\s*|$)/i, '').trim();
      path = '';
    }
    const hostWords = new Set(url.hostname.toLowerCase().split('.'));
    // A branded competition can use its entire name as its domain and title.
    // Removing that word would discard the homepage before it was classified.
    for (const word of String(title).match(/\bHack[A-Z][A-Za-z0-9]+\b/g) || []) hostWords.delete(word.toLowerCase());
    for (const word of String(title).match(/\b[a-z0-9]{2,}hacks\b/gi) || []) hostWords.delete(word.toLowerCase());
    const doc = documentFor(String(title), path + ' ' + query, hostWords);
    let excerpt = typeof tab.pageContent === 'string' ? tab.pageContent.trim() : '';
    if (gmail && title && excerpt.toLowerCase().startsWith(title.toLowerCase()) &&
        (excerpt.length === title.length || /\s/.test(excerpt[title.length]))) excerpt = excerpt.slice(title.length).trim();
    doc.body = bodyDocument(excerpt);
    doc.combined = (String(title).trim().slice(0, 210) + (doc.body ? '. ' + excerpt.slice(0, 1250) : '')).trim();
    if (root.LocalPurposeHead?.focusWeights) doc.focus = focusText(title, excerpt);
    const parts = String(title).split(/\s+[-–—|·]\s+|:\s+/).map(cleanName);
    const heading = parts.find((part) => words(part, hostWords).length);
    doc.heading = heading ? words(heading, hostWords).slice(0, 4).join(' ') : '';
    doc.weakTitle = !words(String(title) + ' ' + query, hostWords).some((word) => !genericTitle.test(word));
    if (doc.body && doc.weakTitle) doc.heading = '';
    // Native document titles carry project identity even when a vendor product
    // title is just a part number. A cart, account page or generic inbox cannot
    // serve as either a project or a member, however frequently it was visited.
    const shopPath = /\/(?:dp|gp\/product|product[s]?|item[s]?|listing)\//i.test(path);
    const body = doc.body?.subjectText || '';
    const offer = /\b(?:add to (?:cart|bag|basket)|buy now)\b/.test(body) &&
      /[$€£]\s*\d|\b(?:in stock|sale price|available for pickup|free shipping)\b/.test(body);
    doc.retail = shopPath || offer || /(?:^|\.)(amazon|ebay|walmart|etsy|shop|store)\./i.test(url.hostname);
    const utilityPath = /\/(?:cart|checkout|sign-?in|login|account|orders|basket)(?:[/.]|$)/i.test(path);
    const utilityTitle = /^(?:your |my )?(?:shopping cart|cart|checkout|sign in|log in|my account|your orders|inbox)(?:$| [|–—-])/i;
    doc.utility = utilityPath || parts.some((part) => utilityTitle.test(part)) ||
      (!doc.heading && !query.trim() && !doc.body && !devpostEventHost.test(url.hostname));
    const editor = /^(?:docs\.google\.com|(?:www\.)?(?:notion\.so|figma\.com|onshape\.com))$/i.test(url.hostname) ||
      /\/(?:document|spreadsheets|presentation|workspace|projects)\//i.test(path);
    doc.projectHeading = !doc.retail && (editor || /\b(project|team|competition|challenge|workspace|notebook|campaign|proposal|robotics|planning)\b/i.test(title));
    const projectWords = /\b(challenge|team|competition|robotics|project|build log|design review|notebook)\b/i;
    doc.namedWorkspace = doc.projectHeading && Boolean(doc.heading) && projectWords.test(title) &&
      (parts.length > 1 || projectWords.test(doc.heading)) &&
      doc.heading.split(' ').some((word) => !genericTitle.test(word) && !projectWords.test(word) &&
        (/^[A-Z\d]/.test(word) || parts.length > 1 && projectWords.test(doc.heading)));
    // "Following up on the team warmup" is a topic, whereas "Conrad
    // Challenge" or "Project Polaris" names a particular workspace.
    const headingWords = doc.heading.split(' ');
    const proper = (word) => word && /[A-Z\d]/.test(word) && !discourse.has(stem(word)) &&
      !genericTitle.test(word) && !projectWords.test(word);
    doc.specificWorkspace = doc.namedWorkspace && (headingWords.some((word, i) =>
      projectWords.test(word) && (proper(headingWords[i - 1]) || proper(headingWords[i + 1]))) ||
      parts.length > 1 && headingWords.some(proper) && /\b(?:project notebook|design review|build log|team notebook|engineering notebook)\b/i.test(parts.slice(1).join(' ')));
    doc.explicitWorkspace = doc.specificWorkspace && (headingWords.some((word) => /\b(?:challenge|competition|project|robotics|team)\b/i.test(word)) ||
      parts.length > 1 && /\b(?:project notebook|design review|build log|team notebook|engineering notebook)\b/i.test(parts.slice(1).join(' ')));
    doc.subjectText = (String(title).slice(0, 350) + ' ' + query.slice(0, 200) + ' ' + path.slice(0, 200))
      .normalize('NFKC').toLowerCase().replace(/[-_+]/g, ' ');
    doc.host = url.hostname;
    doc.path = path;
    doc.lesson = /(?:^|\.)(?:classroom\.google\.com|khanacademy\.org|collegeboard\.org)$/.test(url.hostname) ||
      lessonWords.test(doc.subjectText) || lessonWords.test(doc.body?.subjectText || '');
    // Project notebooks, receipts and browser activity can mention an academic
    // subject in passing. Preserve their project or utility context.
    doc.ignoreSubject = doc.retail || /\b(?:brows(?:er|ing)|order|transaction|payment|version|revision|commit|search|medical|family) history\b|\b(?:robotics|hackathon|design review|build log|project notebook|project proposal)\b/.test(doc.subjectText);
    doc.url = url.href;
    return doc;
  }

  function dataFor({ tabs = [], groups = [], collections = [], savedGroups = [], usage = {}, reassessGrouped = false, ownedTabIds = [], subjectGroupIds = [] }) {
    const profiles = new Map();
    const owned = new Set(ownedTabIds);
    const subjectGroups = new Set(subjectGroupIds);
    function profileFor(name) {
      const title = cleanName(name);
      const key = keyFor(title);
      if (!key || /^(unnamed|untitled|new|saved|tab)( group| collection)?$/i.test(key)) return null;
      let project = profiles.get(key);
      if (!project) {
        project = { name: title, label: documentFor(title), samples: [], seen: new Set(), liveIds: new Set(), urls: new Set() };
        profiles.set(key, project);
      }
      return project;
    }
    function addSample(project, doc) {
      if (!project || !doc) return;
      if (doc.tabId === undefined && doc.url && project.urls.size < 300) project.urls.add(doc.url);
      const sampleKey = doc.body ? JSON.stringify([doc.text, doc.body.text]) : doc.text;
      if (!sampleKey || project.seen.has(sampleKey) || project.samples.length >= MAX_SAMPLES) return;
      project.seen.add(sampleKey);
      project.samples.push(doc);
    }

    const live = new Map(groups.map((group) => {
      const profile = profileFor(group.title);
      if (profile) profile.isLive = true;
      return [group.id, profile];
    }));
    const candidates = [];
    const subjectCandidates = [];
    const titles = new Map();
    // A large window's shortlist and embedding batches should survive tab-strip reordering.
    const orderedTabs = tabs.length > MAX_CLUSTER_TABS ? [...tabs].sort((a, b) => a.id - b.id) : tabs;
    for (const tab of orderedTabs) {
      const doc = webDocument(tab);
      if (!doc || doc.utility || !Number.isInteger(tab.id)) continue;
      if (doc.body) {
        const title = keyFor(tab.title);
        if (!titles.has(title)) titles.set(title, []);
        titles.get(title).push(doc);
      }
      if (tab.groupId >= 0) {
        const project = live.get(tab.groupId);
        if (project) {
          project.liveIds.add(tab.id);
          doc.tabId = tab.id;
          addSample(project, doc);
        }
      }
      const reassess = (reassessGrouped || owned.has(tab.id)) && live.has(tab.groupId);
      if (!tab.pinned && tab.status !== 'loading' && tab.autoSortExcluded !== true) {
        const entry = { tab, doc, currentProject: tab.groupId >= 0 ? live.get(tab.groupId) : null };
        if (tab.groupId < 0 || reassess) candidates.push(entry);
        if (tab.groupId < 0 || reassess || subjectGroups.has(tab.groupId)) subjectCandidates.push(entry);
      }
    }
    // A portal can serve quite different documents behind the same title.
    // Detect that from the open pages even when the portal's name is novel.
    for (const copies of titles.values()) {
      if (copies.length < 2 || new Set(copies.map((doc) => doc.url)).size < 2 ||
          new Set(copies.map((doc) => doc.body.text)).size < 2) continue;
      for (const doc of copies) {
        doc.weakTitle = true;
        doc.heading = '';
      }
    }

    for (const collection of collections.slice(0, MAX_PROFILES)) {
      const project = profileFor(collection.title);
      for (const group of (collection.groups || []).slice(0, MAX_SAMPLES)) {
        const target = project || profileFor(group.title);
        if (!target) continue;
        addSample(target, documentFor(cleanName(group.title)));
        for (const tab of (group.tabs || []).slice(0, MAX_SAMPLES)) addSample(target, webDocument(tab));
      }
    }
    for (const group of savedGroups.slice(0, MAX_PROFILES)) {
      const project = profileFor(group.title);
      if (!project) continue;
      for (const tab of (group.tabs || []).slice(0, MAX_SAMPLES)) addSample(project, webDocument(tab));
    }
    candidates.sort((a, b) => Number(Boolean(b.tab.active)) - Number(Boolean(a.tab.active)) ||
      (b.tab.lastAccessed || 0) - (a.tab.lastAccessed || 0) ||
      (usage.visits?.[b.tab.id] || 0) - (usage.visits?.[a.tab.id] || 0));
    return { profiles: [...profiles.values()], candidates, subjectCandidates };
  }

  function texts(input) {
    const { profiles, subjectCandidates } = dataFor(input);
    if (!subjectCandidates.length) return [];
    // The encoder batches these strings and reuses cached vectors. Present
    // every eligible page so large windows get the same coverage as small ones.
    const ordered = new Set(subjectCandidates.map((entry) => entry.doc.text).filter(Boolean));
    for (const { doc } of subjectCandidates) if (doc.body) ordered.add(doc.body.text);
    if (root.LocalPurposeHead) for (const { doc } of subjectCandidates) {
      if (doc.combined) ordered.add(doc.combined);
      if (doc.focus) ordered.add(doc.focus);
    }
    if (subjectCandidates.some(({ doc }) => !doc.ignoreSubject && (doc.lesson || doc.body || doc.keys.size >= 3))) {
      for (const subject of subjects) for (const example of subject.examples) ordered.add(example);
    }
    if (subjectCandidates.some(({ doc }) => doc.body || doc.retail || doc.keys.size >= 2)) {
      for (const example of purposeExamples.values()) ordered.add(example);
    }
    for (const project of profiles) {
      if (project.label.text) ordered.add(project.label.text);
      for (const sample of project.samples) {
        if (sample.text) ordered.add(sample.text);
        if (sample.body) ordered.add(sample.body.text);
        if (root.LocalPurposeHead && sample.combined) ordered.add(sample.combined);
        if (sample.focus) ordered.add(sample.focus);
      }
    }
    // The multilingual group reviewer only runs on smaller windows.
    if ((input.tabs || []).length > MAX_CLUSTER_TABS) return [...ordered];
    const fullTabText = new Set(subjectCandidates.map(({doc}) => doc.combined).filter(Boolean));
    for (const project of profiles) for (const sample of project.samples) {
      if (Number.isInteger(sample.tabId) && sample.combined) fullTabText.add(sample.combined);
    }
    if (root.PublicTabAffinity) {
      for (const {tab, doc} of subjectCandidates) {
        if (doc.host !== 'mail.google.com' && !doc.utility && !doc.weakTitle && tab.title) {
          ordered.add(tab.title);
          fullTabText.add(tab.title);
        }
      }
    }
    const primary = [...ordered];
    Object.defineProperty(primary, 'e5Texts', {value: [...fullTabText]});
    return primary;
  }

  function cosine(a, b, vectors) {
    const x = vectors?.get(a.text);
    const y = vectors?.get(b.text);
    if (!x?.length || x.length !== y?.length) return 0;
    let dot = 0;
    for (let i = 0; i < x.length; i++) dot += x[i] * y[i];
    return Number.isFinite(dot) ? Math.max(0, Math.min(1, dot)) : 0;
  }

  // Compare title and body separately so a long product title cannot truncate
  // its description, and two tabs called “Reading” can have different topics.
  function compareText(a, b, compare) {
    if (!a.body && !b.body) return compare(a, b);
    const useA = !a.body || !a.weakTitle;
    const useB = !b.body || !b.weakTitle;
    const weightA = a.weakTitle ? 1 : 0.84;
    const weightB = b.weakTitle ? 1 : 0.84;
    let best = useA && useB ? compare(a, b) : 0;
    if (a.body && useB) best = Math.max(best, weightA * compare(a.body, b));
    if (b.body && useA) best = Math.max(best, weightB * compare(a, b.body));
    if (a.body && b.body) best = Math.max(best, Math.min(weightA, weightB) * compare(a.body, b.body));
    return best;
  }

  function similarity(a, b, vectors) {
    return vectors ? compareText(a, b, (x, y) => cosine(x, y, vectors)) : 0;
  }

  function sharedWords(a, b) {
    return [...a.keys].filter((key) => b.keys.has(key));
  }

  function lexicalMatch(a, b, isLabel) {
    if (!a.keys.size || !b.keys.size) return 0;
    if (a.text.toLowerCase() === b.text.toLowerCase()) return 0.96;
    const shared = sharedWords(a, b);
    if (!shared.length) return 0;
    if (isLabel && shared.length === b.keys.size) return 0.92;
    if (shared.some((key) => /\d/.test(key) && /\p{L}/u.test(key) && key.length >= 4)) return 0.91;
    const coverage = shared.length / Math.sqrt(a.keys.size * b.keys.size);
    return Math.min(0.95, 0.24 + Math.min(0.33, 0.135 * shared.length) + 0.42 * coverage);
  }

  function topicLexical(a, b, isLabel = false) {
    return compareText(a, b, (x, y) => {
      // Page bodies contain incidental words. A label or a product identifier
      // can stand alone; other comparisons need at least two shared words.
      if ((x === a.body || y === b.body) && !(isLabel && y === b)) {
        const shared = sharedWords(x, y);
        if (shared.length < 2 && !shared.some((word) => /\d/.test(word) && /\p{L}/u.test(word))) return 0;
      }
      return lexicalMatch(x, y, isLabel && y === b);
    });
  }

  function contentScore(lexical, semantic) {
    // Semantic neighbors can share no literal words. Require a fairly close
    // neighbor unless lexical or behavioral evidence also supports it.
    const meaning = Math.max(0, (semantic - 0.22) * 1.65);
    return Math.min(0.98, Math.max(lexical, meaning) + Math.min(lexical, meaning) * 0.16);
  }

  function edge(usage, a, b) {
    const key = a < b ? a + ':' + b : b + ':' + a;
    const weight = Number(usage.edges?.[key]);
    return Number.isFinite(weight) && weight > 0 ? weight : 0;
  }

  function tabNeighbors(edges) {
    const neighbors = new Map();
    function insert(id, neighbor, count) {
      if (!neighbors.has(id)) neighbors.set(id, []);
      neighbors.get(id).push([neighbor, Math.min(8, count)]);
    }
    for (const [pair, count] of Object.entries(edges || {})) {
      const [left, right] = pair.split(':').map(Number);
      if (!Number.isInteger(left) || !Number.isInteger(right) || !Number.isFinite(count) || count <= 0) continue;
      insert(left, right, count);
      insert(right, left, count);
    }
    return neighbors;
  }

  function rankedProject(entry, project, usage, vectors, neighbors) {
    const { tab, doc } = entry;
    const archived = doc.text && project.urls.has(doc.url);
    let content = 0;
    let semantic = 0;
    let supports = 0;
    for (const sample of [project.label, ...project.samples]) {
      if (sample.tabId === tab.id) continue;
      const meaning = similarity(doc, sample, vectors);
      const lexical = topicLexical(doc, sample, sample === project.label);
      content = Math.max(content, contentScore(lexical, meaning));
      semantic = Math.max(semantic, meaning);
      if (meaning >= 0.34) supports++;
      // Short project descriptions and long shopping listings often share
      // just one distinctive noun. Accept that overlap only when the encoder
      // independently places the entire documents close to one another.
      if (meaning >= 0.40 && lexical >= 0.38) content = Math.max(content, 0.63 + (meaning - 0.40) * 0.75);
    }
    const viaOpener = project.liveIds.has(tab.openerTabId);
    let switches = 0;
    for (const [id, count] of neighbors.get(tab.id) || []) {
      if (project.liveIds.has(id)) switches += count;
    }
    // A frequently visited general-purpose page can accumulate a few switches
    // to almost every project. Discount occasional transitions on those tabs.
    const visits = Number(usage.visits?.[tab.id]) || 0;
    if (visits > 10) switches *= Math.min(1, 4 * switches / visits);
    let behavior = Math.min(0.88, 0.19 * Math.log2(1 + switches) + (switches >= 3 ? 0.22 : 0));
    if (viaOpener) behavior = Math.min(0.98, Math.max(0.46, behavior) + Math.min(0.20, switches * 0.14));
    if (archived) content = 1;
    let recentLink = 0;
    if (content >= 0.35 && behavior >= 0.35 && usage.recent?.[tab.id]) {
      for (const [id] of neighbors.get(tab.id) || []) if (project.liveIds.has(id)) {
        recentLink = Math.max(recentLink, Math.min(1, usage.recent[tab.id], usage.recent[id] || 0));
      }
    }
    const score = Math.max(content, behavior) + 0.34 * Math.min(content, behavior) + 0.04 * recentLink;
    const reason = behavior > content
      ? (viaOpener ? 'Opened from a tab in this project.' : 'You often switch between this tab and the project.')
      : (archived ? 'This page is already in the project archive.' : 'Its topic matches the project name or examples.');
    return { score, content, switches, semantic, supports, reason };
  }

  function nameForPair(a, b) {
    let best = [];
    let run = [];
    const after = new Map();
    const other = b.words.map(stem);
    for (let i = 1; i < other.length; i++) {
      if (!after.has(other[i - 1])) after.set(other[i - 1], new Set());
      after.get(other[i - 1]).add(other[i]);
    }
    for (const word of a.words) {
      const key = stem(word);
      if (b.keys.has(key)) {
        if (!after.get(stem(run.at(-1) || ''))?.has(key) || run.length === 3) run = [];
        run.push(word);
        if (run.length > best.length) best = [...run];
      } else run = [];
    }
    const title = best.some((word) => !modifiers.has(stem(word))) ? best.join(' ') : '';
    return title ? title[0].toUpperCase() + title.slice(1) : '';
  }

  // Compare every pair in small windows. In large ones, retrieve neighbors by
  // observed use, shared words and locality-sensitive hashes of embeddings.
  // Every tab gets a search, including a new tab at the end of a large window.
  function peerLists(items, usageNeighbors, vectors) {
    const buckets = new Map();
    const byId = new Map(items.map((item, index) => [item.tab.id, index]));
    function keys(doc) {
      const result = new Set();
      for (const part of doc.body ? [doc, doc.body] : [doc]) {
        for (const word of part.keys) result.add('w:' + word);
        const vector = vectors?.get(part.text);
        if (!vector?.length) continue;
        for (let band = 0; band < 8; band++) {
          let bits = 0;
          for (let bit = 0; bit < 6; bit++) {
            const dim = (band * 53 + bit * 37) % vector.length;
            bits = (bits << 1) | Number(vector[dim] >= 0);
          }
          result.add('s:' + band + ':' + bits);
        }
      }
      return [...result];
    }
    if (items.length <= MAX_CLUSTER_TABS) return items.map(() => [...byId.values()]);
    const lookupKeys = items.map(({ doc }) => keys(doc));
    for (const [index, itemKeys] of lookupKeys.entries()) for (const key of itemKeys) {
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(index);
    }
    const peers = items.map(() => new Set());
    function link(i, j) {
      if (j === undefined || i === j) return;
      peers[i].add(j);
      peers[j].add(i);
    }
    for (const [index, { tab }] of items.entries()) {
      link(index, byId.get(tab.openerTabId));
      for (const [other] of usageNeighbors.get(tab.id) || []) link(index, byId.get(other));
      const sorted = lookupKeys[index].map((key) => buckets.get(key)).sort((a, b) => a.length - b.length);
      let budget = MAX_CLUSTER_TABS;
      for (const bucket of sorted) {
        if (budget <= 0) break;
        // A common word or hash bin must never cause a quadratic scan.
        const stride = Math.max(1, Math.floor(bucket.length / 10));
        for (let n = index % stride; n < bucket.length && budget > 0; n += stride) {
          const other = bucket[n];
          if (other === index || peers[index].has(other)) continue;
          link(index, other);
          budget--;
        }
      }
    }
    return peers;
  }

  function workspaceGroups(items, peers, usage, vectors, usageNeighbors, reservedNames, result) {
    const anchors = new Map();
    const byTab = new Map();
    const occupied = new Set();
    for (const [index, entry] of items.entries()) {
      const { doc, tab } = entry;
      if (doc.retail || !doc.heading || reservedNames.has(keyFor(doc.heading))) continue;
      // A frequently revisited reference beside a product can identify the
      // workspace even when its title is just the name of a team or invention.
      if (!doc.projectHeading && ![...peers[index]].some((j) =>
        items[j].doc.retail && edge(usage, tab.id, items[j].tab.id) >= 4)) continue;
      const key = keyFor(doc.heading);
      let anchor = anchors.get(key);
      if (!anchor) {
        anchor = { name: doc.heading, label: documentFor(doc.heading), samples: [], urls: new Set(), liveIds: new Set(), members: [] };
        anchors.set(key, anchor);
      }
      if (anchor.samples.length < MAX_SAMPLES) anchor.samples.push(doc);
      anchor.liveIds.add(tab.id);
      byTab.set(index, anchor);
    }

    for (const [index, entry] of items.entries()) {
      if (byTab.has(index)) continue;
      const eligible = new Set();
      for (const peer of peers[index]) if (byTab.has(peer)) eligible.add(byTab.get(peer));
      const ranked = [...eligible].map((anchor) => ({ anchor, ...rankedProject(entry, anchor, usage, vectors, usageNeighbors) }))
        .sort((a, b) => b.score - a.score);
      const best = ranked[0];
      if (!best || best.score < THRESHOLD) continue;
      // Suppress the ambiguous page here and in subsequent pair discovery.
      // Otherwise it could seed a competing group with one of these workspaces.
      occupied.add(index);
      if (best.score - Math.max(ranked[1]?.score || 0, entry.otherScore || 0) >= MARGIN) {
        best.anchor.members.push({ entry, reason: best.reason });
      }
    }
    for (const [index, anchor] of byTab) {
      if (!anchor.members.length) continue;
      occupied.add(index);
      result.push({ tabId: items[index].tab.id, project: anchor.name, reason: 'This workspace identifies the project for related tabs.' });
    }
    for (const anchor of anchors.values()) {
      if (!anchor.members.length) continue;
      reservedNames.add(keyFor(anchor.name));
      for (const { entry, reason } of anchor.members) result.push({ tabId: entry.tab.id, project: anchor.name, reason });
    }
    return occupied;
  }

  function inferGroups(items, usage, vectors, reservedNames, result, usageNeighbors, useWorkspaces = true, purposes = new Map(), learnedMetric = false) {
    // Require a reciprocal best match for a seed. This prevents a generic
    // bridge page from chaining distinct projects into the same group.
    const peers = peerLists(items, usageNeighbors, vectors);
    const occupied = useWorkspaces ? workspaceGroups(items, peers, usage, vectors, usageNeighbors, reservedNames, result) : new Set();
    // A reference tab can identify the project a purchase is for. Workspace
    // matches therefore precede the general shopping/reading/sports fallback.
    for (const [i, entry] of items.entries()) if (!occupied.has(i) && purposes.has(entry.tab.id)) {
      const choice = purposes.get(entry.tab.id);
      if (choice) result.push(choice);
      occupied.add(i);
    }
    const neighbors = items.map(() => []);
    for (let i = 0; i < items.length; i++) for (const j of peers[i]) {
      if (i >= j || occupied.has(i) || occupied.has(j) || items[i].otherScore >= THRESHOLD - 0.1 || items[j].otherScore >= THRESHOLD - 0.1) continue;
      const a = items[i];
      const b = items[j];
      if (a.doc.url === b.doc.url) continue;
      const related = edge(usage, a.tab.id, b.tab.id);
      const opener = a.tab.openerTabId === b.tab.id || b.tab.openerTabId === a.tab.id;
      let name = (a.doc.body && a.doc.weakTitle || b.doc.body && b.doc.weakTitle) ? '' : nameForPair(a.doc, b.doc);
      if (!name && (a.doc.body || b.doc.body)) {
        const fromText = nameForPair(a.doc.body || a.doc, b.doc.body || b.doc);
        if (fromText.split(' ').length >= 2 && fromText.length <= 48) name = fromText;
      }
      let semantic = similarity(a.doc, b.doc, vectors);
      if (learnedMetric && root.LocalPairMetric) {
        const left = vectors?.get(a.doc.combined);
        const right = vectors?.get(b.doc.combined);
        if (left && right && (related >= 3 || opener || dotProduct(left, right) >= 0.34)) {
          const affinity = root.LocalPairMetric.score(left, right);
          if (affinity >= Math.max(0.60, root.LocalPairMetric.cutoff + 0.12)) semantic = Math.max(semantic, affinity);
        }
      }
      let score = contentScore(topicLexical(a.doc, b.doc), semantic) + Math.min(0.24, related * 0.05 + (opener ? 0.12 : 0));
      // For paraphrases with no shared words, borrow the shorter page heading.
      // Use this only for strong semantic matches or corroborated co-usage.
      if (!name && (semantic >= 0.66 || (semantic >= 0.49 && (related >= 3 || opener)))) {
        const headings = [a.doc.heading, b.doc.heading].filter((value) => value.split(' ').length >= 2);
        name = headings.sort((left, right) => left.length - right.length)[0] || '';
        score = Math.max(score, 0.67 + (semantic - 0.49) * 0.5);
      }
      if (!name || reservedNames.has(keyFor(name))) continue;
      if (score < 0.67 || (name.length < 4 && score < 0.82)) continue;
      neighbors[i].push({ index: j, name, score });
      neighbors[j].push({ index: i, name, score });
    }
    for (const list of neighbors) list.sort((a, b) => b.score - a.score);
    const assigned = new Set();
    for (let i = 0; i < items.length; i++) {
      const best = neighbors[i][0];
      if (!best || assigned.has(i) || neighbors[best.index][0]?.index !== i) continue;
      const competing = (list) => list.some((other) => keyFor(other.name) !== keyFor(best.name) && best.score - other.score < 0.09);
      if (competing(neighbors[i]) || competing(neighbors[best.index])) continue;
      if (reservedNames.has(keyFor(best.name))) continue;
      // Every additional member must independently match both seeds with the
      // same descriptive phrase. No recursively expanding clusters.
      const partners = new Set(neighbors[best.index].filter((other) => keyFor(other.name) === keyFor(best.name))
        .map((other) => other.index));
      const cluster = [i, best.index];
      for (const candidate of neighbors[i]) {
        if (candidate.index === best.index || assigned.has(candidate.index) || keyFor(candidate.name) !== keyFor(best.name)) continue;
        if (partners.has(candidate.index)) cluster.push(candidate.index);
      }
      for (const index of cluster) {
        assigned.add(index);
        result.push({ tabId: items[index].tab.id, project: best.name, reason: 'These tabs share a distinct topic.' });
      }
      reservedNames.add(keyFor(best.name));
    }
  }

  // Try the broad subject before generating a name from repeated title words.
  // Lesson text can be paraphrased. Compare it against every subject, using
  // both the bundled model's subject description and actual course tabs.
  function subjectAssignments(entries, profiles, neighbors, vectors) {
    const existing = new Map(profiles.map((p) => [keyFor(p.name), p]));
    const anchors = new Map(subjects.map((subject) => [subject, []]));
    const direct = new Map();
    for (const subject of subjects) {
      const profile = existing.get(keyFor(subject.name));
      if (!profile) continue;
      for (const id of profile.liveIds) direct.set(id, subject);
      anchors.set(subject, profile.samples.filter((doc) => !doc.ignoreSubject).slice(0, MAX_SAMPLES));
    }
    for (const entry of entries) {
      const { doc } = entry;
      if (doc.ignoreSubject) continue;
      const courses = subjects.filter((s) => s.course.test(doc.subjectText) || keyFor(doc.heading) === keyFor(s.name));
      let matches = courses.length ? courses : subjects.filter((s) => s.topic.test(doc.subjectText));
      if (!matches.length && doc.body) {
        const bodyCourses = subjects.filter((s) => s.course.test(doc.body.subjectText));
        const bodyTopics = subjects.filter((s) => s.topic.test(doc.body.subjectText));
        matches = bodyCourses.length ? bodyCourses.filter((s) => doc.lesson || bodyTopics.includes(s)) : bodyTopics;
      }
      if (matches.length !== 1) continue;
      const subject = matches[0];
      direct.set(entry.tab.id, subject);
      if (anchors.get(subject).length < MAX_SAMPLES) anchors.get(subject).push(doc);
    }

    const buckets = new Map();
    for (const entry of entries) {
      const { tab, doc, currentProject } = entry;
      if (doc.ignoreSubject) continue;
      let subject = direct.get(tab.id);
      if (!subject && (doc.lesson || doc.body || doc.keys.size >= 3)) {
        const ranked = subjects.map((s) => {
          const samples = anchors.get(s);
          const meanings = s.examples.map((example) => similarity(doc, { text: example }, vectors)).sort((a, b) => b - a);
          const meaning = meanings[0];
          let nearest = 0;
          for (const sample of samples) if (sample.tabId !== tab.id) nearest = Math.max(nearest, similarity(doc, sample, vectors));
          // A vaguely worded assignment needs independent support from either
          // repeated use or its meaning. The site hosting it is never enough.
          let switches = 0;
          for (const [id, count] of neighbors.get(tab.id) || []) if (direct.get(id) === s) switches += count;
          const opened = direct.get(tab.openerTabId) === s;
          return { subject: s, meaning, nearest, secondMeaning: meanings[1], anchored: samples.length > 0 || existing.has(keyFor(s.name)),
            score: Math.max(meaning, 0.65 * nearest + 0.35 * meaning) + (switches >= 4 ? 0.25 : opened ? 0.10 : 0),
            switches };
        }).sort((a, b) => b.score - a.score);
        const [first, next] = ranked;
        const margin = first.score - next.score;
        const courseEvidence = doc.lesson && first.anchored && margin >= 0.09 &&
          (first.meaning >= 0.34 || first.nearest >= 0.48 && first.meaning >= 0.22 || first.switches >= 4);
        const relatedReading = first.anchored && margin >= 0.12 &&
          (first.meaning >= 0.45 && first.secondMeaning >= 0.16 || first.nearest >= 0.56 && first.meaning >= 0.24);
        const independentLesson = (doc.lesson || doc.body) && margin >= 0.16 && first.meaning >= 0.54 && first.secondMeaning >= 0.25;
        if (courseEvidence || relatedReading || independentLesson) subject = first.subject;
      }
      if (!subject) continue;
      const name = keyFor(subject.name);
      // A tab in a deliberately named project can contain history or science
      // research. Only roll it up if the source name also fits the subject, or
      // is a narrower phrase drawn from this tab's title.
      if (currentProject && keyFor(currentProject.name) !== name) {
        const label = keyFor(currentProject.name);
        const narrow = currentProject.label.keys.size >= 2 && lexicalMatch(doc, currentProject.label, true) >= 0.9;
        if (!subject.course.test(label) && !subject.topic.test(label) && !narrow) continue;
      }
      if (!buckets.has(subject)) buckets.set(subject, []);
      buckets.get(subject).push(entry);
    }

    const assignments = new Map();
    for (const [subject, members] of buckets) {
      const target = existing.get(keyFor(subject.name));
      if (!target && new Set(members.map((entry) => entry.doc.url)).size < 2) continue;
      for (const { tab, currentProject } of members) {
        assignments.set(tab.id, currentProject === target && target ? null : {
          tabId: tab.id, project: target?.name || subject.name, subject: true,
          reason: 'These pages cover topics within ' + subject.name + '.'
        });
      }
    }
    return assignments;
  }

  function activityAssignments(entries, profiles, neighbors, vectors) {
    const existing = new Map();
    for (const profile of profiles) {
      const name = purposeName(profile.name);
      if (!existing.has(name) || !existing.get(name).isLive && profile.isLive) existing.set(name, profile);
    }
    const buckets = new Map();
    const eventCandidates = [];
    for (const entry of entries) {
      const { doc } = entry;
      const title = doc.subjectText;
      const body = doc.body?.subjectText || '';
      const evidence = title + ' ' + body;
      const meaning = (name) => similarity(doc, { text: purposeExamples.get(name) }, vectors);
      let name;
      if (doc.retail) {
        const ranked = purchaseTypes.map(([type, pattern]) => {
          const label = 'Shopping · ' + type;
          return { label, score: meaning(label) + (pattern.test(title) ? 0.64 : pattern.test(body) ? 0.47 : 0) };
        }).sort((a, b) => b.score - a.score);
        if (ranked[0].score >= 0.52 && ranked[0].score - ranked[1].score >= 0.12) name = ranked[0].label;
      } else {
        const eventHost = /(?:^|\.)(?:devpost\.com|mlh\.io|luma\.com|lu\.ma|hackclub\.com|eventbrite\.(?:com|ca|co\.uk))$/.test(doc.host);
        const contestHost = devpostEventHost.test(doc.host) ||
          /(?:^|\.)mlh\.io$/.test(doc.host) && /\/(?:events|seasons|hackathons)\//.test(doc.path);
        const eventName = /\b(?:hackathons?|hack a thons?|makeathons?|codeathons?|[a-z]{2,}hacks|[a-z]{2,}hackathon)\b/i.test(title) ||
          /\bHack[A-Z][A-Za-z0-9]+\b/.test(entry.tab.title || '') && /\b(?:hackers|demo|prizes|team registration)\b/.test(evidence);
        const hackSkills = /\b(?:life ?hacks?|growth hacking|ethical hacking|hacking tutorials?|penetration testing|cybersecurity tutorial|hack your|hacking tips)\b/.test(evidence);
        const otherEvent = /\b(?:meetup|conference|webinar|office hours|lecture|keynote|happy hour|retreat|concert|(?:networking|social) mixer|marathon|walkathon|readathon|telethon|triathlon|career fair)\b/.test(title);
        const eventDetails = [/\b(?:register|registration|rsvp|join a team|find teammates|hackers)\b/,
          /\b(?:build|prototype|coding|hacking|hackathon)\b/,
          /\b(?:submission|submit|judg(?:e|es|ing)|prizes?|24 hours?|48 hours?|demo day)\b/];
        const details = eventDetails.filter((pattern) => pattern.test(evidence)).length;
        if (!hackSkills && (eventName || contestHost || !otherEvent && /\bhackathons?\b/.test(body) && details >= 2 ||
            /(?:^|\.)(?:lu\.ma|luma\.com)$/.test(doc.host) && doc.path !== '/' && /\b(?:hack|hacks)\b/.test(title) ||
            !otherEvent && details === 3 && meaning('Hackathons') >= (eventHost ? 0.26 : 0.42))) name = 'Hackathons';
        else if (!otherEvent && !hackSkills) {
          const sprint = /\b(?:civic innovation|social innovation|innovation|coding|builder|engineering|design|prototype|build) (?:weekend|sprint|challenge)\b/.test(title);
          const coined = /\b[a-z]{3,}athon\b/.test(title) && /\b(?:build|solve|code|coding|prototype|maker)\b/.test(evidence);
          const application = /\b(?:team application|event application|team registration|demo submission|submit (?:your )?(?:team|demo|project))\b/.test(evidence);
          if (eventHost && doc.path !== '/' && (details || sprint || coined) || application) {
            eventCandidates.push({entry, themed: eventHost && (sprint || coined), application});
          }
        }
        if (!name && (/\b(?:outside reading|independent reading|reading for pleasure|personal reading list|book club|to be read|leisure reading)\b/.test(evidence) ||
            /(?:^|\.)(?:goodreads\.com|thestorygraph\.com)$/.test(doc.host) && /\/(?:book|shelf|reading|series)/.test(doc.path))) name = 'Outside reading';
        else if (!name && (/\b(?:assigned reading|reading list|reading assignment|reading comprehension|class reading|assigned chapters?|reading log|reading journal)\b/.test(evidence) ||
            /(?:^|\.)(?:readwise\.io|instapaper\.com)$/.test(doc.host))) name = 'Reading';
        else if (!name && (/\b(?:basketball|soccer|football|baseball|softball|athletics|tennis|lacrosse|swimming|volleyball|badminton|hockey|cricket|track and field|rugby)\b/.test(evidence) &&
            /\b(?:teams?|matches|match|practice|schedule|drills?|standings|scores?|training|championship|players?|league|tournament|playoffs?|season|fixtures?|coach)\b/.test(evidence) ||
            /(?:^|\.)(?:espn\.com|nba\.com|nfl\.com|mlb\.com|nhl\.com|uefa\.com|fifa\.com)$/.test(doc.host) && doc.keys.size >= 2)) name = 'Sports';
        if (!name && !hackSkills) {
          const reading = /\b(?:novels?|books?|chapters?|ebook|paperback|reading|audiobooks?)\b/.test(evidence) &&
            !/\b(?:sensor reading|speed reading|reading glasses|reading code|documentation)\b/.test(evidence);
          const sport = /\b(?:athletes?|scoreboard|league|playoffs?|fixtures?|semifinals?|coach|drills)\b/.test(evidence);
          const eligible = [...(reading ? ['Reading', 'Outside reading'] : []), ...(sport ? ['Sports'] : [])];
          const ranked = eligible.map((label) => ({ label, score: meaning(label) })).sort((a, b) => b.score - a.score);
          if (ranked[0]?.score >= 0.43 && ranked[0].score - (ranked[1]?.score || 0) >= 0.09) name = ranked[0].label;
        }
      }
      if (!name) continue;
      if (!buckets.has(name)) buckets.set(name, []);
      buckets.get(name).push(entry);
    }
    const hackGroup = existing.get('hackathons');
    const directEvents = buckets.get('Hackathons') || [];
    if (hackGroup || directEvents.length) {
      const events = new Set([...(hackGroup?.liveIds || []), ...directEvents.map(({ tab }) => tab.id)]);
      const examples = [...(hackGroup?.samples || []), ...directEvents.slice(0, MAX_SAMPLES).map(({ doc }) => doc)];
      const eventCount = new Set(examples.map((sample) => sample.url).filter(Boolean)).size;
      for (const {entry, themed, application} of eventCandidates) {
        const { tab, doc } = entry;
        const switches = (neighbors.get(tab.id) || []).reduce((sum, [id, count]) => sum + (events.has(id) ? count : 0), 0);
        const nearest = Math.max(0, ...examples.filter((sample) => sample.tabId !== tab.id).map((sample) => similarity(doc, sample, vectors)));
        const opened = events.has(tab.openerTabId);
        // A coding/innovation sprint among several confirmed event pages
        // can belong with them even on a new ticketing or application site.
        const eventReading = themed && eventCount >= 2 && nearest >= 0.22 &&
          similarity(doc, {text: purposeExamples.get('Hackathons')}, vectors) >= 0.23;
        if (eventReading || (switches >= 4 || opened) && nearest >= 0.42 || application && opened && switches >= 3) directEvents.push(entry);
      }
      buckets.set('Hackathons', directEvents);
    }
    const matches = new Map();
    for (const [name, members] of buckets) {
      const target = existing.get(purposeName(name));
      if (!target && new Set(members.map(({ doc }) => doc.url)).size < 2) continue;
      for (const { tab, currentProject } of members) {
        matches.set(tab.id, currentProject === target && target ? null :
          { tabId: tab.id, project: target?.name || name, subject: true, reason: 'These pages share the same activity.' });
      }
    }
    return matches;
  }

  // Older versions created groups from short repeated title phrases. Replay
  // that narrow inference for callers checking the provenance of a live group.
  function matchesGeneratedTitle({ group, tabs, usage = {}, vectors }) {
    if (!group?.title || !Array.isArray(tabs)) return false;
    const items = tabs.map((tab) => ({ tab, doc: webDocument({ ...tab, pageContent: undefined }) }));
    if (items.some(({ doc }) => !doc || doc.utility) || new Set(items.map(({ doc }) => doc.url)).size < 2) return false;
    // 3.0 discovered repeated phrases before 3.1 introduced workspace
    // headings. In particular a Docs title can start with the student's name
    // while the classroom assignment starts with the shared topic phrase.
    const neighbors = tabNeighbors(usage.edges);
    return [true, false].some((useWorkspaces) => {
      const predicted = [];
      inferGroups(items, usage, vectors, new Set(), predicted, neighbors, useWorkspaces);
      return predicted.length === items.length && predicted.every((assignment) => assignment.project === group.title);
    });
  }

  // Established groups and newly opened workspaces compete for the same
  // pages. A group's generic "engineering notebook" similarity cannot erase
  // a different project name or borrow the new workspace's switch history.
  function competingWorkspaces(candidates, profiles, usage, neighbors, vectors, owned) {
    const anchors = new Map();
    const byId = new Map();
    const rivals = new Map();
    if (!profiles.length) return { byId, rivals };
    for (const entry of candidates) {
      const { tab, doc } = entry;
      if (!doc.namedWorkspace || !doc.heading || tab.groupId >= 0 && !owned.has(tab.id)) continue;
      const label = documentFor(doc.heading);
      if (profiles.some((p) => keyFor(p.name) === keyFor(doc.heading) || lexicalMatch(label, p.label, true) >= 0.90 ||
          p.urls.has(doc.url) || p.samples.some((s) => s.tabId !== tab.id && s.text === doc.text))) continue;
      const anchor = anchors.get(keyFor(doc.heading)) || { name: doc.heading, label, liveIds: new Set(), urls: new Set(), samples: [] };
      anchors.set(keyFor(doc.heading), anchor);
      anchor.liveIds.add(tab.id);
      if (anchor.samples.length < MAX_SAMPLES) anchor.samples.push(doc);
      byId.set(tab.id, anchor);
    }
    if (!anchors.size) return { byId, rivals };
    for (const profile of profiles) {
      profile.samples = profile.samples.filter((sample) => !byId.has(sample.tabId));
      for (const id of byId.keys()) profile.liveIds.delete(id);
    }
    const peers = peerLists(candidates, neighbors, vectors);
    for (const [index, entry] of candidates.entries()) {
      if (byId.has(entry.tab.id)) continue;
      const nearby = new Set();
      for (const i of peers[index]) {
        const anchor = byId.get(candidates[i].tab.id);
        if (anchor) nearby.add(anchor);
      }
      const scores = [...nearby].map((anchor) => ({ anchor, ...rankedProject(entry, anchor, usage, vectors, neighbors) }))
        .sort((a, b) => b.score - a.score);
      if (scores[0]) rivals.set(entry.tab.id, { ...scores[0], margin: scores[0].score - (scores[1]?.score || 0) });
    }
    return { byId, rivals };
  }

  let decodedHead;
  function knownPurposes() {
    const source = root.LocalPurposeHead;
    if (!source) return null;
    if (decodedHead?.source === source) return decodedHead;
    const labels = [...new Set(source.labels)];
    function decode(packed) {
      const bytes = Uint8Array.from(atob(packed.data), (c) => c.charCodeAt(0));
      const values = new Int8Array(bytes.buffer);
      return packed.scales.map((scale, row) => Float32Array.from(
        values.subarray(row * source.dimension, (row + 1) * source.dimension), (v) => v * scale));
    }
    const centroids = decode(source.centers);
    const weights = decode(source.weights);
    const components = source.labels.map((label, i) => ({ target: labels.indexOf(label), center: centroids[i],
      weight: weights[i], offset: source.offsets[i] }));
    const wordWeights = Object.assign(Object.create(null), source.idf);
    decodedHead = {source, labels, components, wordWeights, cache: new WeakMap()};
    if (source.focusWeights) {
      const focusWeights = decode(source.focusWeights);
      const focusCenters = decode(source.focusCenters);
      decodedHead.focus = {source, labels, cache:new WeakMap(), components: components.map((c, i) => ({
        target:c.target, center:focusCenters[i], weight:focusWeights[i], offset:source.focusOffsets[i]}))};
    }
    return decodedHead;
  }

  function dotProduct(x, y) {
    let sum = 0;
    for (let i = 0; i < x.length; i++) sum += x[i] * y[i];
    return sum;
  }

  function purposeEvidence(vector, head) {
    if (!vector || vector.length !== head.source.dimension) return null;
    if (head.cache.has(vector)) return head.cache.get(vector);
    const scores = new Float32Array(head.labels.length).fill(-Infinity);
    const centers = new Float32Array(head.labels.length).fill(-1);
    for (const component of head.components) {
      const {target} = component;
      const affinity = dotProduct(vector, component.center);
      const logit = dotProduct(vector, component.weight) + component.offset + 0.24 * affinity;
      if (logit > scores[target]) {
        scores[target] = logit;
        centers[target] = affinity;
      }
    }
    const item = {scores, centers};
    head.cache.set(vector, item);
    return item;
  }

  function probabilities(scores) {
    const best = Math.max(...scores);
    const probs = Float32Array.from(scores, (v) => Math.exp((v - best) / 0.038));
    const sum = probs.reduce((total, v) => total + v, 0);
    return probs.map((value) => value / sum);
  }

  function repeatedTopicWords(doc, weights) {
    const body = doc.body?.keys || new Set();
    const repeated = new Set([...doc.keys].filter((key) => body.has(key)));
    const mass = (terms) => Math.sqrt([...terms].reduce((n, key) => n + (weights[key] || 5) ** 2, 0));
    return {body, repeated, bodyNorm:mass(body), repeatNorm:mass(repeated)};
  }

  function repeatedTopicMatch(a, b, weights) {
    function overlap(first, second, norm) {
      let credit = 0;
      for (const word of first) if (second.has(word)) credit += (weights[word] || 5) ** 2;
      return credit / (norm + 1);
    }
    const cross = Math.max(overlap(a.repeated, b.body, a.repeatNorm * b.bodyNorm),
      overlap(b.repeated, a.body, b.repeatNorm * a.bodyNorm));
    const shared = overlap(a.repeated, b.repeated, a.repeatNorm * b.repeatNorm);
    return 0.85 * Math.max(0, cross - 0.18) + 0.82 * Math.max(0, shared - 0.18);
  }

  // Local discriminants recognize recurring purposes across unrelated sites.
  // Each document casts a bounded vote for its neighbors. Three independent
  // neighbors can corroborate a weak page, but opening one popular inbox
  // repeatedly cannot supply arbitrary topic evidence to the rest of the window.
  function purposeContext(entries, profiles, usage, vectors, omittedLabels, owned) {
    const head = vectors?.size ? knownPurposes() : null;
    if (!head) return null;
    const rows = [];
    const index = new Map();
    const add = (entry, doc, id, project) => {
      if (!Number.isInteger(id) || index.has(id)) return;
      const vector = vectors.get(doc.combined);
      let evidence = purposeEvidence(vector, head);
      if (!evidence) return;
      const focused = doc.focus && head.focus && purposeEvidence(vectors.get(doc.focus), head.focus);
      if (focused) {
        const ratio = 0.60;
        evidence = {scores:evidence.scores.map((s, k) => (1-ratio)*s + ratio*focused.scores[k]),
          centers:evidence.centers.map((s, k) => Math.max(s, focused.centers[k]))};
      }
      if (vector.foundation && root.LocalBroadPurpose) {
        const broad = root.LocalBroadPurpose;
        const aux = broad.classify(vector.foundation);
        doc.adaptedScores = evidence.scores;
        let largest = -Infinity, runnerUp = -Infinity, first = -1;
        for (let k = 0; k < aux.length; k++) {
          if (aux[k] > largest) { runnerUp = largest; largest = aux[k]; first = k; }
          else if (aux[k] > runnerUp) runnerUp = aux[k];
        }
        // Calibrated on training pages presented with and without their own purpose.
        const familiarLogit = 2.35745 + 2.08021 * (largest - 0.61766) / 0.28286 +
          1.29515 * (largest - runnerUp - 0.41588) / 0.27842;
        doc.catalogFamiliarity = 1 / (1 + Math.exp(-familiarLogit));
        doc.catalogLabel = broad.labels[first];
        const shift = Math.max(...evidence.scores) - largest;
        const broadIndex = head.broadIndex ??= head.labels.map((name) => broad.labels.indexOf(name));
        evidence = {centers:evidence.centers, scores:evidence.scores.map((s, k) =>
          broadIndex[k] >= 0 ? aux[broadIndex[k]] + shift : s)};
      }
      index.set(id, rows.length);
      rows.push({entry, doc, id, project, vector, terms:repeatedTopicWords(doc, head.wordWeights), ...evidence});
    };
    for (const entry of entries) add(entry, entry.doc, entry.tab.id, entry.currentProject);
    for (const p of profiles) for (const doc of p.samples) add(null, doc, doc.tabId, p);
    if (rows.length < 2 && !profiles.length) return null;
    const ids = rows.map((r) => r.id);
    const live = new Map();
    for (const p of profiles) if (!live.has(purposeName(p.name)) || p.isLive) live.set(purposeName(p.name), p);
    const aliases = head.labels.map((label) => live.get(purposeName(label)));
    const peers = rows.length <= MAX_CLUSTER_TABS ? null : peerLists(rows.map((r) => ({doc:r.doc,tab:{id:r.id,
      openerTabId:r.entry?.tab.openerTabId}})), tabNeighbors(usage.edges), vectors);
    const links = rows.map((row, i) => {
      const neighbors = peers ? [...peers[i]] : rows.map((r,j) => j);
      const candidates = neighbors.filter((j) => j !== i).map((j) => {
        const other = rows[j];
        const affinity = dotProduct(row.vector, other.vector);
        const switches = edge(usage, ids[i], ids[j]);
        const opener = row.entry?.tab.openerTabId === ids[j] || other.entry?.tab.openerTabId === ids[i];
        const words = repeatedTopicMatch(row.terms, other.terms, head.wordWeights);
        const metric = root.LocalPairMetric?.score(row.vector, other.vector);
        return {j, affinity, switches, opener, words, metric};
      });
      const ordered = candidates.map((c) => c.affinity).sort((a,b) => a-b);
      const mid = Math.floor(ordered.length / 2);
      const median = ordered.length % 2 ? ordered[mid] : ((ordered[mid] || 0) + (ordered[mid-1] || 0)) / 2;
      return candidates.map((c) => ({...c, weight: 0.70 * Math.max(0, c.affinity - 0.55 * median - 0.04) +
        c.words + 0.57 * Math.max(0, (c.metric || 0) - 0.19) +
        0.72 * Math.min(1, Math.log1p(c.switches) / 2) + (c.opener ? 0.45 : 0)}));
    });
    let beliefs = rows.map((r) => probabilities(r.scores));
    const fixed = rows.map((r) => {
      const label = aliases.findIndex((alias) => alias && alias === r.project);
      if (label < 0 || !owned?.has(r.id)) return label;
      return Math.max(...r.scores) >= r.scores[label] + 0.15 ? -1 : label;
    });
    for (let pass = 0; pass < 3; pass++) {
      for (const [i, label] of fixed.entries()) if (label >= 0) {
        beliefs[i].fill(0);
        beliefs[i][label] = 1;
      }
      beliefs = rows.map((row, i) => {
        const scores = row.scores.slice();
        if (omittedLabels) for (const k of omittedLabels) scores[k] = -2;
        for (let k = 0; k < scores.length; k++) {
          let first = 0, second = 0, third = 0;
          for (const p of links[i]) {
            const vote = p.weight * beliefs[p.j][k];
            if (vote > first) { third = second; second = first; first = vote; }
            else if (vote > second) { third = second; second = vote; }
            else if (vote > third) third = vote;
          }
          scores[k] += 0.26 * (first + 0.55 * second + 0.30 * third);
        }
        return probabilities(scores);
      });
    }
    const decisions = rows.map((row, i) => {
      const p = beliefs[i];
      const best = fixed[i] >= 0 ? fixed[i] : p.indexOf(Math.max(...p));
      const confidence = p[best];
      const affinity = row.centers[best];
      // A named ontology is incomplete. An uncertain page stays available
      // for open-ended project discovery even if it has a nearest class.
      const linked = links[i].some((link) => (link.switches >= 3 || link.opener) && beliefs[link.j][best] >= 0.65);
      const confident = (affinity >= 0.19 && row.scores[best] >= 0.12 || linked) && confidence >= 0.45;
      return {best, confident, confidence, linked};
    });
    return {rows, links, beliefs, decisions, fixed, head, aliases};
  }

  function pairEvidence(context, omittedLabels) {
    const {rows, links, beliefs, decisions} = context;
    const peaks = rows.map((row) => Math.max(...row.scores.filter((_, k) => !omittedLabels?.has(k))));
    const pairs = [];
    for (const [i, list] of links.entries()) for (const link of list) {
      const j = link.j;
      if (j <= i) continue;
      let overlap = 0;
      let combined = -Infinity;
      for (let k = 0; k < beliefs[i].length; k++) {
        if (omittedLabels?.has(k)) continue;
        overlap += Math.sqrt(beliefs[i][k] * beliefs[j][k]);
        combined = Math.max(combined, rows[i].scores[k] + rows[j].scores[k]);
      }
      pairs.push({i, j, gap: combined - peaks[i] - peaks[j], agreement: overlap, raw:link.affinity,
        metric:link.metric || 0, words:link.words, switches:link.switches, opener:link.opener, same:decisions[i].best === decisions[j].best});
    }
    return pairs;
  }

  function graphGroups(context, clusters) {
    const {rows, beliefs, decisions, fixed, head, aliases} = context;
    const byCluster = new Map();
    for (const [i, cluster] of clusters.entries()) {
      if (!byCluster.has(cluster)) byCluster.set(cluster, []);
      byCluster.get(cluster).push(i);
    }
    const groups = [];
    for (const members of byCluster.values()) {
      if (members.length < 2) continue;
      const labels = new Float32Array(head.labels.length);
      for (const i of members) {
        for (let k = 0; k < labels.length; k++) labels[k] += beliefs[i][k];
        if (fixed[i] >= 0) labels[fixed[i]] += 2;
      }
      const label = labels.indexOf(Math.max(...labels));
      const credible = members.some((i) => fixed[i] === label ||
        decisions[i].best === label && rows[i].centers[label] >= 0.22 && beliefs[i][label] >= 0.45);
      // Two explicit retail listings for the same kind of purchase can use
      // the material in their titles ("stoneware") for quite different reasons
      // from a pottery workshop. Documents and project supplies still provide
      // their own purpose signals in mixed project clusters.
      let retailName;
      if (members.every((i) => rows[i].doc.retail && !rows[i].project &&
          !/\b(?:robotics|vex|conrad|project|team|competition)\b/i.test(rows[i].doc.combined))) {
        const types = purchaseTypes.filter(([, term]) => members.every((i) => term.test(rows[i].doc.subjectText) ||
          rows[i].doc.weakTitle && term.test(rows[i].doc.body?.subjectText || '')));
        if (types.length === 1) retailName = 'Shopping · ' + types[0][0];
      }
      groups.push({label, members, strength:labels[label], credible, retailName});
    }
    groups.sort((a,b) => b.strength - a.strength);
    const names = new Set();
    for (const group of groups) {
      let name = group.retailName || (group.credible ? aliases[group.label]?.name || head.labels[group.label] : '');
      if (!name || names.has(purposeName(name))) {
        // Unfamiliar projects can still have a cohesive group. Choose specific
        // common wording from the participating pages for a browser group title.
        const examples = group.members.map((i) => rows[i].doc);
        const options = new Map();
        for (let a = 0; a < examples.length; a++) for (let b = a + 1; b < examples.length; b++) {
          const left = examples[a], right = examples[b];
          for (const [x, y] of [[left, right], [left.body, right.body]]) {
            if (!x || !y) continue;
            const title = nameForPair(x, y);
            const terms = title.split(' ').filter((word) => !discourse.has(stem(word)) && !genericTitle.test(word));
            if (!terms.length || terms.length === 1 && terms[0].length <= 3) continue;
            const value = terms.join(' ');
            const key = keyFor(value);
            if (!names.has(purposeName(value))) {
              const previous = options.get(key);
              options.set(key, {name:value, score:(previous?.score || 0) + terms.length * (x === left ? 1.5 : 1)});
            }
          }
        }
        name = [...options.values()].sort((a,b) => b.score - a.score)[0]?.name;
        if (!name) {
          const headings = examples.map((doc) => doc.focus || doc.heading).filter(Boolean).map((text) =>
            text.split(/\s+/).filter((w) => !genericTitle.test(w) && !discourse.has(stem(w))).slice(0, 4).join(' '));
          name = headings.filter((text) => text.length >= 5 && !names.has(purposeName(text)))
            .sort((a,b) => a.length - b.length)[0];
        }
      }
      if (name) {
        group.name = name.charAt(0).toUpperCase() + name.slice(1);
        names.add(purposeName(group.name));
      }
    }
    return groups.filter((g) => g.name);
  }

  const namingNoise = new Set(('appendix article benchmark bibliography catalog catalogue collection contents ' +
    'dashboard data database document documents draft drafts field file files guide handbook index information ' +
    'inventory journal links log manual notes notebook overview page pages paper portal project proof records ' +
    'reference references report resource resources schedule sheet sheets station study summary table test ' +
    'tests tutorial untitled update updates website workbook worksheet').split(' ').map(stem));

  function referenceName(members, vectors, reserved) {
    const candidates = [];
    const sample = members.slice().sort((a,b) => a.id-b.id);
    const references = sample.filter((r) => r.doc.host !== 'mail.google.com' && r.entry && !r.doc.weakTitle).slice(0,MAX_SAMPLES);
    for (const row of references) {
      const title = row.entry.tab.title || '';
      const otherRows = sample.filter((other) => other !== row).slice(0,MAX_SAMPLES);
      const vector = vectors.get(row.doc.text)?.foundation;
      const affinities = vector ? otherRows.map((other) => other.vector?.foundation ?
        dotProduct(vector, other.vector.foundation) : 0).sort((a,b) => b-a) : [];
      const related = affinities.length ? 0.6*affinities[0] + 0.4*(affinities[1] ?? affinities[0]) : 0;
      const parts = title.split(/\s+(?:[|·–—]|-)\s+|:\s+/u);
      for (const part of parts) {
        const heading = part.trim().replace(/^(?:a beginner[’']s guide to|(?:an? )?(?:introduction|guide|overview) (?:to|of)|how to)\s+/i,'');
        if (/@|https?:\/\/|www\.|[\r\n]/i.test(heading)) continue;
        const wordsInTitle = heading.split(/\s+/).slice(0,9);
        while (wordsInTitle.length && wordsInTitle.join(' ').length > 55) wordsInTitle.pop();
        while (wordsInTitle.length && /^(?:a|about|an|and|as|at|by|for|from|in|into|of|on|or|the|to|with)$/i.test(wordsInTitle.at(-1))) wordsInTitle.pop();
        const name = wordsInTitle.join(' ');
        if (name.length < 5 || reserved.has(purposeName(name))) continue;
        const keys = [...new Set(words(name).map(stem))];
        const specific = keys.filter((key) => !namingNoise.has(key) && !discourse.has(key) && !genericTitle.test(key));
        if (specific.length < 2) continue;
        const repeated = specific.filter((key) => otherRows.some((other) =>
          other.doc.keys.has(key) || other.doc.body?.keys.has(key))).length;
        if (!repeated && related < 0.23) continue;
        const score = related + 0.12 * Math.min(2,repeated) + 0.10 * specific.length / keys.length +
          0.015 * Math.min(5,specific.length) - 0.12 * (keys.length - specific.length);
        candidates.push({name,score,id:row.id});
      }
    }
    candidates.sort((a,b) => b.score-a.score || a.id-b.id || a.name.localeCompare(b.name));
    const name = candidates[0]?.name;
    return name && name.charAt(0).toUpperCase() + name.slice(1);
  }

  function matchesGeneratedReferenceTitle({group, tabs}) {
    if (!group?.title || tabs.length < 2) return false;
    const rows = tabs.map(tab => ({id:tab.id, entry:{tab}, doc:webDocument(tab)}));
    const topic = words(group.title).map(stem).filter(key => !namingNoise.has(key) && !discourse.has(key) && !genericTitle.test(key));
    if (rows.some(({doc}) => !doc || doc.utility || !topic.some(key => doc.keys.has(key) || doc.body?.keys.has(key)))) return false;
    const distinct = [...new Map(rows.map(row => [row.doc.url, row])).values()];
    // Without embeddings, the original reference-name scorer only accepts a
    // heading when another member supplies independent topical evidence.
    return distinct.length > 1 && referenceName(distinct, new Map(), new Set()) === group.title;
  }

  function nameOpenProjects(choices, learned, context, partition, profiles, vectors) {
    if (!partition || !learned.size) return choices;
    const {rows} = context;
    const byId = new Map(rows.map((row,i) => [row.id,i]));
    const groups = new Map();
    for (const choice of choices) {
      if (!groups.has(choice.project)) groups.set(choice.project,[]);
      groups.get(choice.project).push(choice);
    }
    const protectedNames = new Set(profiles.map((p) => purposeName(p.name)));
    const reserved = new Set([...protectedNames, ...context.head.labels.map(purposeName), ...[...groups.keys()].map(purposeName)]);
    const anchored = new Set(rows.flatMap((r,i) => r.project ? [partition[i]] : []));
    const replacements = new Map();
    for (const [name, picks] of groups) {
      if (picks.length < 2 || protectedNames.has(purposeName(name)) ||
          !picks.every((pick) => learned.get(pick.tabId) === pick && byId.has(pick.tabId))) continue;
      const indexes = picks.map((pick) => byId.get(pick.tabId));
      const cluster = partition[indexes[0]];
      if (indexes.some((i) => partition[i] !== cluster)) continue;
      const members = indexes.map((i) => rows[i]);
      if (anchored.has(cluster) ||
          members.some((r) => !r.entry || r.entry.tab.groupId >= 0 || r.doc.specificWorkspace || r.doc.retail ||
            !Number.isFinite(r.doc.catalogFamiliarity))) continue;
      const familiar = members.map((r) => r.doc.catalogFamiliarity).sort((a,b) => b-a);
      if (familiar[Math.floor(familiar.length/2)] > 0.35 || members.some((r) =>
          r.doc.catalogFamiliarity > 0.65 && purposeName(r.doc.catalogLabel) === purposeName(name))) continue;
      const subject = subjects.find((item) => purposeName(item.name) === purposeName(name));
      if (subject && members.some(({doc}) => subject.course.test(doc.subjectText) || subject.topic.test(doc.subjectText))) continue;
      const given = referenceName(members, vectors, reserved);
      if (!given) continue;
      replacements.set(name,given);
      reserved.add(purposeName(given));
    }
    return replacements.size ? choices.map((pick) => replacements.has(pick.project) ?
      {...pick,project:replacements.get(pick.project)} : pick) : choices;
  }

  function reviewWebGroups(choices, rows, profiles, input, vectors) {
    const boundary = root.LocalWebBoundaries;
    if (!boundary || choices.length < 2) return choices;
    const groupKey = (name) => purposeName(cleanName(name).normalize('NFKC'));
    const byId = new Map(rows.map((row) => [row.id, row]));
    const protectedNames = new Set(profiles.map((p) => groupKey(p.name)));
    for (const item of [...(input.groups || []), ...(input.savedGroups || []), ...(input.collections || [])]) {
      protectedNames.add(groupKey(item.title));
      for (const group of item.groups || []) protectedNames.add(groupKey(group.title));
    }
    const proposed = new Map();
    for (const pick of choices) {
      const key = groupKey(pick.project);
      if (!proposed.has(key)) proposed.set(key, []);
      proposed.get(key).push(pick);
    }
    const reserved = new Set([...protectedNames, ...proposed.keys()]);
    const changes = new Map();
    for (const [key, picks] of proposed) {
      if (key === 'hackathons' || protectedNames.has(key) || picks.length < 2 || picks.length > 8) continue;
      const members = picks.map((p) => byId.get(p.tabId));
      if (members.some((row) => !row?.entry || row.project || row.entry.tab.groupId >= 0 || row.entry.tab.pinned ||
          row.entry.tab.autoSortExcluded || row.doc.host === 'mail.google.com' || row.doc.explicitWorkspace ||
          !Number.isFinite(row.doc.catalogFamiliarity))) continue;
      // Keep recognized broad activities together when narrower word choices
      // suggest a split between parts of the same established subject.
      const recognized = members.filter(({doc}) => groupKey(doc.catalogLabel) === key);
      const strongCategory = recognized.length * 2 >= members.length &&
        recognized.some(({doc}) => doc.catalogFamiliarity >= 0.65);
      const course = subjects.some((subject) => {
        const courseName = purposeName(subject.name) === key;
        let matched = 0;
        for (const {doc} of members) {
          if (subject.course.test(doc.subjectText) || subject.course.test(doc.body?.subjectText || '') ||
              courseName && (subject.topic.test(doc.subjectText) || subject.topic.test(doc.body?.subjectText || ''))) matched++;
        }
        return matched >= (courseName ? 1 : 2);
      });
      if (course) continue;
      const pieces = boundary.split(members.map((row) => ({row, tab:row.entry.tab, vector:row.vector,
        unknown:1 - row.doc.catalogFamiliarity})), input.usage);
      if (pieces.length < 2 || strongCategory && pieces.every((piece) =>
          piece.some(({row}) => groupKey(row.doc.catalogLabel) === key))) continue;

      // A rejected singleton stays outside groups. If two new groups survive,
      // each needs a distinct name before the worker can create either one.
      const groups = pieces.filter((piece) => piece.length >= 2).map((piece) => piece.map(({row}) => row));
      groups.sort((a,b) => b.length - a.length || Math.min(...a.map((r) => r.id)) - Math.min(...b.map((r) => r.id)));
      const next = new Map();
      const names = new Set(reserved);
      let usedOriginal = false;
      for (const group of groups) {
        let name = referenceName(group, vectors, names);
        if (name && names.has(groupKey(name))) name = null;
        if (!name) {
          for (let i = 0; !name && i < group.length; i++) for (let j = 0; !name && j < i; j++) {
            const a = group[i].doc, b = group[j].doc;
            for (const [left, right] of [[a,b],[a.body,b.body]]) {
              if (!left || !right) continue;
              const shared = nameForPair(left, right);
              if (shared && !names.has(groupKey(shared)) && words(shared).some((word) =>
                  !namingNoise.has(stem(word)) && !discourse.has(stem(word)) && !genericTitle.test(word))) {
                name = shared;
                break;
              }
            }
          }
        }
        if (!name && !usedOriginal) { name = picks[0].project; usedOriginal = true; }
        if (!name) break;
        names.add(groupKey(name));
        for (const row of group) next.set(row.id, name);
      }
      if (next.size !== groups.reduce((size,g) => size + g.length, 0)) continue;
      for (const pick of picks) changes.set(pick.tabId, next.get(pick.tabId));
      for (const name of next.values()) reserved.add(groupKey(name));
    }
    if (!changes.size) return choices;
    return choices.flatMap((pick) => {
      if (!changes.has(pick.tabId)) return [pick];
      const name = changes.get(pick.tabId);
      return name ? [{...pick,project:name}] : [];
    });
  }

  function learnedAssignments(entries, profiles, usage, vectors, fallback, owned, input) {
    const context = purposeContext(entries, profiles, usage, vectors, undefined, owned);
    if (!context) return fallback;
    const {rows, links, beliefs, decisions, fixed, head, aliases} = context;
    const choices = new Map();
    for (const pick of fallback) if (!choices.has(pick.tabId)) choices.set(pick.tabId, pick);
    const anchors = new Map(), indices = new Map();
    for (const [i,row] of rows.entries()) {
      indices.set(row.id, i);
      if (!row.doc.specificWorkspace) continue;
      const name = keyFor(row.doc.heading);
      if (!anchors.has(name)) anchors.set(name, []);
      anchors.get(name).push(i);
    }
    const buckets = new Map();
    for (const [i, d] of decisions.entries()) if (d.confident || fixed[i] >= 0) {
      if (!buckets.has(d.best)) buckets.set(d.best, []);
      buckets.get(d.best).push(i);
    }
    const edges = rows.length > 1 && root.LocalPairMetric && root.LocalPurposeDecoder ? pairEvidence(context) : [];
    const original = edges.length ? root.LocalPurposeDecoder.partition(rows.length, edges,
      rows.map((row) => row.doc.host === 'mail.google.com'), rows.map((row) => Boolean(row.project?.isLive))) : null;
    const partition = original && root.LocalOpenPurpose ? root.LocalOpenPurpose.review(context, edges, original, vectors) : original;
    const proposals = partition ? graphGroups(context, partition) : [...buckets].map(([label, members]) => ({
      name:aliases[label]?.name || head.labels[label], label, members
    }));
    const learned = new Map();
    const known = new Set(head.labels.map(purposeName));
    const custom = new Map(profiles.filter((p) => !known.has(purposeName(p.name))).map((p) => [keyFor(p.name), p]));
    const nativeEvidence = new Map();
    function supportsNative(i, profile) {
      if (!partition || !profile.isLive) return true;
      const row = rows[i];
      if (row.project === profile || profile.urls.has(row.doc.url)) return true;
      if (!nativeEvidence.has(profile)) nativeEvidence.set(profile, new Map());
      const cached = nativeEvidence.get(profile);
      if (cached.has(i)) return cached.get(i);
      // A project can be the only named group in the window. Verify the
      // match against its actual members: a generic email subject or a
      // shared hosting site cannot establish the purpose of another thread.
      const anchors = links[i].filter((p) => rows[p.j].project === profile);
      const within = anchors.filter((p) => partition[p.j] === partition[i]);
      const switched = anchors.reduce((sum, p) => sum + p.switches, 0);
      const explicit = profile.label.keys.size >= 2 && topicLexical(row.doc, profile.label, true) >= 0.90;
      const corroborated = within.length >= 2 || within.some((p) => p.words >= 0.20 ||
        p.metric >= root.LocalPairMetric.cutoff && p.affinity >= 0.23 || p.opener);
      const supported = explicit || corroborated || switched >= 4 || anchors.some((p) => p.opener && p.switches >= 1);
      cached.set(i, supported);
      return supported;
    }
    function preserves(entry, choice) {
      if (!choice) return Boolean(entry.doc.explicitWorkspace);
      const name = keyFor(choice.project);
      const i = indices.get(entry.tab.id);
      const workspace = (anchors.get(name) || []).some((j) => {
        const evidence = rows[j].doc.explicitWorkspace && (!partition || partition[i] === partition[j]);
        const direct = links[i].some((p) => p.j === j && (p.switches >= 4 || p.opener && p.switches >= 1));
        return evidence || direct || i === j && links[i].some((p) => p.switches >= 4 &&
          keyFor(choices.get(rows[p.j].id)?.project) === name);
      });
      return workspace || custom.has(name) && supportsNative(i, custom.get(name)) || purposeName(name) === 'hackathons' ||
        subjects.some((s) => keyFor(s.name) === name && (s.course.test(entry.doc.subjectText) || s.topic.test(entry.doc.subjectText)));
    }
    const suppressed = new Set();
    for (const [id, pick] of choices) {
      const profile = custom.get(keyFor(pick.project));
      const i = indices.get(id);
      if (profile && i !== undefined && rows[i].entry?.tab.groupId < 0 && !supportsNative(i, profile)) suppressed.add(id);
    }
    for (const proposal of proposals) {
      const {label, name} = proposal;
      let members = proposal.members;
      // Conversation style can make unrelated mail resemble the same purpose.
      // When there is no outside reference in this group, a strong conflict
      // between the two independent encoder views needs corroborating evidence.
      if (members.every((i) => rows[i].doc.host === 'mail.google.com')) {
        members = members.filter((i) => {
          const adapted = rows[i].doc.adaptedScores;
          if (!adapted || Math.max(...adapted) - adapted[label] < 0.17) return true;
          return links[i].some((other) => proposal.members.includes(other.j) &&
            (other.switches >= 2 || other.opener || other.words >= 0.18 ||
              other.affinity >= 0.55 && other.metric >= 0.65));
        });
        if (members.length < 2) continue;
      }
      const target = profiles.find((p) => keyFor(p.name) === keyFor(name));
      const native = partition && [...new Set(members.map((i) => rows[i].project)
        .filter((p) => p?.isLive && custom.has(keyFor(p.name))))];
      if (!target && new Set(members.map((i) => rows[i].doc.url)).size < 2) continue;
      for (const i of members) {
        const {entry, id} = rows[i];
        if (!entry || preserves(entry, choices.get(id))) continue;
        if (entry.tab.groupId >= 0) {
          // Re-evaluate our own earlier categorization only when a new, distinct
          // purpose independently wins on content and sustained activity.
          const current = aliases.indexOf(entry.currentProject);
          if (!owned?.has(id) || !partition || current < 0 || current === label || fixed[i] >= 0 ||
              keyFor(name) !== keyFor(head.labels[label]) || decisions[i].best !== label ||
              !links[i].some((p) => members.includes(p.j) && p.switches >= 4 && beliefs[p.j][label] >= 0.65)) continue;
        }
        // A high-confidence cluster around an existing project keeps its
        // native name even when its member pages use different terminology.
        const nativeMatch = native?.length === 1 && supportsNative(i, native[0]) ? native[0] : null;
        if (target && custom.has(keyFor(target.name)) && !supportsNative(i, target)) continue;
        learned.set(id, {tabId:id, project:nativeMatch?.name || target?.name || name, subject:true,
          reason:'The local model found a shared purpose in these pages and how you used them.'});
      }
    }
    if (partition) {
      const sizes = new Map();
      for (const k of partition) sizes.set(k, 1 + (sizes.get(k) || 0));
      for (const [i, row] of rows.entries()) {
        const pick = choices.get(row.id);
        if (!pick || !row.entry || row.entry.tab.groupId >= 0 || preserves(row.entry, pick) || sizes.get(partition[i]) > 1) continue;
        if (decisions[i].confident && !profiles.some((p) => p.name === pick.project)) suppressed.add(row.id);
      }
    }
    const retained = fallback.filter((pick) => !learned.has(pick.tabId) && !suppressed.has(pick.tabId));
    const named = nameOpenProjects([...learned.values(), ...retained], learned, context, partition, profiles, vectors);
    return reviewWebGroups(named, rows, profiles, input, vectors);
  }

  function plan(input) {
    const { profiles: allProfiles, candidates, subjectCandidates } = dataFor(input);
    const { usage = {}, vectors } = input;
    const neighbors = tabNeighbors(usage.edges);
    const subjectPicks = subjectAssignments(subjectCandidates, allProfiles, neighbors, vectors);
    const purposes = activityAssignments(subjectCandidates, allProfiles, neighbors, vectors);
    const ordinary = new Set(candidates.map((entry) => entry.tab.id));
    // Event listings participate in one Hackathons group across platforms.
    // Remaining purposes follow named projects, including extracurriculars.
    for (const entry of subjectCandidates) if (purposes.has(entry.tab.id)) {
      const choice = purposes.get(entry.tab.id);
      if (entry.tab.groupId >= 0 && !(entry.doc.retail && ordinary.has(entry.tab.id)) || purposeName(choice?.project || '') === 'hackathons' ||
          choice?.project === 'Outside reading' && /\b(?:outside reading|independent reading|reading for pleasure)\b/.test(entry.doc.subjectText)) subjectPicks.set(entry.tab.id, choice);
    }
    // Academic subjects have their own evidence gate. Treating "History" as
    // a generic project keyword would also admit order and browser histories.
    const profiles = allProfiles.filter((p) => !subjectNames.has(keyFor(p.name)) && !purposeNames.has(purposeName(p.name)));
    const owned = new Set(input.ownedTabIds);
    const { byId: newAnchors, rivals } = competingWorkspaces(candidates, profiles, usage, neighbors, vectors, owned);
    const revisited = new Set([...rivals.values()].filter((r) => r.switches >= 4 && r.margin >= MARGIN).map((r) => r.anchor));
    const result = [...subjectPicks.values()].filter(Boolean);
    const pending = [];
    const trusted = [];
    // For unusually many named projects, index all of them and retrieve a
    // small shortlist per tab instead of dropping later project names.
    const owners = new Map();
    for (const profile of profiles) for (const id of profile.liveIds) owners.set(id, profile);
    let candidateProfiles = () => profiles;
    if (profiles.length > MAX_PROFILES) {
      const documents = [...candidates];
      const indices = new Map(candidates.map((entry, i) => [entry.tab.id, i]));
      for (const profile of profiles) for (const doc of [profile.label, ...profile.samples]) {
        documents.push({ doc, tab: { id: -documents.length - 1 }, profile });
      }
      const peers = peerLists(documents, neighbors, vectors);
      candidateProfiles = (entry) => {
        const choices = new Set();
        for (const p of peers[indices.get(entry.tab.id)]) {
          const peer = documents[p];
          const owner = peer.profile || owners.get(peer.tab.id);
          if (owner) choices.add(owner);
        }
        for (const [other] of neighbors.get(entry.tab.id) || []) if (owners.has(other)) choices.add(owners.get(other));
        if (owners.has(entry.tab.openerTabId)) choices.add(owners.get(entry.tab.openerTabId));
        if (entry.currentProject) choices.add(entry.currentProject);
        return [...choices];
      };
    }
    function rank(entry) {
      if (newAnchors.has(entry.tab.id)) return { best: null, margin: 0 };
      const ranked = candidateProfiles(entry).map((project) => ({ project, ...rankedProject(entry, project, usage, vectors, neighbors) }));
      if (profiles.length === 1 && entry.doc.keys.size >= 2 && ranked[0].semantic >= 0.51 && ranked[0].project.samples.length) {
        ranked[0].score = Math.max(ranked[0].score, THRESHOLD);
      } else if (ranked.length > 1) {
        // A single global cosine cutoff misses terse product names. Compare
        // the nearest project with the next best semantic neighborhood as
        // well, using stricter separation for weaker nearest neighbors.
        const byMeaning = [...ranked].sort((a, b) => b.semantic - a.semantic);
        const [nearest, next] = byMeaning;
        const advantage = nearest.semantic - next.semantic;
        if ((nearest.semantic >= 0.48 && advantage >= 0.16) ||
            (nearest.semantic >= 0.35 && nearest.supports >= 2 && advantage >= 0.21)) {
          nearest.score = Math.max(nearest.score, 0.66 + 0.3 * (nearest.semantic - 0.35));
        }
      }
      ranked.sort((a, b) => b.score - a.score);
      const best = ranked[0];
      return { best, margin: (best?.score || 0) - Math.max(ranked[1]?.score || 0, rivals.get(entry.tab.id)?.score || 0) };
    }
    for (const entry of candidates) {
      if (subjectPicks.has(entry.tab.id)) continue;
      const { best, margin } = rank(entry);
      if (entry.tab.groupId >= 0) {
        const rival = rivals.get(entry.tab.id);
        if (owned.has(entry.tab.id) && (revisited.has(newAnchors.get(entry.tab.id)) ||
            rival?.switches >= 4 && rival.margin >= MARGIN && rival.score >= (best?.score || 0) + MARGIN)) {
          pending.push({ entry, best, margin });
          continue;
        }
        // Reassessing a placement requires corroboration from both sustained use
        // and the new project's content. Never score this tab as its own example.
        // Keep an explicitly named project document as an anchor. Otherwise
        // a misplaced item and its correct reference could swap groups.
        const coarseRetail = entry.doc.retail && purposeNames.has(purposeName(entry.currentProject?.name || ''));
        const namesCurrent = !coarseRetail && entry.currentProject && lexicalMatch(entry.doc, entry.currentProject.label, true) >= 0.9;
        if (!namesCurrent && best && best.project !== entry.currentProject && best.switches >= 4 &&
            best.content >= 0.44 && best.score >= 0.84 && margin >= 0.20) {
          result.push({ tabId: entry.tab.id, project: best.project.name, reason: 'Its topic and repeated use support this project.' });
        } else if (entry.doc.retail && purposes.get(entry.tab.id) &&
            !(best && best.project === entry.currentProject && best.score >= THRESHOLD)) {
          result.push(purposes.get(entry.tab.id));
        }
        continue;
      }
      if (best && best.score >= THRESHOLD && margin >= MARGIN) {
        result.push({ tabId: entry.tab.id, project: best.project.name, reason: best.reason });
        if (best.score >= 0.8 && margin >= 0.22) trusted.push({ entry, project: best.project });
      } else {
        pending.push({ entry, best, margin });
      }
    }
    // When a project's main document and a related product both start outside
    // a group, the main document can provide a single hop of extra context.
    // Only strong first-pass assignments may act as examples for other tabs.
    for (const { entry, project } of trusted) {
      project.liveIds.add(entry.tab.id);
      owners.set(entry.tab.id, project);
      if (project.samples.length < MAX_SAMPLES + 4) project.samples.push(entry.doc);
    }
    const unassigned = [];
    for (const unresolved of pending) {
      const { entry } = unresolved;
      const { best, margin } = trusted.length ? rank(entry) : unresolved;
      if (best && best.score >= THRESHOLD + 0.03 && margin >= MARGIN + 0.02) {
        result.push({ tabId: entry.tab.id, project: best.project.name, reason: best.reason });
      } else {
        entry.otherScore = best?.score || 0;
        unassigned.push(entry);
      }
    }
    const reservedNames = new Set([...subjectNames, ...purposeNames, ...allProfiles.map((project) => keyFor(project.name))]);
    inferGroups(unassigned, usage, vectors, reservedNames, result, neighbors, true, purposes, true);
    return learnedAssignments(candidates, allProfiles, usage, vectors, result, owned, input);
  }

  async function planAsync(input, stats = {}) {
    const prior = plan(input);
    Object.assign(stats, {requested:0, scored:0});
    if (!root.LocalQwen || !root.LocalConcreteProjects || !root.LocalBroadPurpose || !input.vectors?.size) return prior;
    const broad = root.LocalBroadPurpose;
    const nativeNames = new Map((input.groups || []).map(group => [group.id, group.title]));
    const picks = new Map(prior.map(pick => [pick.tabId,pick.project]));
    const rows = [];
    for (const tab of input.tabs || []) {
      if (tab.pinned || tab.autoSortExcluded || tab.status === 'loading' || tab.incognito) continue;
      const doc = webDocument(tab);
      if (!doc || doc.utility) continue;
      const vector = input.vectors.get(doc.combined);
      if (!vector?.foundation) continue;
      const scores = broad.classify(vector.foundation);
      let first = -Infinity, second = -Infinity, best = -1;
      for (let k = 0; k < scores.length; k++) {
        if (scores[k] > first) { second = first; first = scores[k]; best = k; }
        else if (scores[k] > second) second = scores[k];
      }
      const logit = 2.35745 + 2.08021 * (first - .61766)/.28286 + 1.29515 * (first-second-.41588)/.27842;
      // The adapted classifier learned broader browsing activities such as
      // school subjects. Agreement with its independently trained counterpart
      // helps distinguish a broad activity from a coincidental category name.
      const head = knownPurposes();
      const learned = head && purposeEvidence(vector, head);
      let category, categoryPeak=0, categoryMargin=0, categoryCenter=0;
      if (learned) {
        let runner = -Infinity, first = -Infinity, index = -1;
        for (let k=0;k<learned.scores.length;k++) {
          const score=learned.scores[k];
          if (score>first) {runner=first;first=score;index=k;}
          else if (score>runner) runner=score;
        }
        category = head.labels[index]; categoryPeak=first;
        categoryMargin=first-runner; categoryCenter=learned.centers[index];
      }
      const name = picks.get(tab.id);
      // The retail planner and a product term independently identify this shopping purpose.
      const purchase = doc.retail && name && purchaseTypes.some(([label, pattern]) =>
        name === 'Shopping · ' + label && pattern.test(doc.subjectText));
      const explicit = name && (purchase || subjects.some(sub => sub.name === name && sub.course.test(doc.subjectText)) ||
        purposeName(name) === 'hackathons' && /hackathon|devpost/i.test(doc.combined + ' ' + doc.host)) ? name : null;
      rows.push({tab, doc, vector, id:tab.id, entry:{tab}, native:nativeNames.get(tab.groupId),
        explicit, category, categoryPeak, categoryMargin, categoryCenter, label:broad.labels[best], familiarity:1/(1+Math.exp(-logit)), mail:doc.host==='mail.google.com'});
    }
    const reserved = [...nativeNames.values(), ...(input.savedGroups || []).map(group => group.title),
      ...(input.collections || []).flatMap(collection => [collection.title,
        ...(collection.groups || []).map(group => group.title)])].filter(Boolean);
    function makeName(records, names) {
      const suggested = referenceName(records, input.vectors, names);
      if (suggested && !names.has(keyFor(suggested))) return suggested;
      for (const row of [...records].sort((a,b) => Number(a.mail)-Number(b.mail) || a.id-b.id)) {
        const candidate = cleanName(row.doc.focus || row.doc.heading || '').split(/\s+/).slice(0,5).join(' ');
        if (candidate && !names.has(keyFor(candidate))) return candidate.charAt(0).toUpperCase() + candidate.slice(1);
      }
      return null;
    }
    const reviewed = {rows, prior, usage:input.usage, makeName, reserved};
    const compare = (docs, pairs) => root.LocalQwen.scorePairs(docs, pairs, stats.onProgress);
    const reconsider = new Set(input.reassessmentMailIds || []);
    if (!reconsider.size) {
      const choices = await root.LocalConcreteProjects.review(reviewed, compare, stats);
      if (!root.PublicTabAffinity) return choices;
      const byTitle = await root.LocalConcreteProjects.reviewTitles(reviewed, choices, input, stats);
      return root.PublicTabAffinity.reviewExamples(rows, byTitle, input);
    }

    // A previous group is a real placement. Require a positive direct comparison
    // with a reference in the destination and separation from competing projects.
    const references = new Map();
    const scorePairs = async (docs, pairs) => {
      const scores = await compare(docs, pairs);
      for (const [k, [a, b]] of pairs.entries()) {
        const thread = rows[a], reference = rows[b], score = scores?.[k];
        if (!reconsider.has(thread.id) || !thread.mail || reference.mail || !reference.native || !Number.isFinite(score)) continue;
        if (!references.has(thread.id)) references.set(thread.id, new Map());
        const projects = references.get(thread.id);
        projects.set(reference.native, Math.max(projects.get(reference.native) ?? -Infinity, score));
      }
      return scores;
    };
    const choices = await root.LocalConcreteProjects.review(reviewed, scorePairs, stats);
    return choices.flatMap(choice => {
      if (!reconsider.has(choice.tabId)) return [choice];
      const projects = references.get(choice.tabId);
      const score = projects?.get(choice.project);
      if (stats.fallback || !(score > 0)) return [];
      for (const [other, rival] of projects) if (other !== choice.project && score < rival + 1) return [];
      return [{...choice, subject:true, verifiedThreadMove:true}];
    });
  }

  const api = { texts, plan, planAsync, matchesGeneratedTitle, matchesGeneratedReferenceTitle, focusText };
  if (typeof module === 'object' && module.exports) {
    module.exports = {...api, trainingPairs(input, omittedLabels) {
      const {candidates, profiles} = dataFor(input);
      const context = purposeContext(candidates, profiles, input.usage || {}, input.vectors, omittedLabels);
      return context && { ids:context.rows.map((row) => row.id), pairs:pairEvidence(context, omittedLabels) };
    }};
  }
  else root.ProjectModel = api;
})(globalThis);
