const test = require('node:test');
const assert = require('node:assert/strict');
const model = require('../project-model.js');

function tab(id, title, extra = {}) {
  return { id, title, url: 'https://example.com/page/' + id, groupId: -1, ...extra };
}
function product(id, title, extra = {}) {
  return tab(id, title, { url: 'https://www.amazon.com/dp/B01234567' + id, ...extra });
}
const assigned = (input) => Object.fromEntries(model.plan(input).map(({ tabId, project }) => [tabId, project]));

test('distinct project workspaces collect multiple same-store purchases in one pass from actual tab switches', () => {
  const input = {
    tabs: [tab(10, 'Conrad Challenge — design review', { url: 'https://docs.google.com/document/d/1234/edit' }),
      tab(20, 'VEX Robotics — build log', { url: 'https://docs.google.com/document/d/5678/edit' }),
      product(1, 'Amazon.com: OV261S optical sensor'), product(2, 'Amazon.com: UHMPWE string'),
      product(3, 'Amazon.com: NB742 ribbon'), product(4, 'Amazon.com: JR72 plate'),
      product(5, 'Amazon.com: Shopping cart'), product(6, 'Amazon.com: CB14 kit')],
    usage: { edges: { '1:10': 7, '2:20': 6, '3:10': 6, '4:20': 4, '5:10': 8, '6:10': 5, '6:20': 5 } }
  };
  const result = model.plan(input);
  assert.deepEqual(assigned(input), { 1: 'Conrad Challenge', 2: 'VEX Robotics', 3: 'Conrad Challenge',
    4: 'VEX Robotics', 10: 'Conrad Challenge', 20: 'VEX Robotics' });
  assert.match(result.find((item) => item.tabId === 1).reason, /switch/);
});

test('novel project names classify opaque products from repeated switching and opener ancestry', () => {
  const input = {
    groups: [{ id: 10, title: 'Borealis' }, { id: 20, title: 'Harbor' }],
    tabs: [tab(1, 'Optics', { groupId: 10 }), tab(2, 'Design notebook', { groupId: 20 }),
      product(3, 'ZX-004'), product(4, 'Catalog listing XTR92', { openerTabId: 2 }), product(5, 'Custom order')],
    usage: { edges: { '1:3': 5, '2:4': 2, '1:5': 4, '2:5': 4 } }
  };
  assert.deepEqual(assigned(input), { 3: 'Borealis', 4: 'Harbor' });
  input.usage = { edges: { '1:3': 1 } };
  assert.deepEqual(assigned(input), {});
});

test('a discovered project cannot absorb a second named workspace before its products reveal their use', () => {
  const groups = [{ id: 10, title: 'Conrad Challenge' }];
  const tabs = [tab(1, 'Conrad Challenge | Wearable gaze tracking project notebook', {groupId: 10}),
    tab(2, 'VEX Robotics | Competition lift design notebook'), product(3, 'OmniVision OV261S module', {groupId: 10}),
    product(4, 'UHMWPE line, 100 ft'), product(5, 'Your shopping cart')];
  // Both projects are engineering notebooks with close embeddings. A single
  // focused switch between the notebooks is common when changing projects.
  const vectors = new Map(model.texts({groups,tabs}).map((text) => [text,
    text.startsWith('Conrad') ? [1,0,0,0] : text.startsWith('VEX') ? [0.68,0.73,0,0] :
    text.startsWith('OmniVision') ? [0.72,0.02,0.69,0] : text.startsWith('UHMWPE') ? [0.08,0.09,0,0.99] : [0,0,0,0]]));
  const input = {groups,tabs,vectors,ownedTabIds:[1,3]};
  assert.deepEqual(assigned({...input,usage:{edges:{'1:3':6,'1:2':1.4}}}), {});
  const usage = {edges:{'1:3':6,'1:2':1.4,'2:4':6}};
  assert.deepEqual(assigned({...input,usage}), {2:'VEX Robotics',4:'VEX Robotics'});
  const misfiled = tabs.map((t) => t.id === 2 || t.id === 4 ? {...t,groupId:10} : t);
  assert.deepEqual(assigned({...input,tabs:misfiled,ownedTabIds:[1,2,3,4],usage}), {2:'VEX Robotics',4:'VEX Robotics'});
  assert.deepEqual(assigned({...input,tabs:misfiled,usage}), {});
});

test('a named collection supplies a project for a previously archived page', () => {
  const archived = tab(99, 'Link budget for a satellite uplink');
  const input = {
    collections: [{ title: 'Sky Atlas', groups: [{ title: 'Uplink', tabs: [archived] }] }],
    tabs: [{ ...archived, id: 1, title: 'Updated satellite document' }]
  };
  assert.deepEqual(assigned(input), { 1: 'Sky Atlas' });
});

test('conflicting archived examples produce no automatic assignment', () => {
  const sample = 'aramid fiber tensile testing';
  const input = {
    savedGroups: [{ title: 'Kite', tabs: [tab(10, sample)] }, { title: 'Ropeway', tabs: [tab(11, sample)] }],
    tabs: [tab(2, sample)]
  };
  assert.deepEqual(assigned(input), {});
});

test('a distinct repeated title phrase can create a new natural group without existing anchors', () => {
  const input = {
    tabs: [tab(11, 'Lake Tahoe lodging'), tab(12, 'Lake Tahoe hiking trails'),
      product(13, 'Amazon.com: notebooks'), product(14, 'Amazon.com: toys')]
  };
  assert.deepEqual(assigned(input), { 11: 'Lake Tahoe', 12: 'Lake Tahoe' });
});

test('usage with an ungrouped project workspace establishes its own project for opaque tabs', () => {
  const input = {
    tabs: [tab(12, 'Apollo Challenge — sensor integration'), product(8, 'AZ723 assembly'), product(11, 'RX88 bundle')],
    usage: { edges: { '8:12': 6 } }
  };
  assert.deepEqual(assigned(input), { 8: 'Apollo Challenge', 12: 'Apollo Challenge' });
});

