// Fixed held-out, cold-start window benchmark using the extension's real JS
// classifier, tokenizer and WASM encoder, on Playwright's offline local page.
const { chromium } = require('playwright');
const { readFileSync, writeFileSync } = require('node:fs');
const { gunzipSync } = require('node:zlib');
const { createHash } = require('node:crypto');
const { resolve, join } = require('node:path');
const assert = require('node:assert/strict');

const root = resolve(__dirname, '../..');
const data = join(__dirname, 'data');
const size = 96;
const method = 'comet-cold-window-v1';
const sha = (value) => createHash('sha256').update(value).digest('hex');
const readRows = (name) => gunzipSync(readFileSync(join(data, name))).toString('utf8').trimEnd().split('\n').map(JSON.parse);
const round = (n) => Math.round(n * 1e6) / 1e6;

function plannerAssets(directory) {
  const worker = readFileSync(join(directory, 'worker.js'), 'utf8');
  const imports = worker.match(/importScripts\(([^)]*)\)/)?.[1] || '';
  const files = [...imports.matchAll(/['"]([^'"]+)['"]/g)].map(match => match[1]);
  const selected = files.filter(file => /^(?:vendor\/(?:minilm|ort)\/[^/]+\.js|project-model\.js|local-semantic\.js)$/.test(file));
  for (const required of ['project-model.js', 'local-semantic.js']) assert.ok(selected.includes(required));
  return selected;
}

function sample() {
  const docs = new Map(readRows('documents.jsonl.gz').map((d) => [d.id, d]));
  const versions = readRows('versions.jsonl.gz').filter((r) => r.split === 'test');
  assert.equal(versions.length, 1000, 'expected the complete held-out test split');
  return versions.map((row) => ({ row, sort: sha(method + '/' + row.versionId) }))
    .sort((a, b) => a.sort.localeCompare(b.sort)).slice(0, size).map(({row}) => makeWindow(row, docs));
}

function makeWindow(row, docs) {
  // Neither original ordering nor the human-readable category is an input.
  const ids = row.tabs.map((id) => ({ id, order: sha(method + '/' + row.versionId + '/' + id) }))
    .sort((a, b) => a.order.localeCompare(b.order)).map(({ id }) => id);
  const index = new Map(ids.map((id, i) => [id, i + 1]));
  const truth = new Map(row.groups.flatMap((g, i) => g.tabs.map((id) => [index.get(id), i + 1])));
  const usage = { edges: {}, visits: {}, recent: {} };
  const tabs = ids.map((id, i) => {
    const d = docs.get(id);
    assert.equal(d.split, row.split);
    const minutes = row.activity.lastAccessMinutes[id];
    const n = i + 1;
    usage.recent[n] = round(2 ** (-minutes / 240));
    usage.visits[n] = round((row.activity.visits[id] || 0) * 2 ** (-minutes / 720));
    return {id: n, windowId: 1, groupId: -1, url: d.url || 'https://' + d.host + '/' + n,
      title: d.title, pageContent: d.body, lastAccessed: 1800000000000 - minutes * 60000};
  });
  for (const {a, b, switches, opener} of row.activity.edges) {
    const i = index.get(a);
    const j = index.get(b);
    // A switch can be no newer than the least recently seen of its two
    // endpoints. Exact individual event timestamps are not in this corpus.
    const age = Math.max(row.activity.lastAccessMinutes[a], row.activity.lastAccessMinutes[b]);
    const weight = round(switches * 2 ** (-age / 720));
    if (weight >= 0.1) usage.edges[[Math.min(i,j), Math.max(i,j)].join(':')] = weight;
    if (opener) tabs[j-1].openerTabId = i;
  }
  return {id: row.versionId, family: row.family, state: row.state,
    types: ids.map(id => docs.get(id).pageType), truth, input: {tabs, groups: [], usage}};
}

