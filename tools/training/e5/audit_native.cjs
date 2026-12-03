// Count pairs from expected/observed cluster intersections, independently of scoreWindow.
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {gunzipSync} = require('node:zlib');
const {inputs} = require('./evaluate_native.cjs');

const combinations = (count) => (count * (count - 1)) / 2;
const count = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
const pairTotal = (counts) => [...counts.values()].reduce((sum, n) => sum + combinations(n), 0);
const sha = (value) => createHash('sha256').update(value).digest('hex');

function audit(report, windows, choices) {
  assert.equal(report.input_sha256, sha(JSON.stringify(windows.map((w) => w.input))));
  assert.equal(choices.length, windows.length);
  assert.equal(report.perWindow.length, windows.length);
  windows.forEach((window, index) => {
    const assignments = new Map();
    for (const proposal of choices[index]) {
      if (!assignments.has(proposal.tabId)) assignments.set(proposal.tabId, proposal.project);
    }
    const expected = new Map();
    const observed = new Map();
    const overlaps = new Map();
    for (const {id} of window.input.tabs) {
      if (window.truth.has(id)) count(expected, window.truth.get(id));
      if (assignments.has(id)) count(observed, assignments.get(id));
      if (window.truth.has(id) && assignments.has(id)) {
        count(overlaps, JSON.stringify([assignments.get(id), window.truth.get(id)]));
      }
    }
    const tp = pairTotal(overlaps);
    const fp = pairTotal(observed) - tp;
    const fn = pairTotal(expected) - tp;
    const tn = combinations(window.input.tabs.length) - tp - fp - fn;
    const row = report.perWindow[index];
    assert.deepEqual([tp, fp, fn, tn], [row.tp, row.fp, row.fn, row.tn], window.id);
  });
  return windows.length;
}

module.exports = {audit};
if (require.main === module) {
  const reportFile = process.argv[2] || join(__dirname, 'canonical-results.json');
  const report = JSON.parse(readFileSync(reportFile));
  const compact = process.argv[3] || (!process.argv[2] && join(__dirname, 'canonical-placements.json.gz'));
  const choices = compact
    ? JSON.parse(gunzipSync(readFileSync(compact)))
    : report.shards.flatMap(({index}) => JSON.parse(readFileSync(reportFile + '.shard-' + index + '.json')).picks);
  console.log('First-click windows verified:', audit(report, inputs().all, choices));
}
