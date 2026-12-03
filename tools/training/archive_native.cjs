// Publish exact placements and independently re-count the original 1,302 test windows.
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const {join, resolve} = require('node:path');
const {gzipSync} = require('node:zlib');
const {inputs} = require('./e5/evaluate_native.cjs');
const {audit} = require('./e5/audit_native.cjs');
const {relatedTabCoverage} = require('./evaluate_first_click.cjs');
const {scoreWindow, summary} = require('./evaluate_windows.cjs');
const sha = value => createHash('sha256').update(value).digest('hex');

function archive(source, destination) {
  const bytes = fs.readFileSync(source);
  const report = JSON.parse(bytes);
  assert.equal(report.input_sha256, '6bb783c65aed8014cd3c113b1d45afb94ec2d60d1c943508c5efbb6a53e66759');
  assert.equal(report.assetSignature, sha(JSON.stringify(report.runtime_sha256)));
  assert.ok(report.runtime_sha256['local-translation.js'] && report.runtime_sha256['vendor/bergamot/engine.wasm']);
  const {all} = inputs();
  const picks = [];
  for (const [index, shard] of report.shards.entries()) {
    assert.equal(shard.index, index);
    assert.equal(shard.windows, 434);
    const saved = JSON.parse(fs.readFileSync(source + '.shard-' + index + '.json'));
    const {picks: placements, ...info} = saved;
    assert.deepEqual(info, shard);
    assert.equal(shard.assetSignature, report.assetSignature);
    assert.equal(sha(JSON.stringify(placements)), shard.placements_sha256);
    const windows = all.slice(picks.length, picks.length + shard.windows);
    assert.equal(sha(JSON.stringify(windows.map(w => w.input))), shard.input_sha256);
    picks.push(...placements);
  }
  assert.equal(picks.length, 1302);
  const verified = audit(report, all, picks);
  const cleanBytes = Buffer.from(JSON.stringify(picks));
  const placements = gzipSync(cleanBytes, {level: 9, mtime: 0});
  const byFamily = {};
  all.forEach((window, i) => {
    const label = i >= 1296 ? 'examples' : i >= 1200 ? 'historical96' : window.family;
    (byFamily[label] ??= []).push(i);
  });
  const families = {};
  for (const [name, indices] of Object.entries(byFamily)) {
    const windows = indices.map(i => all[i]);
    const choices = indices.map(i => picks[i]);
    const rows = windows.map((w, i) => scoreWindow(w, choices[i]));
    families[name] = {windows: rows.length, ...summary(rows), coverage: relatedTabCoverage(windows, choices)};
  }
  const receipt = {
    auditedWindows: verified, report_sha256: sha(bytes), assetSignature: report.assetSignature,
    placements_sha256: sha(cleanBytes), placements_gzip_sha256: sha(placements), families,
  };
  fs.mkdirSync(destination, {recursive: true});
  fs.writeFileSync(join(destination, 'results.json'), bytes);
  fs.writeFileSync(join(destination, 'placements.json.gz'), placements);
  fs.writeFileSync(join(destination, 'audit.json'), JSON.stringify(receipt, null, 2) + '\n');
  console.log('Verified windows:', verified, 'report SHA-256:', receipt.report_sha256);
}

if (require.main === module) {
  const [, , source, destination] = process.argv;
  if (!source || !destination) throw Error('Use REPORT.json OUTPUT_DIRECTORY');
  archive(resolve(source), resolve(destination));
}