test('a confidently recognized reference tab can lend context to a product in the same pass', () => {
  const input = {
    savedGroups: [{ title: 'Delta', tabs: [tab(10, 'Delta mission brief')] }],
    tabs: [tab(1, 'Delta mission brief'), product(2, 'RF912 replacement'), product(3, 'Generic type C', { openerTabId: 2 })],
    usage: { edges: { '1:2': 7 } }
  };
  assert.deepEqual(assigned(input), { 1: 'Delta', 2: 'Delta' });
});

test('model vectors can classify a paraphrase with no literal word overlap', () => {
  const input = {
    savedGroups: [{ title: 'Aurora', tabs: [tab(20, 'alpine camping equipment')] }, { title: 'Beacon', tabs: [tab(21, 'jazz instrument repair')] }],
    tabs: [tab(8, 'mountaineering tent poles')]
  };
  const vectors = new Map(model.texts(input).map((text) => [text,
    new Float32Array(text === 'mountaineering tent poles' ? [0.77, 0.63] :
      text === 'alpine camping equipment' ? [1, 0] : [0, -1])]));
  assert.deepEqual(assigned(input), {});
  assert.deepEqual(assigned({ ...input, vectors }), { 8: 'Aurora' });
});

test('query text counts while retailer tracking codes, shared host and price boilerplate do not', () => {
  const input = { savedGroups: [{ title: 'Xylophone', tabs: [tab(30, 'rosewood mallet')] }],
    tabs: [tab(1, 'Google Search', { url: 'https://www.google.com/search?q=rosewood+mallet&ref=secret-utm' }),
      product(2, 'Amazon.com – Buy online'), product(3, 'Amazon.com – Buy online')] };
  assert.deepEqual(assigned(input), { 1: 'Xylophone' });
  assert.ok(model.texts(input).every((text) => !text.includes('secret') && !text.toLowerCase().includes('amazon')));
});

test('never moves pinned, incognito, protected, pending-navigation or already-grouped tabs', () => {
  const input = { groups: [{ id: 8, title: 'Polaris' }], tabs: [
    tab(1, 'Polaris', { pinned: true }), tab(2, 'Polaris', { incognito: true }),
    tab(3, 'Polaris', { url: 'chrome://settings/' }), tab(4, 'Polaris', { status: 'loading' }),
    tab(5, 'Polaris', { groupId: 3 }), tab(6, 'Polaris', { autoSortExcluded: true })
  ] };
  assert.deepEqual(assigned(input), {});
});

test('strongly related paraphrases can seed a new topic without sharing any words', () => {
  const input = { tabs: [tab(1, 'Mountaineering shelter'), tab(2, 'Alpine bivouac'), tab(3, 'Tennis rankings')] };
  const embeddings = [[1, 0], [0.83, 0.55], [0, -1]];
  const vectors = new Map(model.texts(input).map((text, i) => [text, embeddings[i]]));
  assert.deepEqual(assigned({ ...input, vectors }), { 1: 'Alpine bivouac', 2: 'Alpine bivouac' });
});

test('occasional switches to a heavily visited general-purpose tab cannot dominate its project', () => {
  const input = {
    groups: [{ id: 10, title: 'Borealis' }],
    tabs: [tab(1, 'Borealis', { groupId: 10 }), tab(2, 'Mailbox')],
    usage: { edges: { '1:2': 6 }, visits: { 2: 150 } }
  };
  assert.deepEqual(assigned(input), {});
});

test('workspace without any project wording can organize products from repeated usage', () => {
  const input = { tabs: [tab(1, 'Orion — design review', { url: 'https://docs.google.com/document/d/1' }),
    tab(2, 'Kestrel — build log', { url: 'https://docs.google.com/document/d/2' }),
    product(3, 'XZ7111 optical sensor'), product(4, 'HB88 spool'), product(5, 'W12 cable'),
    product(6, 'Your shopping cart')],
    usage: { edges: { '1:3': 7, '1:5': 6, '2:4': 7, '1:6': 8, '2:6': 8 } } };
  assert.deepEqual(assigned(input), { 1: 'Orion', 2: 'Kestrel', 3: 'Orion', 4: 'Kestrel', 5: 'Orion' });
});

test('manual reassessment can move an already-grouped product only with compelling independent evidence', () => {
  const input = { groups: [{ id: 42, title: 'Aurora' }, { id: 99, title: 'Lark' }],
    tabs: [tab(10, 'Aurora crop calendar', { groupId: 42 }), tab(20, 'Lark cable routing', { groupId: 99 }),
      product(30, 'Lark winch cable', { groupId: 42 }), product(31, 'Fasteners', { groupId: 42 })],
    usage: { edges: { '20:30': 6, '20:31': 6 } } };
  assert.deepEqual(assigned(input), {});
  assert.deepEqual(assigned({ ...input, reassessGrouped: true }), { 30: 'Lark' });
  assert.deepEqual(assigned({ ...input, reassessGrouped: true, usage: {} }), {});
});

test('large windows search tail workspaces, distant usage neighbors and shared-topic pairs', () => {
  const filler = Array.from({ length: 240 }, (_, n) => tab(n + 100, 'Topic' + n));
  const input = { tabs: [product(7, 'ZX141 ink ribbon'), ...filler, tab(2, 'Orion Challenge — costs'),
    tab(3, 'Lake Tahoe lodging'), tab(4, 'Lake Tahoe ski trails')],
    usage: { edges: { '2:7': 7 } } };
  assert.ok(model.texts(input).includes('Lake Tahoe ski trails'));
  assert.deepEqual(assigned(input), { 2: 'Orion Challenge', 7: 'Orion Challenge', 3: 'Lake Tahoe', 4: 'Lake Tahoe' });
});