function scoreWindow({id, truth, input}, choices, includePair = () => true) {
  // Use the first eligible assignment per tab, as the worker does when
  // applying the ranked plan. A later proposal cannot move the tab again.
  const inferred = new Map();
  for (const p of choices) if (!inferred.has(p.tabId)) inferred.set(p.tabId, p.project);
  const scores = {id, tabs: input.tabs.length, duplicate_proposals: choices.length-inferred.size, tp: 0, fp: 0, fn: 0, tn: 0};
  for (let a = 1; a <= input.tabs.length; a++) for (let b = a+1; b <= input.tabs.length; b++) {
    if (!includePair(a, b)) continue;
    // Unassigned pages are independent singletons in BOTH partitions.
    const samePrediction = inferred.has(a) && inferred.get(a) === inferred.get(b);
    const sameTruth = truth.has(a) && truth.get(a) === truth.get(b);
    scores[samePrediction ? (sameTruth ? 'tp' : 'fp') : (sameTruth ? 'fn' : 'tn')]++;
  }
  return scores;
}

async function runPlanner(modelPath, selected, scripts, assetRoot = root, perWindow = false, shardOutput) {
  if (scripts.includes('vendor/minilm/purpose-semantic-check.js') &&
      resolve(modelPath) === resolve(assetRoot, 'vendor/minilm/model_quantized.onnx') &&
      readFileSync(join(assetRoot,'worker.js'),'utf8').includes("'local-translation.js'")) {
    const {runPackagedPlanner} = require('./run_packaged_planner.cjs');
    return runPackagedPlanner(selected, assetRoot, shardOutput);
  }
  const origin = 'http://planner-benchmark.test';
  const shas = Object.fromEntries([...scripts, 'vendor/minilm/vocab.txt', 'vendor/ort/ort-wasm-simd.wasm']
    .map((name) => [name, sha(readFileSync(join(assetRoot, name)))]));
  const model = readFileSync(modelPath);
  const assets = new Map([...Object.keys(shas).map((name) => ['/' + name, readFileSync(join(assetRoot, name))]),
    ['/vendor/minilm/model_quantized.onnx', model]]);
  const browser = await chromium.launch({headless: true, channel: 'chromium',
    ...(process.env.TAB_ARCHIVE_BROWSER_EXECUTABLE ? {executablePath: process.env.TAB_ARCHIVE_BROWSER_EXECUTABLE} : {})});
  async function runBatch(batch) {
    const page = await browser.newPage();
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body:
        '<meta charset="utf-8"><script>globalThis.chrome ??= {}; chrome.runtime = {getURL: (p) => location.origin + "/" + p};</script>' +
        scripts.map((file) => '<script src="/' + file + '"></script>').join('') });
      const body = assets.get(url.pathname);
      if (!body) return route.abort();
      const contentType = url.pathname.endsWith('.js') ? 'text/javascript; charset=utf-8' : url.pathname.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream';
      return route.fulfill({body, contentType});
    });
    await page.context().setOffline(true);
    await page.goto(origin);
    const result = await page.evaluate(async ({inputs, perWindow}) => {
      if (document.characterSet !== 'UTF-8') throw Error('The offline benchmark must load extension scripts as UTF-8.');
      if (perWindow) {
        let stringsEncoded = 0;
        const choices = [];
        for (const input of inputs) {
          const texts = ProjectModel.texts(input);
          stringsEncoded += texts.length;
          const vectors = await LocalSemantic.embed(texts);
          choices.push(ProjectModel.plan({...input,vectors}));
        }
        return {stringsEncoded, choices};
      }
      const texts = [...new Set(inputs.flatMap((input) => ProjectModel.texts(input)))];
      const vectors = await LocalSemantic.embed(texts);
      return {stringsEncoded: texts.length, choices: inputs.map((input) => ProjectModel.plan({...input, vectors}))};
    }, {inputs: batch.map((s) => s.input), perWindow});
    await page.close();
    return result;
  }
  try {
    // Every window starts without groups. Independent pages can encode several
    // such windows concurrently using the same offline model and browser.
    const width = perWindow ? Math.ceil(selected.length / 3) : selected.length;
    const batches = [];
    for (let i = 0; i < selected.length; i += width) batches.push(selected.slice(i, i + width));
    const measured = await Promise.all(batches.map(runBatch));
    const result = {stringsEncoded: measured.reduce((n,b) => n + b.stringsEncoded, 0),
      choices: measured.flatMap(b => b.choices)};
    return {browserVersion: browser.version(), model_sha256: sha(model), runtime_sha256: shas,
      window_ids_sha256: sha(selected.map((r) => r.id).join('\n') + '\n'),
      input_sha256: sha(JSON.stringify(selected.map((s) => s.input))), strings_encoded: result.stringsEncoded,
      choices: result.choices};
  } finally { await browser.close(); }
}

