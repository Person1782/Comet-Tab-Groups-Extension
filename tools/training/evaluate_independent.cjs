// Independent authored release evaluation. Only the browser-visible inputs go to the planner.
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {readFileSync, writeFileSync} = require('node:fs');
const {join, resolve} = require('node:path');
const {gunzipSync} = require('node:zlib');
const {root, runPlanner, plannerAssets, scoreWindow, summary} = require('./evaluate_windows.cjs');
const {relatedTabCoverage} = require('./evaluate_first_click.cjs');

const data = join(__dirname, 'data', 'independent');
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

function readCases(name, expectedHash) {
  const bytes = gunzipSync(readFileSync(join(data, name + '.json.gz')));
  const hash = sha(bytes);
  if (expectedHash) assert.equal(hash, expectedHash, 'Changed frozen ' + name + ' inputs');
  return {hash, cases: JSON.parse(bytes)};
}

function prepare(mode) {
  const manifest = JSON.parse(readFileSync(join(data, 'manifest.json')));
  const banks = {};
  let selected;
  if (mode === 'large') {
    const large = readCases('large-stress');
    banks.large = large.hash;
    selected = large.cases;
  } else {
    assert.equal(mode, 'release');
    const sampled = readCases('cases', manifest.benchmark_sha256);
    const challenge = readCases('handwritten', manifest.separate_handwritten_sha256);
    banks.sampled = sampled.hash;
    banks.handwritten = challenge.hash;
    const handwritten = challenge.cases.map((w, i) => ({
      id: 'hand-' + i, family: 'handwritten', truth: w.tabs.map(t => t.truth), mail: w.tabs.map(t => t.email),
      input: {tabs: w.tabs.map(({title, url, pageContent}, j) =>
        ({id: j + 1, windowId: 1, groupId: -1, title, url, pageContent})),
      groups: [], usage: {edges: {}, visits: {}, recent: {}}}
    }));
    selected = sampled.cases.concat(handwritten);
  }
  return {banks, windows: selected.map(w => ({...w,
    truth: new Map(w.truth.map((label, i) => [i + 1, label]).filter(([, label]) => label != null))}))};
}

const mail = (w, id) => w.mail[id - 1];
const reference = (w, id) => {
  // A mailbox folder is a utility view, not a reference document.
  const tab = w.input.tabs.find(t => t.id === id);
  return !mail(w, id) && new URL(tab.url).hostname !== 'mail.google.com';
};

function tabTotals(windows, choices, include) {
  const counts = relatedTabCoverage(windows, choices, include);
  const tabAppearances = windows.reduce((n, w) => n + w.input.tabs.filter(t => include(w, t.id)).length, 0);
  return {tabAppearances, ...counts};
}

function familyMetrics(windows, choices) {
  const emailToReference = windows.map((w, i) => scoreWindow(w, choices[i], (a, b) =>
    (mail(w, a) && reference(w, b)) || (mail(w, b) && reference(w, a))));
  return {windows: windows.length,
    allPairs: summary(windows.map((w, i) => scoreWindow(w, choices[i]))),
    emailToReferencePairs: summary(emailToReference),
    tabs: {
      all: tabTotals(windows, choices, () => true),
      gmailThreads: tabTotals(windows, choices, mail),
      ordinaryWebPages: tabTotals(windows, choices, reference),
      emailToReferenceOnly: relatedTabCoverage(windows, choices, mail, reference)
    }};
}

function results(mode, windows, choices, identity, banks) {
  const families = {};
  for (const family of new Set(windows.map(w => w.family))) {
    const indices = windows.flatMap((w, i) => w.family === family ? [i] : []);
    families[family] = familyMetrics(indices.map(i => windows[i]), indices.map(i => choices[i]));
  }
  const perWindow = windows.map((w, i) => {
    const pairs = scoreWindow(w, choices[i]);
    if (!w.researchIds) return pairs;
    const groups = new Map();
    for (const pick of choices[i]) if (!groups.has(pick.tabId)) groups.set(pick.tabId, pick.project);
    const name = groups.get(w.researchIds[0]) || '';
    const assigned = [...groups.keys()].filter(id => groups.get(id) === name).sort((a, b) => a - b);
    return {...pairs, research: {name, expected: w.researchIds, assigned,
      exact: !!name && assigned.length === w.researchIds.length && assigned.every(id => w.researchIds.includes(id)),
      controlsOutside: w.protectedControlIds.every(id => groups.get(id) !== name)}};
  });
  return {method: 'independent-offline-first-click-v1', mode, banks, ...identity, families, perWindow};
}

async function evaluate(mode, output, directory = root) {
  const {windows, banks} = prepare(mode);
  const scripts = plannerAssets(directory);
  const {choices, ...identity} = await runPlanner(join(directory, 'vendor/minilm/model_quantized.onnx'),
    windows, scripts, directory, true);
  const report = results(mode, windows, choices, identity, banks);
  writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
  for (const [family, scores] of Object.entries(report.families)) {
    console.log(family, 'pair precision', scores.allPairs.micro_precision, 'recall', scores.allPairs.micro_recall);
  }
}

module.exports = {prepare, results, evaluate};
if (require.main === module) {
  const [, , mode, output, directory] = process.argv;
  if (!output || !['release','large'].includes(mode)) throw Error('Use release|large output.json [extension-directory]');
  evaluate(mode, output, directory && resolve(directory)).catch(e => {console.error(e); process.exitCode = 1;});
}