test('named projects outside the first 48 still classify both usage-only and topic-only items', () => {
  const groups = Array.from({ length: 60 }, (_, i) => ({ id: i, title: 'Archive' + i }));
  groups.push({ id: 100, title: 'Seabird' });
  const input = { groups, tabs: [tab(1, 'Maritime sampler', { groupId: 100 }), product(2, 'Fr24 cap'),
    tab(3, 'Seabird design'), ...groups.slice(0, 60).map((g, i) => tab(1000 + i, 'Record' + i, { groupId: g.id }))],
    usage: { edges: { '1:2': 7 } } };
  assert.deepEqual(assigned(input), { 2: 'Seabird', 3: 'Seabird' });
});

test('background reassessment can correct its own prior placement as usage changes and respects manual neighbors', () => {
  const input = { groups: [{ id: 10, title: 'Beacon' }, { id: 20, title: 'Cedar' }],
    tabs: [tab(1, 'Beacon calendar', { groupId: 10 }), tab(2, 'Cedar frame', { groupId: 20 }),
      product(3, 'Cedar frame assembly', { groupId: 10 }), product(4, 'Cedar frame bracket', { groupId: 10 })],
    ownedTabIds: [3], usage: { edges: { '2:3': 7, '2:4': 7 } } };
  assert.deepEqual(assigned(input), { 3: 'Cedar' });
  assert.deepEqual(assigned({ ...input, ownedTabIds: [] }), {});
  assert.deepEqual(assigned({ ...input, usage: {} }), {});
  assert.deepEqual(assigned({ ...input, tabs: input.tabs.map((t) => t.id === 3 ? { ...t, autoSortExcluded: true } : t) }), {});
});

const schoolTitles = [
  'catholic church ap world history - Google Search',
  'tell me everything about the catholic churfhc from ap world unit 4',
  'Efforts at Industrialization outside of Europe - Classroom',
  'Alex Rivera - Efforts at Industrialization outside of Europe - Google Docs'
];

test('search, chat, assignment and document share a single academic subject from a cold start', () => {
  const urls = ['https://www.google.com/search?q=catholic+church+ap+world+history', 'https://www.perplexity.ai/session/example',
    'https://classroom.google.com/u/1/c/ABC/a/DEF/details', 'https://docs.google.com/document/d/fictional-history-assignment/edit'];
  const tabs = schoolTitles.map((title, i) => tab(i + 1, title, { url: urls[i] }));
  const expected = { 1: 'History', 2: 'History', 3: 'History', 4: 'History' };
  assert.deepEqual(assigned({ tabs }), expected);
  const groups = [{ id: 10, title: 'Ap world' }, { id: 20, title: 'Efforts Industrialization outside' }];
  const grouped = tabs.map((t, i) => ({ ...t, groupId: i < 2 ? 10 : 20 }));
  assert.deepEqual(assigned({ tabs: grouped, groups }), {});
  for (const extra of [{ subjectGroupIds: [10, 20] }, { ownedTabIds: [1, 2, 3, 4] }, { reassessGrouped: true }]) {
    const picks = model.plan({ tabs: grouped, groups, ...extra });
    assert.deepEqual(Object.fromEntries(picks.map((p) => [p.tabId, p.project])), expected);
    assert.ok(picks.every((p) => p.subject));
  }
  for (const group of groups) {
    const members = grouped.filter((t) => t.groupId === group.id);
    assert.ok(model.matchesGeneratedTitle({ group, tabs: members }));
    assert.ok(model.matchesGeneratedTitle({ group, tabs: [...members].reverse() }));
    assert.equal(model.matchesGeneratedTitle({ group: { ...group, title: group.title.toUpperCase() }, tabs: members }), false);
    assert.equal(model.matchesGeneratedTitle({ group, tabs: [...members, tab(5, 'Trip planning')] }), false);
  }
});

test('broad subject separation handles other classes and preserves unrelated, utility and project pages', () => {
  const groups = [{ id: 10, title: 'History' }, { id: 20, title: 'Calculus' }, { id: 30, title: 'Conrad' }];
  const tabs = [tab(1, 'AP World History', { groupId: 10 }), tab(2, 'Industrial revolution in England'),
    tab(3, 'Quadratic equations worksheet'), tab(4, 'Trigonometry practice'),
    tab(5, 'History of my orders'), tab(6, 'View version history'), tab(7, 'How to clear browsing history'),
    tab(8, 'Conrad Challenge project notebook — Kinematics', { groupId: 30 }),
    tab(9, 'Conrad optical tracking project', { groupId: 30 }), product(10, 'Amazon.com: World history board game'),
    tab(11, 'AP Biology cell division'), tab(12, 'Photosynthesis assignment')];
  const result = assigned({ tabs, groups, reassessGrouped: true });
  assert.deepEqual(result, { 2: 'History', 3: 'Math', 4: 'Math', 11: 'Biology', 12: 'Biology' });
});

test('pure semantic lesson paraphrases need an independently identified subject and separation from alternatives', () => {
  const tabs = [tab(1, 'AP World'), tab(2, 'Peasants and landlords in medieval Europe – Classroom'),
    tab(3, 'Unit 5 assignment'), tab(4, 'Biology worksheet')];
  const texts = model.texts({ tabs });
  const vectors = new Map(texts.map((s) => [s, s.startsWith('History course') || s.startsWith('AP World') ? [1, 0, 0] :
    s.startsWith('Biology') ? [0, 1, 0] : s.startsWith('Peasants') ? [0.8, 0.2, 0] :
    s.startsWith('Unit') ? [0.5, 0.5, 0.1] : [0, 0, 1]]));
  assert.deepEqual(assigned({ tabs, vectors }), { 1: 'History', 2: 'History' });
  assert.deepEqual(assigned({ tabs: [tabs[1]], vectors }), {});
});