async function evaluate(modelPath, output) {
  const selected = sample();
  const {choices, ...meta} = await runPlanner(modelPath, selected,
    ['project-model.js', 'vendor/ort/ort.wasm.min.js', 'local-semantic.js']);
  writeFileSync(output, JSON.stringify({method, ...meta, dataset_sha256: sha(readFileSync(join(data,'versions.jsonl.gz'))),
    windows: selected.map((s,i) => scoreWindow(s, choices[i]))}, null, 2) + '\n');
}

function summary(rows) {
  const sums = {tp: 0, fp: 0, fn: 0, tn: 0, tabs: 0, duplicate_proposals: 0, exact: 0};
  for (const row of rows) {
    for (const key of ['tp','fp','fn','tn','tabs','duplicate_proposals']) sums[key] += row[key];
    sums.exact += Number(row.fp === 0 && row.fn === 0);
  }
  const {tp,fp,fn} = sums;
  return {...sums, micro_precision: round(tp / (tp + fp || 1)), micro_recall: round(tp / (tp + fn || 1)),
    micro_f1: round(2*tp / (2*tp + fp + fn || 1))};
}

function compare(before, after, output) {
  const prev = JSON.parse(readFileSync(before));
  const next = JSON.parse(readFileSync(after));
  for (const key of ['method','browserVersion','runtime_sha256','window_ids_sha256','input_sha256','dataset_sha256','strings_encoded']) {
    assert.deepEqual(prev[key], next[key], 'mismatched comparison input: ' + key);
  }
  assert.equal(prev.windows.length, size);
  assert.equal(next.windows.length, size);
  const paired = {improved:0, tied:0, worse:0};
  for (const [i, a] of prev.windows.entries()) {
    const b = next.windows[i];
    assert.equal(a.id, b.id);
    assert.equal(a.tp+a.fn,b.tp+b.fn);
    const delta = b.tp * (2*a.tp+a.fp+a.fn) - a.tp * (2*b.tp+b.fp+b.fn);
    paired[delta > 0 ? 'improved' : delta < 0 ? 'worse' : 'tied']++;
  }
  let seed = 0x392bda27;
  const changes = [];
  for (let repeat = 0; repeat < 4000; repeat++) {
    const indices = Array.from({length:size}, () => {
      seed = (Math.imul(1664525,seed) + 1013904223) >>> 0;
      return Math.floor(seed / 0x100000000 * size);
    });
    changes.push(summary(indices.map((i) => next.windows[i])).micro_f1 - summary(indices.map((i) => prev.windows[i])).micro_f1);
  }
  changes.sort((a,b) => a-b);
  const report = {method, held_out_split: 'test', windows: size, window_ids_sha256: prev.window_ids_sha256,
    dataset_sha256: prev.dataset_sha256, input_sha256:prev.input_sha256, runtime_sha256:prev.runtime_sha256,
    browser_version:prev.browserVersion, strings_encoded_per_model:prev.strings_encoded,
    'v3.3.2': {model_sha256:prev.model_sha256, ...summary(prev.windows)},
    scenario_candidate: {model_sha256:next.model_sha256, ...summary(next.windows)},
    window_pair_f1: paired, paired_window_bootstrap_micro_f1_change_95pct: [round(changes[100]), round(changes[3899])],
    limits: 'Cold-start, single-pass synthetic windows. Pair agreement ignores group names. Gold purposes can be finer than broad native display groups. Simulated switch counts are decayed using the older endpoint age.'};
  writeFileSync(output, JSON.stringify(report,null,2) + '\n');
  console.log(JSON.stringify(report,null,2));
}

module.exports = {sample, makeWindow, scoreWindow, summary, runPlanner, plannerAssets, readRows, root};

if (require.main === module) {
  const [mode,...args] = process.argv.slice(2);
  if (mode === 'evaluate' && args.length === 2) evaluate(...args).catch((e) => {console.error(e);process.exitCode = 1;});
  else if (mode === 'compare' && args.length === 3) compare(...args);
  else throw Error('Use evaluate MODEL.onnx window-scores.json or compare prior-scores.json candidate-scores.json report.json');
}
