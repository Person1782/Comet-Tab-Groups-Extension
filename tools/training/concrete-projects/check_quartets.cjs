// Evaluate evidence for splitting two pairs on fictional training/calibration pages.
const {readFileSync} = require('node:fs');
const {gunzipSync} = require('node:zlib');
const {join} = require('node:path');
const assert = require('node:assert/strict');

const windows = JSON.parse(gunzipSync(readFileSync(join(__dirname, 'quartet-comparisons.json.gz'))));
const results = {};
function scoreAt(scores, a, b) {
  const high = Math.max(a, b), low = Math.min(a, b);
  return scores[high * (high - 1) / 2 + low];
}

for (const {source, docs, truth, scores} of windows) {
  const n = docs.length;
  assert.equal(truth.length, n);
  assert.equal(scores.length, n * (n - 1) / 2);
  const totals = results[source] ??= {windows: 0, sameActivity: 0, distinctActivities: 0,
    previous: {correctSplits: 0, incorrectSplits: 0}, calibrated: {correctSplits: 0, incorrectSplits: 0}};
  totals.windows++;
  const score = (a, b) => scoreAt(scores, a, b);
  for (let i = 3; i < n; i++) for (let j = 2; j < i; j++)
    for (let k = 1; k < j; k++) for (let l = 0; l < k; l++) {
      for (const [a,b,c,d] of [[i,j,k,l], [i,k,j,l], [i,l,j,k]]) {
        if (truth[a] == null || truth[c] == null || truth[a] !== truth[b] || truth[c] !== truth[d]) continue;
        const separate = truth[a] !== truth[c];
        totals[separate ? 'distinctActivities' : 'sameActivity']++;
        const counter = separate ? 'correctSplits' : 'incorrectSplits';
        const inside = Math.min(score(a,b), score(c,d));
        const cross = [score(a,c), score(a,d), score(b,c), score(b,d)];
        const outside = Math.max(...cross);
        const gap = inside - outside;
        if (inside > -1 && outside < 0 && gap > 3 && cross.reduce((sum, x) => sum + x, 0) < -12)
          totals.previous[counter]++;
        if (inside > -3 && outside < -3 && gap > 2) totals.calibrated[counter]++;
      }
    }
}
console.log(JSON.stringify(results, null, 2));