test('local content separates identical lesson titles and preserves explicit subject titles', () => {
  const tabs = [
    tab(1, 'Lesson', { pageContent: 'World history course. The Ottoman Empire grew through trade and conquest.' }),
    tab(2, 'Untitled document', { pageContent: 'Compare industrialization outside of Europe and the transition to factory labor.' }),
    tab(3, 'Lesson', { pageContent: 'Biology course. Read about the phases of mitosis and cellular respiration.' }),
    tab(4, 'Lesson', { pageContent: 'A worksheet on photosynthesis, chloroplasts and the use of light by plants.' }),
    tab(5, 'AP World – final study guide', { pageContent: 'Other assignments: Biology lecture on mitosis.' }),
    tab(6, 'Shopping cart', { pageContent: 'Biology course. Read about the phases of mitosis and cellular respiration.' }),
    tab(7, 'Untitled document', { pageContent: 'Cookie settings. Privacy policy. Terms of use. All rights reserved.' })
  ];
  assert.deepEqual(assigned({ tabs }), { 1: 'History', 2: 'History', 3: 'Biology', 4: 'Biology', 5: 'History' });
  const inputs = model.texts({ tabs });
  assert.ok(inputs.includes('Lesson'));
  assert.ok(inputs.some((text) => text.includes('chloroplasts')));
  assert.ok(!inputs.some((text) => /cookie settings/i.test(text)));
});

test('local encoder compares content-only project samples with a paraphrased opaque product', () => {
  const groups = [{ id: 10, title: 'Northwind' }, { id: 20, title: 'Lantern' }];
  const tabs = [tab(1, 'Amberbridge', { groupId: 10, pageContent: 'Climbing shelters protect backpackers from alpine storms.' }),
    tab(2, 'Amberbridge', { groupId: 20, pageContent: 'Rugged instruments measure saltwater salinity near the coast.' }),
    product(3, 'Amberbridge', { pageContent: 'Lightweight tent poles support mountaineering bivouacs.' })];
  const vectors = new Map(model.texts({ tabs, groups }).map((s) => [s,
    s.includes('Climbing') ? [1, 0, 0] : s.includes('Lightweight') ? [0.88, 0.04, 0] :
    s.includes('Rugged') ? [0, 1, 0] : [0, 0, 0]]));
  assert.deepEqual(assigned({ tabs, groups, vectors }), { 3: 'Northwind' });
  assert.deepEqual(assigned({ tabs, groups }), {});
});

test('shared body passage can name an unfamiliar project but cannot establish old group provenance', () => {
  const tabs = [tab(1, 'Untitled document', { pageContent: 'Orchard irrigation valve scheduling and calibration.' }),
    tab(2, 'Overview', { pageContent: 'Orchard irrigation valve replacement and calibration.' })];
  const picks = model.plan({ tabs });
  assert.equal(picks.length, 2);
  assert.equal(picks[0].project, 'Orchard irrigation valve');
  assert.equal(model.matchesGeneratedTitle({ group: { title: picks[0].project }, tabs }), false);
});

test('hackathon portals share one activity while general events, hacking tutorials and standalone organizations stay outside it', () => {
  const tabs = [tab(1, 'NeuronHacks 2026', { url: 'https://neuronhacks.devpost.com/' }),
    tab(2, 'Physical AI Hack', { url: 'https://lu.ma/event-one' }),
    tab(3, 'Build Weekend registration', { pageContent: 'Join our hackathon, form teams, build your prototype and submit your demo to the judges.' }),
    tab(4, 'Life hacks for a better morning'), tab(5, 'Security tutorial – ethical hacking'),
    tab(6, 'Annual tech conference', { url: 'https://lu.ma/conference', pageContent: 'Meet founders, network with speakers, enjoy a keynote.' }),
    tab(7, 'Major League Hacking', {url: 'https://mlh.io/about'}), tab(8, 'Hack Club', {url: 'https://hackclub.com/about'})];
  assert.deepEqual(assigned({ tabs }), { 1: 'Hackathons', 2: 'Hackathons', 3: 'Hackathons' });
  assert.deepEqual(assigned({ tabs, groups: [{ id: 10, title: 'Hacks' }] }), { 1: 'Hacks', 2: 'Hacks', 3: 'Hacks' });
});

test('reading intents, sports and separate shopping needs preserve extracurricular purchases', () => {
  const tabs = [tab(1, 'Assigned reading for next week'), tab(2, 'Class reading list'),
    tab(3, 'Book club picks for spring'), tab(4, 'Outside reading journal'),
    tab(5, 'Soccer practice schedule'), tab(6, 'Basketball tournament standings'),
    product(7, 'Cotton polo shirt'), product(8, 'Denim jeans'), product(9, 'USB charger'),
    product(10, 'Compact keyboard'), tab(11, 'Orion Challenge – project notebook'), product(12, 'USB camera adapter')];
  const picks = assigned({ tabs, usage: { edges: { '11:12': 7 } } });
  assert.deepEqual(picks, { 1: 'Reading', 2: 'Reading', 3: 'Outside reading', 4: 'Outside reading', 5: 'Sports', 6: 'Sports',
    7: 'Shopping · Clothing', 8: 'Shopping · Clothing', 9: 'Shopping · Electronics', 10: 'Shopping · Electronics',
    11: 'Orion Challenge', 12: 'Orion Challenge' });
});

