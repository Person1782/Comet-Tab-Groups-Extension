// Replay the independently reserved multilingual bank on its frozen 3.4.2 release.
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {readFileSync, writeFileSync} = require('node:fs');
const {join, resolve} = require('node:path');
const {gunzipSync} = require('node:zlib');
const {runPlanner, plannerAssets, scoreWindow, summary} = require('./evaluate_windows.cjs');
const {results} = require('./evaluate_independent.cjs');
const {usingRuntime} = require('./frozen-runtime.cjs');

const bank = join(__dirname, 'data', 'confirmation-342');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function loadConfirmationData() {
  const manifest = JSON.parse(readFileSync(join(bank, 'manifest.json')));
  const bytes = gunzipSync(readFileSync(join(bank, 'cases.json.gz')));
  assert.equal(sha(bytes), manifest.sha256, 'Changed confirmation windows');
  assert.equal(sha(readFileSync(join(bank, 'concepts.txt'))), manifest.source_concepts_sha256, 'Changed authored passages');
  const windows = JSON.parse(bytes).map(w => ({
    ...w, truth: new Map(w.truth.map((label, i) => [i + 1, label]).filter(([, label]) => label != null))
  }));
  return {manifest, windows};
}

function loadFrozen(directory) {
  const {manifest, windows} = loadConfirmationData();
  for (const [name, digest] of Object.entries(manifest.confirmed_assets_sha256)) {
    assert.equal(sha(readFileSync(join(directory, name))), digest, 'Different frozen release asset: ' + name);
  }
  assert.equal(JSON.parse(readFileSync(join(directory, 'manifest.json'))).version, manifest.confirmed_version);
  return {manifest, windows};
}

function stratify(windows, choices, key) {
  const buckets = new Map();
  windows.forEach((window, i) => {
    const label = key(window);
    if (!buckets.has(label)) buckets.set(label, []);
    buckets.get(label).push(scoreWindow(window, choices[i]));
  });
  return Object.fromEntries([...buckets].map(([label, rows]) => [label, {windows: rows.length, ...summary(rows)}]));
}

function unmatchedThreads(windows, choices) {
  let total = 0;
  let grouped = 0;
  for (const [i, w] of windows.entries()) {
    const assigned = new Map();
    for (const pick of choices[i]) if (!assigned.has(pick.tabId)) assigned.set(pick.tabId, pick.project);
    for (const {id} of w.input.tabs) {
      if (!w.mail[id - 1] || w.truth.has(id)) continue;
      total++;
      if (assigned.has(id) && [...assigned].some(([other, name]) => id !== other && name === assigned.get(id))) grouped++;
    }
  }
  return {total, grouped};
}

function scoreConfirmation(manifest, windows, choices, identity) {
  const report = results('new-languages', windows, choices, identity, {bank: manifest.sha256});
  const activity = w => Object.keys(w.input.usage.edges).length ? 'observed' : 'none';
  report.confirmedVersion = manifest.confirmed_version;
  report.worker_sha256 = manifest.confirmed_assets_sha256['worker.js'];
  report.overall = {windows: windows.length, ...summary(report.perWindow)};
  report.byLanguage = stratify(windows, choices, w => w.family + '-' + w.language);
  report.byActivity = stratify(windows, choices, w => w.family + '-' + activity(w));
  report.unmatchedEmail = unmatchedThreads(windows, choices);
  return report;
}

async function evaluate(output, directory) {
  if (!directory) return usingRuntime('3.4.2', frozen => evaluate(output, frozen));
  const {manifest, windows} = loadFrozen(directory);
  const {choices, ...identity} = await runPlanner(join(directory, 'vendor/minilm/model_quantized.onnx'),
    windows, plannerAssets(directory), directory, true);
  const report = scoreConfirmation(manifest, windows, choices, identity);
  writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
  for (const [key, family] of Object.entries(report.families)) {
    console.log(key, 'strict pair precision', family.allPairs.micro_precision, 'recall', family.allPairs.micro_recall);
  }
  return report;
}

module.exports = {loadConfirmationData, loadFrozen, scoreConfirmation, evaluate};
if (require.main === module) {
  const [, , output, directory] = process.argv;
  if (!output) throw Error('Use OUTPUT.json [frozen-extension-directory]');
  evaluate(output, directory && resolve(directory)).catch(error => {console.error(error); process.exitCode = 1;});
}
