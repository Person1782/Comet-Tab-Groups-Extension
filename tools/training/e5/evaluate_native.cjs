// Native extension-worker replay. Call from the repository root with the canonical data files.
const fs = require('node:fs'),
  path = require('node:path');
const {createHash} = require('node:crypto'),
  assert = require('node:assert/strict');
const {runWindows} = require('./native-worker.cjs');
const {usingRuntime} = require('../frozen-runtime.cjs');
const training = path.resolve(__dirname, '..');
const {makeWindow, sample, readRows, scoreWindow, summary} = require(
  path.join(training, 'evaluate_windows.cjs'),
);
const {illustrativeWindows, relatedTabCoverage} = require(path.join(training, 'evaluate_first_click.cjs'));

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

function inputs() {
  const docs = new Map(readRows('transfer/documents.jsonl.gz').map((d) => [d.id, d]));
  const fresh = readRows('transfer/versions.jsonl.gz')
    .filter((v) => v.split === 'test')
    .map((v) => makeWindow(v, docs));
  const ordinary = fresh.filter((w) => w.family === 'general'),
    email = fresh.filter((w) => w.family === 'email');
  assert.equal(ordinary.length, 1000);
  assert.equal(email.length, 200);
  const historical = sample();
  assert.equal(
    sha(JSON.stringify(historical.map((w) => w.input))),
    JSON.parse(fs.readFileSync(path.join(training, 'versions-planner-benchmark.json'))).input_sha256,
  );
  const examples = illustrativeWindows();
  assert.equal(historical.length, 96);
  assert.equal(examples.length, 6);
  return {fresh, historical, examples, all: [...fresh, ...historical, ...examples]};
}
async function evaluate(directory, dest) {
  const {fresh, historical, examples, all} = inputs();
  const inputSHA = sha(JSON.stringify(all.map((w) => w.input)));
  assert.equal(
    inputSHA,
    '6bb783c65aed8014cd3c113b1d45afb94ec2d60d1c943508c5efbb6a53e66759',
    'Canonical first-click input drift',
  );
  const {
    choices,
    runtime_sha256: hashes,
    assetSignature: signature,
    shards,
    userAgent,
  } = await runWindows(all, directory, dest);
  assert.equal(signature, '304841e4439095f84a9f57493424ad158507b26c8920e74a0a8e43bce7bfa283');
  const rows = all.map((w, i) => scoreWindow(w, choices[i]));
  const measures = {};
  function summarize(name, indices) {
    const selected = indices.map((i) => all[i]),
      picks = indices.map((i) => choices[i]);
    measures[name] = {
      windows: indices.length,
      ...summary(indices.map((i) => rows[i])),
      coverage: relatedTabCoverage(selected, picks),
    };
  }
  const ids = all.map((_, i) => i),
    freshIds = ids.slice(0, fresh.length),
    gmailIds = freshIds.filter((i) => all[i].family === 'email');
  summarize(
    'general',
    freshIds.filter((i) => all[i].family === 'general'),
  );
  summarize('emailWindows', gmailIds);
  summarize('previouslyReported96', ids.slice(fresh.length, fresh.length + historical.length));
  summarize('examples', ids.slice(-examples.length));
  const mail = (w, id) => w.types[id - 1] === 'email',
    ref = (w, id) => !['email', 'mailbox'].includes(w.types[id - 1]);
  measures.emailToReference = {
    windows: gmailIds.length,
    ...summary(
      gmailIds.map((i) =>
        scoreWindow(
          all[i],
          choices[i],
          (a, b) => (mail(all[i], a) && ref(all[i], b)) || (mail(all[i], b) && ref(all[i], a)),
        ),
      ),
    ),
  };
  const gmail = gmailIds.map((i) => all[i]),
    gmailPicks = gmailIds.map((i) => choices[i]);
  const coverage = relatedTabCoverage(fresh, choices.slice(0, fresh.length));
  const emailCoverage = relatedTabCoverage(gmail, gmailPicks, mail, ref);
  const byActivity = Object.fromEntries(
    [...new Set(fresh.map((w) => w.state))].map((key) => {
      const picked = freshIds.filter((i) => fresh[i].state === key);
      return [key, {windows: picked.length, ...summary(picked.map((i) => rows[i]))}];
    }),
  );
  let mailboxes = 0,
    mailboxesGrouped = 0;
  for (const [i, w] of fresh.entries())
    for (const [idx, type] of w.types.entries())
      if (type === 'mailbox') {
        mailboxes++;
        mailboxesGrouped += Number(choices[i].some((p) => p.tabId === idx + 1));
      }
  const exampleChecks = examples.map((w, i) => ({
    ...rows[all.length - examples.length + i],
    placements: choices[all.length - examples.length + i].map((x) => [
      w.input.tabs[x.tabId - 1].title,
      x.project,
    ]),
  }));
  const datasets = [
    'data/transfer/documents.jsonl.gz',
    'data/transfer/versions.jsonl.gz',
    'data/transfer/handwritten.json',
    'first-click-examples.json',
    'data/versions.jsonl.gz',
    'data/documents.jsonl.gz',
  ];
  const report = {
    method: 'canonical-guarded-e5-native-first-click-v1',
    split: 'test',
    mode: 'Three cold, disposable Comet profiles; windows empty of native groups; unmodified local worker; actual 768-entry LRU caches per shard.',
    stageManifest: JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'))).version,
    assetSignature: signature,
    runtime_sha256: hashes,
    input_sha256: inputSHA,
    window_ids_sha256: sha(all.map((w) => w.id).join('\n') + '\n'),
    dataset_sha256: Object.fromEntries(datasets.map((f) => [f, sha(fs.readFileSync(path.join(training, f)))])),
    userAgent,
    shards,
    measures,
    coverage,
    emailCoverage,
    byActivity,
    mailboxes,
    mailboxesGrouped,
    exampleChecks,
    perWindow: rows,
  };
  report.allPairTargetsMet = Object.values(measures).every(
    (m) => m.micro_precision >= 0.9 && m.micro_recall >= 0.9,
  );
  fs.writeFileSync(dest + '.partial', JSON.stringify(report, null, 2) + '\n');
  fs.renameSync(dest + '.partial', dest);
  for (const [key, v] of Object.entries(measures)) console.log(key, v.micro_precision, v.micro_recall);
}
module.exports = {inputs, evaluate};
if (require.main === module) {
  const [, , output, directory] = process.argv;
  if (!output) throw Error('Use OUTPUT.json [frozen-E5-extension-directory]');
  const run = (dir) => evaluate(dir, path.resolve(output));
  (directory ? run(path.resolve(directory)) : usingRuntime('guarded-e5', run)).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