test('hackathon domain names, coined event names and related ticket platforms can share a live alias', () => {
  const rows = [
    ['ITCHATHON - Solve actual problems | Sponsored by Base44 · Luma', 'https://lu.ma/itchathon'],
    ['Physical AI Hack · Luma', 'https://luma.com/physical-ai'],
    ['1776 Labs at Stanford | Civic Innovation Weekend Tickets, Stanford | Eventbrite', 'https://www.eventbrite.com/e/civic-innovation-weekend-tickets-123'],
    ['Beacon Hacks · Luma', 'https://lu.ma/beacon'], ['AI Hackathon: Sales Copilot AI · Luma', 'https://luma.com/sales'],
    ['CruzHacks', 'https://www.cruzhacks.com/'], ['Milpitas CyberHacks · Luma', 'https://luma.com/milpitas'],
    ['Civic Innovation Weekend jazz concert', 'https://www.eventbrite.com/e/jazz-concert'],
    ['Startup founders conference', 'https://lu.ma/company-conference'], ['Lifehacks', 'https://lifehacks.example.com/'],
    ['Readathon - solve chapter puzzles', 'https://lu.ma/readathon'], ['Team application – Google Forms', 'https://docs.google.com/forms/d/application']
  ];
  const tabs = rows.map(([title, url], i) => tab(i + 1, title, {url}));
  tabs[11].openerTabId = 4;
  const groups = [{id:10,title:'Hacks'}];
  const savedGroups = [{title:'Hackathons',tabs:[tab(100,'Old local hackathon')]}];
  const input = {tabs,groups,savedGroups,usage:{edges:{'4:12':6}}};
  const vectors = new Map(model.texts(input).map((s) => [s, [1,0]]));
  const picks = model.plan({...input,vectors}).filter((p) => p.project === 'Hacks');
  assert.deepEqual(picks.map((p) => p.tabId).sort((a,b) => a-b), [1,2,3,4,5,6,7,12]);
  assert.ok(!model.plan({...input,vectors}).some((p) => p.project === 'Hackathons'));
  // A generic registration or innovation weekend alone cannot assume the
  // user's purpose; direct event evidence or real usage is independently required.
  assert.ok(!model.plan({ tabs:[tabs[2],tabs[11]],groups,vectors }).some((p) => p.project === 'Hacks'));
});

test('strong project use can correct a product formerly filed under general shopping', () => {
  const groups = [{id:1,title:'Conrad Challenge'}, {id:2,title:'Shopping · Electronics'}];
  const tabs = [tab(1,'Conrad Challenge | Optical calibration and USB camera adapter', {groupId:1}),
    product(2,'USB camera adapter for optical calibration', {groupId:2}), product(3,'USB keyboard', {groupId:2}),
    product(4,'Compact headphones', {groupId:2})];
  const usage = {edges:{'1:2':12},visits:{2:16}};
  assert.deepEqual(assigned({groups,tabs,ownedTabIds:[2,3,4],usage}), {2:'Conrad Challenge'});
  assert.deepEqual(assigned({groups,tabs,reassessGrouped:true,usage}), {2:'Conrad Challenge'});
  assert.deepEqual(assigned({groups,tabs,ownedTabIds:[2,3,4]}), {});
  assert.deepEqual(assigned({groups,tabs,usage}), {});
});

test('product purchase evidence works on a storefront with an unfamiliar URL layout', () => {
  const make = (id, title, price) => tab(id, title, {url:'https://example.shop/p/' + id, pageContent: title + ' in stock. Price $' + price + '. Add to cart.'});
  const tabs = [make(1,'Merino wool sweater',42),make(2,'Linen trousers with pockets',39)];
  assert.deepEqual(assigned({tabs}), {1:'Shopping · Clothing',2:'Shopping · Clothing'});
});

test('Gmail topic inputs contain only the open subject and excerpt, including labels, searches and popouts', () => {
  const previous = globalThis.LocalPurposeHead;
  globalThis.LocalPurposeHead = {idf: {}};
  try {
    const tabs = [
      tab(1, 'Dose measurement - researcher@example.com - Gmail', {url:'https://mail.google.com/mail/u/0/#label/Science/12345',
        pageContent:'Dose measurement Compare the phantom simulation to the absorbed dose map.'}),
      tab(2, 'Inbox (8) - researcher@example.com - Gmail', {url:'https://mail.google.com/mail/u/0/#search/dose/abc',
        pageContent:'Energy deposition in the detector matches the latest phantom measurements.'}),
      tab(3, 'Test irradiation - Gmail', {url:'https://mail.google.com/mail/u/0/?th=123&view=pt',
        pageContent:'Compare two independent radiation dose distributions.'}),
      ...['#inbox','#search/dose','#label/Project','#drafts/draft123','#settings/general','#inbox/abc?compose=new'].map(
        (fragment, i) => tab(i+4, 'Unrelated mailbox snippets - Gmail',
          {url:'https://mail.google.com/mail/u/0/'+fragment,pageContent:'Unrelated appointments. Unrelated accounts.'}))
    ];
    const values = model.texts({tabs});
    assert.ok(values.includes('Dose measurement. Compare the phantom simulation to the absorbed dose map.'));
    assert.ok(values.some((s) => s.includes('Energy deposition in the detector')));
    assert.ok(values.some((s) => s.includes('Test irradiation. Compare')));
    assert.ok(!values.some((s) => /researcher@example|Unrelated|Inbox \(8\)|Gmail/.test(s)));
  } finally { globalThis.LocalPurposeHead = previous; }
});

