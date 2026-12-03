// Replay clicks in new offline extension profiles with the packaged browser APIs and models.
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {gzipSync} = require('node:zlib');
const {chromium} = require('playwright');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

// Only used inside disposable evaluation profiles. Record numeric results for
// comparing inference implementations, without archiving document text again.
function traceVerifierScores() {
  const scorer = globalThis.LocalQwen;
  if (!scorer) return;
  const audit = new Map();
  globalThis.readBenchmarkScores = () => [...audit];
  globalThis.LocalQwen = Object.freeze({...scorer, async scorePairs(docs, pairs) {
    const scores = await scorer.scorePairs(docs, pairs);
    const keys = await Promise.all(docs.map(async doc => {
      const text = String(doc || '').slice(0, 1000).replace(/<\|[^|<>]{1,64}\|>/g, ' ').trim();
      const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
      return [...new Uint8Array(bytes)].map(x => x.toString(16).padStart(2, '0')).join('');
    }));
    for (const [index, [left, right]] of pairs.entries()) {
      if (Number.isFinite(scores[index])) audit.set(keys[left] + ':' + keys[right], scores[index]);
    }
    return scores;
  }});
}

function runtimeIdentity(directory) {
  const worker = fs.readFileSync(join(directory, 'worker.js'), 'utf8');
  const imports = worker.match(/importScripts\(([^)]+)\)/)[1];
  const names = new Set(['manifest.json', 'worker.js', ...Array.from(imports.matchAll(/['"]([^'"]+)['"]/g), match => match[1])]);
  for (const dir of ['vendor/ort', 'vendor/minilm', 'vendor/e5', 'vendor/bergamot']) {
    for (const file of fs.readdirSync(join(directory, dir)).sort()) {
      if (/\.(wasm|onnx|bin|txt|json|spm)$/i.test(file) && !/^(config|model-sources|ThirdPartyNotices)/.test(file)) names.add(join(dir, file));
    }
  }
  if (fs.existsSync(join(directory, 'vendor/qwen'))) {
    for (const file of fs.readdirSync(join(directory, 'vendor/qwen'))) {
      if (/\.(?:wasm|onnx|bin|json|m?js)$/i.test(file)) names.add(join('vendor/qwen', file));
    }
    for (const file of fs.readdirSync(directory)) {
      if (/^qwen-.*\.(?:html|m?js)$/i.test(file)) names.add(file);
    }
  }
  return Object.fromEntries([...names].sort().map(file => [file, sha(fs.readFileSync(join(directory, file)))]));
}

