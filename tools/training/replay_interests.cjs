// Replay only the interest decision against the archived 3.4.5 model output.
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {gunzipSync} = require('node:zlib');
const {reconcile} = require('../../interest-groups');
const {inputs} = require('./e5/evaluate_native.cjs');
const {loadBank} = require('./evaluate_project_cases.cjs');
const {scoreWindow, summary} = require('./evaluate_windows.cjs');

function placements(file) {
  return JSON.parse(gunzipSync(readFileSync(join(__dirname, 'release-345', file))));
}

function compare(name, cases) {
  const rows = cases.map(({window, picks}) => scoreWindow(window, reconcile(window.input, picks)));
  const {tp, fp, fn, exact} = summary(rows);
  const pct = number => (number * 100).toFixed(2) + '%';
  return {set:name, windows:rows.length, precision:pct(tp / (tp + fp)), recall:pct(tp / (tp + fn)), exact};
}

const {fresh, historical, examples} = inputs();
const original = placements('canonical.placements.json.gz');
assert.equal(original.length, fresh.length + historical.length + examples.length);
const rows = [...fresh, ...historical, ...examples].map((window, i) => ({window, picks:original[i]}));
const browsing = rows.slice(0, fresh.length);
const results = [
  compare('General', browsing.filter(row => row.window.family === 'general')),
  compare('Gmail', browsing.filter(row => row.window.family === 'email')),
  compare('Regressions', rows.slice(fresh.length, fresh.length + historical.length)),
  compare('Examples', rows.slice(fresh.length + historical.length))
];
for (const name of ['previous108', 'new48', 'blind48']) {
  const windows = loadBank(name);
  const picks = placements(name + '.json.placements.json.gz');
  assert.equal(windows.length, picks.length);
  results.push(compare(name, windows.map((window, i) => ({window, picks:picks[i]}))));
}
console.table(results);