test('the local trained head links an email and a reference across sites and preserves a manually grouped neighbor', () => {
  const previous = globalThis.LocalPurposeHead;
  const originalMetric = globalThis.LocalPairMetric;
  // A tiny trained head in two dimensions isolates the real assignment and
  // group-reuse paths from the large encoder exercised by the browser suite.
  const pack = {scales:[1,1],data:Buffer.from([1,0,0,1]).toString('base64')};
  globalThis.LocalPurposeHead = {labels:['Medical physics','Clinic appointments'],dimension:2,
    centers:pack,weights:pack,offsets:[0,0],idf:{}};
  globalThis.LocalPairMetric = undefined;
  try {
    const groups = [{id:17,title:'Medical Physics'}, {id:19,title:'Clinic mail'}];
    const tabs = [
      tab(1,'Open document',{groupId:17,pageContent:'Absorbed radiation dose in the reference phantom.'}),
      tab(2,'Re: Dataset - me@example.com - Gmail',{url:'https://mail.google.com/mail/u/0/#inbox/abc',
        pageContent:'Independent simulation of beam transport through the detector.'}),
      tab(3,'Project reference',{pageContent:'Computations of charged particles in the detector.'}),
      tab(4,'Open document',{groupId:19,pageContent:'Rescheduling the outpatient appointment at the clinic.'}),
      tab(5,'Re: Availability - Gmail',{url:'https://mail.google.com/mail/u/0/#inbox/def',pageContent:'Moving the upcoming appointment to Friday.'})
    ];
    const vectors = new Map(model.texts({tabs,groups}).filter((s)=>s.includes('. ')).map((s)=>
      [s, /appointment|cheduling/i.test(s) ? [0,1] : [1,0]]));
    const result = model.plan({tabs,groups,vectors});
    assert.equal(result.find((p)=>p.tabId===2)?.project, 'Medical Physics');
    assert.equal(result.find((p)=>p.tabId===3)?.project, 'Medical Physics');
    assert.ok(!result.some((p)=>p.tabId===1||p.tabId===4||p.tabId===5&&p.project==='Medical Physics'));
  } finally {globalThis.LocalPurposeHead=previous;globalThis.LocalPairMetric=originalMetric;}
});

test('purchases with distinct matching names use their shared shopping purpose even when the material suggests another discipline', () => {
  const saved = [globalThis.LocalPurposeHead, globalThis.LocalPairMetric, globalThis.LocalPurposeDecoder];
  const pack = {scales:[1,1],data:Buffer.from([1,0,0,1]).toString('base64')};
  globalThis.LocalPurposeHead = {labels:['Ceramics','Shopping · Home'],dimension:2,centers:pack,weights:pack,offsets:[0,0],idf:{}};
  globalThis.LocalPairMetric = {score:() => 0.85};
  globalThis.LocalPurposeDecoder = {partition:() => [0,0]};
  try {
    const tabs = [product(1,'Stainless steel saucepan'), product(2,'Stoneware kettle')];
    const vectors = new Map(model.texts({tabs}).map((t) => [t,[1,0]]));
    assert.deepEqual(assigned({tabs,vectors}),{1:'Shopping · Home',2:'Shopping · Home'});
  } finally {
    [globalThis.LocalPurposeHead,globalThis.LocalPairMetric,globalThis.LocalPurposeDecoder] = saved;
  }
});

test('a descriptive notebook title cannot pull a second project into its group without more evidence', () => {
  const saved = [globalThis.LocalPurposeHead,globalThis.LocalPairMetric,globalThis.LocalPurposeDecoder];
  const pack = {scales:[1,1],data:Buffer.from([1,0,0,1]).toString('base64')};
  globalThis.LocalPurposeHead = {labels:['Medical physics','Photography'],dimension:2,centers:pack,weights:pack,offsets:[0,0],idf:{}};
  globalThis.LocalPairMetric = {score:(a,b) => a[0]*b[0]+a[1]*b[1]};
  globalThis.LocalPurposeDecoder = {partition(n, edges) {
    const groups = Array.from({length:n},(_,i)=>i);
    for(const {i,j,raw} of edges) if(raw>.99) groups[j]=groups[i];
    return groups;
  }};
  try {
    const tabs = [tab(1,'Calibration notebook',{url:'https://docs.google.com/document/d/fake/edit',pageContent:'Radiation calibration using an absorbed dose phantom.'}),
      tab(2,'Dose calibration for radionuclide treatment',{pageContent:'Radiation dosimetry calibration in a water phantom.'}),
      tab(3,'Camera calibration notebook',{pageContent:'Color calibration for digital photography in a studio.'}),
      tab(4,'Lens and lighting calibration',{pageContent:'Camera lens calibration and color matching in photography.'})];
    const vectors = new Map(model.texts({tabs}).map((s)=>[s,/camera|lens|photography|color/i.test(s)?[0,1]:[1,0]]));
    assert.deepEqual(assigned({tabs,vectors}), {1:'Medical physics',2:'Medical physics',3:'Photography',4:'Photography'});
    // A native project can have an arbitrary title and legitimately collect
    // references that happen to share their topic with a known discipline.
    const native = {tabs:tabs.map(t=>t.id===1?{...t,groupId:8}:t),groups:[{id:8,title:'Calibration notebook'}],
      usage:{edges:{'1:2':8}},vectors};
    assert.equal(assigned(native)[2], 'Calibration notebook');
  } finally {
    [globalThis.LocalPurposeHead,globalThis.LocalPairMetric,globalThis.LocalPurposeDecoder] = saved;
  }
});

test('an owned placement can change on strong new content and usage while manually grouped tabs stay put', () => {
  const saved = [globalThis.LocalPurposeHead,globalThis.LocalPairMetric,globalThis.LocalPurposeDecoder];
  const pack = {scales:[1,1],data:Buffer.from([1,0,0,1]).toString('base64')};
  globalThis.LocalPurposeHead = {labels:['Medical physics','Clinic appointments'],dimension:2,centers:pack,weights:pack,offsets:[0,0],idf:{}};
  globalThis.LocalPairMetric = {score:(a,b) => a[0]*b[0]+a[1]*b[1]};
  globalThis.LocalPurposeDecoder = {partition(n, pairs) {
    const values = Array.from({length:n},(_,i)=>i);
    for(const p of pairs) if(p.raw > .99) values[p.j]=values[p.i];
    return values;
  }};
  try {
    const tabs = [tab(1,'Reference file',{groupId:11,pageContent:'Radiation dose from particle simulation.'}),
      tab(2,'Unlabelled copy',{groupId:12,pageContent:'Absorbed energy in a water phantom.'}),
      tab(3,'Notice from the clinic',{groupId:12,pageContent:'Reschedule an upcoming appointment before the clinic closes.'})];
    const groups=[{id:11,title:'Medical physics'},{id:12,title:'Clinic appointments'}];
    const vectors = new Map(model.texts({tabs,groups,reassessGrouped:true}).filter((s) => s.includes('. ')).map(
      (s) => [s, /appointment/i.test(s) ? [0,1] : [1,0]]));
    const updates = (ownedTabIds, count) => model.plan({tabs,groups,vectors,ownedTabIds,usage:{edges:{'1:2':count}}});
    assert.ok(updates([2],7).some((p)=>p.tabId===2 && p.project==='Medical physics'));
    assert.ok(!updates([],7).some((p)=>p.tabId===2));
    assert.ok(!updates([2],1).some((p)=>p.tabId===2));
  } finally {
    [globalThis.LocalPurposeHead,globalThis.LocalPairMetric,globalThis.LocalPurposeDecoder] = saved;
  }
});