async function runShard(windows, directory, index, signature, output) {
  const artifact = output && output + '.shard-' + index + '.json';
  const inputSHA = sha(JSON.stringify(windows.map(row => row.input)));
  if (artifact && fs.existsSync(artifact)) {
    const saved = JSON.parse(fs.readFileSync(artifact));
    assert.equal(saved.assetSignature, signature, 'Different staged extension');
    assert.equal(saved.input_sha256, inputSHA, 'Different first-click inputs');
    assert.equal(saved.placements_sha256, sha(JSON.stringify(saved.picks)), 'Different cached placements');
    assert.equal(saved.picks.length, windows.length);
    return saved;
  }
  const profile = fs.mkdtempSync(join(tmpdir(), 'first-click-replay-'));
  const picks = [];
  const started = Date.now();
  let context;
  try {
    const executablePath = process.env.TAB_ARCHIVE_BROWSER_EXECUTABLE;
    context = await chromium.launchPersistentContext(profile, {
      headless: true,
      ...(executablePath ? {executablePath} : {channel: 'chromium'}),
      args: ['--disable-background-networking', '--disable-extensions-except=' + directory, '--load-extension=' + directory],
    });
    await context.setOffline(true);
    const isWorker = worker => worker.url().endsWith('/worker.js');
    const worker = context.serviceWorkers().find(isWorker) || await context.waitForEvent('serviceworker', {predicate: isWorker});
    if (artifact) await worker.evaluate(traceVerifierScores);
    let stringsEncoded = 0;
    let secondaryViews = 0;
    let translatedTabs = 0;
    const review = {requested: 0, scored: 0, windowsRequested: 0, windowsScored: 0, partialWindows: 0};
    for (const row of windows) {
      const result = await worker.evaluate(async input => {
        const tabs = await LocalTabLanguage.prepare(input.tabs);
        const data = {...input, tabs};
        const texts = ProjectModel.texts(data);
        const vectors = await LocalSemantic.embed(texts);
        const assertVector = (vector, model) => {
          if (vector?.length !== 384) throw Error('Missing requested ' + model + ' vector.');
          let norm = 0;
          for (const value of vector) norm += value * value;
          if (!Number.isFinite(norm) || Math.abs(norm - 1) > 0.001) throw Error('Invalid ' + model + ' vector.');
        };
        for (const text of texts) {
          const vector = vectors.get(text);
          assertVector(vector, 'primary');
          assertVector(vector.foundation, 'foundation');
        }
        const fullTabs = texts.e5Texts || [];
        if (tabs.length > 72 && fullTabs.length) throw Error('Unexpected E5 request for a large window.');
        for (const text of fullTabs) assertVector(vectors.get(text)?.e5, 'E5');
        const stats = {};
        const proposals = ProjectModel.planAsync ? await ProjectModel.planAsync({...data, vectors}, stats) :
          ProjectModel.plan({...data, vectors});
        const choices = globalThis.InterestGroups ? InterestGroups.reconcile(data, proposals) : proposals;
        return {
          primary: texts.length, secondary: fullTabs.length,
          translated: tabs.filter((tab, i) => tab.pageContent !== input.tabs[i].pageContent).length,
          choices, requested: stats.requested ?? 0, scored: stats.scored ?? 0,
        };
      }, row.input);
      stringsEncoded += result.primary;
      secondaryViews += result.secondary;
      translatedTabs += result.translated;
      assert.ok(Number.isInteger(result.scored) && result.scored >= 0 && Number.isInteger(result.requested) &&
        result.scored <= result.requested, 'Invalid local verifier coverage');
      review.requested += result.requested;
      review.scored += result.scored;
      review.windowsRequested += Number(result.requested > 0);
      review.windowsScored += Number(result.scored > 0);
      review.partialWindows += Number(result.scored < result.requested);
      picks.push(result.choices);
      if (output && (picks.length === 1 || picks.length % 25 === 0 || picks.length === windows.length)) {
        console.log('Shard', index + 1, picks.length, '/', windows.length, 'windows in', Math.round((Date.now() - started) / 1000),
          'seconds, verified pairs', review.scored, '/', review.requested);
      }
    }
    const report = {
      index, windows: windows.length, elapsedMs: Date.now() - started, assetSignature: signature,
      input_sha256: inputSHA, placements_sha256: sha(JSON.stringify(picks)), stringsEncoded, secondaryViews, translatedTabs, review,
      browserVersion: context.browser()?.version() || await worker.evaluate(() => navigator.userAgent), picks,
    };
    if (artifact) {
      const nativeScores = await worker.evaluate(() => globalThis.readBenchmarkScores?.());
      if (nativeScores) {
        const bytes = gzipSync(JSON.stringify(nativeScores));
        fs.writeFileSync(artifact + '.native-scores.json.gz', bytes);
        report.nativeScores = {distinct: nativeScores.length, gzip_sha256: sha(bytes)};
      }
      fs.writeFileSync(artifact + '.partial', JSON.stringify(report));
      fs.renameSync(artifact + '.partial', artifact);
    }
    return report;
  } finally {
    try { if (context) await context.close(); }
    finally { fs.rmSync(profile, {recursive: true, force: true}); }
  }
}

async function runPackagedPlanner(windows, directory, output) {
  const configured = process.env.COMET_BENCHMARK_WORKERS ?? '3';
  assert.match(configured, /^[1-3]$/, 'COMET_BENCHMARK_WORKERS must be 1, 2 or 3');
  const limit = Number(configured);
  assert.ok(windows.length, 'Supply at least one window');
  const hashes = runtimeIdentity(directory);
  const signature = sha(JSON.stringify(hashes));
  const width = Math.max(1, windows.length >= 600 ? Math.ceil(windows.length / 3) : windows.length);
  const shards = [];
  for (let start = 0; start < windows.length; start += width) {
    shards.push(windows.slice(start, start + width));
  }
  // Limit simultaneous profiles without changing shard boundaries or feeding one
  // worker's warm embedding/translation cache into another shard.
  const runs = [];
  for (let start = 0; start < shards.length; start += limit) {
    const batch = shards.slice(start, start + limit);
    const settled = await Promise.allSettled(batch.map((rows, i) =>
      runShard(rows, directory, start + i, signature, output)));
    const failed = settled.find(task => task.status === 'rejected');
    if (failed) throw failed.reason;
    runs.push(...settled.map(task => task.value));
  }
  assert.deepEqual(runtimeIdentity(directory), hashes, 'Runtime changed during native replay');
  assert.equal(new Set(runs.map(run => run.browserVersion)).size, 1, 'Mixed browser versions');
  return {
    browserVersion: runs[0].browserVersion, runtime_sha256: hashes, assetSignature: signature,
    model_sha256: hashes['vendor/minilm/model_quantized.onnx'],
    strings_encoded: runs.reduce((n, run) => n + run.stringsEncoded, 0),
    secondary_views: runs.reduce((n, run) => n + run.secondaryViews, 0),
    translated_tabs: runs.reduce((n, run) => n + run.translatedTabs, 0),
    verifier: Object.fromEntries(['requested', 'scored', 'windowsRequested', 'windowsScored', 'partialWindows'].map(key =>
      [key, runs.reduce((sum, run) => sum + (run.review?.[key] || 0), 0)])),
    choices: runs.flatMap(run => run.picks), shards: runs.map(({picks, ...metadata}) => metadata),
    window_ids_sha256: sha(windows.map(row => row.id).join('\n') + '\n'),
    input_sha256: sha(JSON.stringify(windows.map(row => row.input))),
  };
}
module.exports = {runPackagedPlanner};