test('a single user-named project accepts its interview email but rejects unrelated mail with the same generic subject', () => {
  const saved=[globalThis.LocalPurposeHead,globalThis.LocalPairMetric,globalThis.LocalPurposeDecoder];
  const packed = {scales:[1,1,1],data:Buffer.from([1,0,0,0,1,0,0,0,1]).toString('base64')};
  globalThis.LocalPurposeHead = {labels:['Community radio','Shopping · Home','Diagnostic imaging'],dimension:3,
    centers:packed,weights:packed,offsets:[0,0,0],idf:{}};
  globalThis.LocalPairMetric = {cutoff:.425,score:(a,b)=>a.reduce((sum,x,i)=>sum+x*b[i],0)};
  globalThis.LocalPurposeDecoder = {partition(n,edges) {
    const groups = Array.from({length:n},(_,i)=>i);
    for(const {i,j,raw} of edges) if(raw>.99) groups[j]=groups[i];
    return groups;
  }};
  try {
    const mail=(id,account,body,groupId=-1)=>tab(id,'Re: Notes - '+account+'@example.com - Gmail',
      {groupId,url:'https://mail.google.com/mail/u/0/#inbox/t'+id,pageContent:body});
    const tabs=[mail(1,'host','I removed pauses from the oral history audio interview for the community broadcast.',11),
      tab(2,'Coastal voices interview schedule',{groupId:11,pageContent:'Normalize dialogue for the radio broadcast.'}),
      mail(3,'producer','The revised interview audio mix has consistent levels for broadcast.'),
      mail(4,'shop','A sofa bed and convertible loveseat fit through the hallway.'),
      tab(5,'Linen sofas',{pageContent:'Compare sofa measurements and upholstery.'}),
      mail(6,'lab','Review MRI lesion contours and the segmentation mask.'),
      tab(7,'Radiology notes',{pageContent:'Magnetic resonance imaging review and scan annotation.'})];
    const groups=[{id:11,title:'Coastal voices'}];
    const vectors = new Map(model.texts({tabs,groups}).map((s)=>[s,/MRI|lesion|radiology|resonance|imaging/i.test(s) ? [0,0,1] :
      /sofa|loveseat|upholstery/i.test(s) ? [0,1,0] : [1,0,0]]));
    const result=assigned({tabs,groups,vectors});
    assert.deepEqual(result,{3:'Coastal voices',4:'Shopping · Home',5:'Shopping · Home',6:'Diagnostic imaging',7:'Diagnostic imaging'});
  } finally {
    [globalThis.LocalPurposeHead,globalThis.LocalPairMetric,globalThis.LocalPurposeDecoder]=saved;
  }
});

test('mail-only groups need independent evidence when the encoder views disagree about an activity', () => {
  const original = [globalThis.LocalPurposeHead, globalThis.LocalBroadPurpose, globalThis.LocalPairMetric, globalThis.LocalPurposeDecoder];
  const labels = ['Concerts', 'Basketball'];
  const packed = {scales:[1,1], data:Buffer.from([1,0,0,1]).toString('base64')};
  globalThis.LocalPurposeHead = {labels,dimension:2,centers:packed,weights:packed,offsets:[0,0],idf:{}};
  globalThis.LocalBroadPurpose = {labels, classify:() => [1,0]};
  globalThis.LocalPairMetric = {score:() => 0.53};
  globalThis.LocalPurposeDecoder = {partition:(count) => Array(count).fill(0)};
  try {
    const tabs = [
      tab(1,'Follow up - Gmail',{url:'https://mail.google.com/mail/u/0/#inbox/abc',
        pageContent:'Bring kneepads to volleyball serving practice tomorrow.'}),
      tab(2,'Follow up - Gmail',{url:'https://mail.google.com/mail/u/0/#inbox/def',
        pageContent:'The violin needs new strings before the concerto rehearsal.'})
    ];
    const vectors = new Map(model.texts({tabs}).map((t) => {
      const v = /volleyball|kneepads/i.test(t) ? [0,1] : [1,0];
      v.foundation = [1,0];
      return [t,v];
    }));
    assert.deepEqual(assigned({tabs,vectors}), {});
    assert.deepEqual(assigned({tabs,vectors,usage:{edges:{'1:2':8}}}), {1:'Concerts',2:'Concerts'});
  } finally {
    [globalThis.LocalPurposeHead,globalThis.LocalBroadPurpose,globalThis.LocalPairMetric,globalThis.LocalPurposeDecoder] = original;
  }
});

test('the grouping decoder can identify live project anchors independently of open mail threads', () => {
  const original = [globalThis.LocalPurposeHead, globalThis.LocalPairMetric, globalThis.LocalPurposeDecoder];
  const packed={scales:[1],data:Buffer.from([1,0]).toString('base64')};
  globalThis.LocalPurposeHead={labels:['Water monitoring'],dimension:2,centers:packed,weights:packed,offsets:[0],idf:{}};
  globalThis.LocalPairMetric={score:()=>.9};
  let masks;
  globalThis.LocalPurposeDecoder={partition(count, edges, threads, liveAnchors) {
    masks = threads.map((isMail,i)=>[isMail,liveAnchors[i]]).sort();
    return Array(count).fill(0);
  }};
  try {
    const tabs=[
      tab(1,'North pier field log',{groupId:17,pageContent:'Tidal survey pressure gauge calibration.'}),
      tab(2,'Re: Survey - Gmail',{url:'https://mail.google.com/mail/u/0/#inbox/abc',pageContent:'The gauge offsets match the tidal survey readings.'}),
      tab(3,'Gmail',{url:'https://mail.google.com/mail/u/0/#inbox',pageContent:'Folder view.'})
    ];
    const groups=[{id:17,title:'North pier survey'}];
    const vectors=new Map(model.texts({tabs,groups}).map((t)=>[t,[1,0]]));
    const result=assigned({tabs,groups,vectors});
    assert.deepEqual(masks,[[false,true],[true,false]]);
    assert.equal(result[2],'North pier survey');
    assert.equal(result[3],undefined);
  } finally {
    [globalThis.LocalPurposeHead,globalThis.LocalPairMetric,globalThis.LocalPurposeDecoder]=original;
  }
});

test('unfamiliar work gets a corroborated reference title and an existing native project keeps its own name', () => {
  const saved = [globalThis.LocalPurposeHead,globalThis.LocalBroadPurpose,globalThis.LocalPairMetric,globalThis.LocalPurposeDecoder];
  const packed = {scales:[1,1],data:Buffer.from([1,0,0,1]).toString('base64')};
  const labels = ['Hiking','Ceramics'];
  const scores = new Float32Array([.15,.12]);
  globalThis.LocalPurposeHead = {labels,dimension:2,centers:packed,weights:packed,offsets:[0,0],idf:{}};
  globalThis.LocalBroadPurpose = {labels,classify:() => scores};
  globalThis.LocalPairMetric = {score:() => .85};
  globalThis.LocalPurposeDecoder = {partition:(count) => Array(count).fill(0)};
  try {
    const tabs=[
      tab(1,'Dating an Antarctic ice core | Fieldwork',{pageContent:'Interpreting isotopes in ice samples to date the Antarctic layers.'}),
      tab(2,'Open document',{pageContent:'Compare the Antarctic ice core to the archived isotope readings.'}),
      tab(3,'Follow up - Gmail',{url:'https://mail.google.com/mail/u/0/#inbox/t3',pageContent:'The ice core from the Antarctic site has alternating pale and dark bands.'})
    ];
    const vectors = new Map(model.texts({tabs}).map((s) => {
      const v = [1,0];
      v.foundation = [1,0];
      return [s,v];
    }));
    assert.deepEqual(assigned({tabs,vectors}),{1:'Dating an Antarctic ice core',2:'Dating an Antarctic ice core',3:'Dating an Antarctic ice core'});
    const groups = [{id:80,title:'Polar field season'}];
    const native = [{...tabs[0],groupId:80}, {...tabs[1],groupId:80}, tabs[2]];
    assert.deepEqual(assigned({tabs:native,groups,vectors}), {3:'Polar field season'});
    assert.deepEqual(Array.from(scores),Array.from(new Float32Array([.15,.12])));
  } finally {
    [globalThis.LocalPurposeHead,globalThis.LocalBroadPurpose,globalThis.LocalPairMetric,globalThis.LocalPurposeDecoder]=saved;
  }
});

test('a shared reference title cannot combine separate projects or reuse a reserved browser group name', () => {
  const saved = [globalThis.LocalPurposeHead,globalThis.LocalBroadPurpose,globalThis.LocalPairMetric,globalThis.LocalPurposeDecoder];
  const packed = {scales:[1,1],data:Buffer.from([1,0,0,1]).toString('base64')};
  const labels=['Hiking','Ceramics'];
  globalThis.LocalPurposeHead={labels,dimension:2,centers:packed,weights:packed,offsets:[0,0],idf:{}};
  globalThis.LocalBroadPurpose={labels,classify:()=>[.11,.10]};
  globalThis.LocalPairMetric={score:(a,b)=>a[0]*b[0]+a[1]*b[1]};
  globalThis.LocalPurposeDecoder={partition(count,edges){
    const groups=Array.from({length:count},(_,i)=>i);
    for(const e of edges) if(e.raw>.99)groups[e.j]=groups[e.i];
    return groups;
  }};
  try {
    const tabs=[tab(1,'Restoring historic windows',{pageContent:'Repairing a cracked leadlight in the church tower.'}),
      tab(2,'Leadlight workshop notes',{pageContent:'The leadlight has broken pieces of stained glass.'}),
      tab(3,'Restoring historic windows',{pageContent:'The timber frame needs a mortise and tenon splice.'}),
      tab(4,'Timber workshop notes',{pageContent:'The frame joints in the timber sash need to be cut again.'})];
    const groups=[{id:77,title:'Restoring historic windows'}];
    const vectors = new Map(model.texts({tabs,groups}).map((t)=>{
      const v=/timber|mortise/i.test(t)?[0,1]:[1,0];v.foundation=v;return [t,v];
    }));
    const picks=assigned({tabs,groups,vectors});
    assert.equal(picks[1],picks[2]);assert.equal(picks[3],picks[4]);
    assert.ok(picks[1]&&picks[3]);assert.notEqual(picks[1],picks[3]);
    assert.ok(!Object.values(picks).some((s)=>s==='Restoring historic windows'||s.length>55));
  } finally {
    [globalThis.LocalPurposeHead,globalThis.LocalBroadPurpose,globalThis.LocalPairMetric,globalThis.LocalPurposeDecoder]=saved;
  }
});
