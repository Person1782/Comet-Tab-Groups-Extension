// Replay the sealed independent 108-window check against its original extension assets.
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {gunzipSync} = require('node:zlib');
const {runPackagedPlanner} = require('./run_packaged_planner.cjs');
const {relatedTabCoverage} = require('./evaluate_first_click.cjs');
const {scoreWindow, summary} = require('./evaluate_windows.cjs');
const {results} = require('./evaluate_independent.cjs');
const data = path.join(__dirname, 'data/confirmation-344');
const originalHash = 'cb1ecfaabf0a9e70fc65da285ca04e84ece81d4e08ed91598538fb2d3832bc43';
const requiredAssets = {
  'manifest.json':'8b6c96cfac8f857def3ec7522c7a278281ba556ae99864ba03c99865b36c0152',
  'worker.js':'dff9dcf166459519a538b3414c33c58ff0ff1a80d4bec81c1f7360d9165dfb39',
  'project-model.js':'c7160f5e819c748242805c2e87a3f90f0b13abcbb82742484b3f5ae183431229',
  'vendor/minilm/purpose-boundary.js':'0427f3e33f6fe559e08fee1b9fffcb26c581b3f032e486df0f19185553d3cb14'
};
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function readFrozen() {
  const manifest = JSON.parse(fs.readFileSync(path.join(data, 'freeze.json')));
  const bytes = gunzipSync(fs.readFileSync(path.join(data, 'cases.json.gz')));
  assert.equal(manifest.cases_sha256, originalHash);
  assert.equal(sha(bytes), originalHash);
  for (const [name, hash] of Object.entries(manifest.files)) {
    assert.equal(sha(fs.readFileSync(path.join(data, name))), hash, 'Changed authored material: ' + name);
  }
  return JSON.parse(bytes).map(w => ({...w,
    truth:new Map(w.truth.flatMap((purpose, i) => purpose == null ? [] : [[i + 1, purpose]]))
  }));
}

function scoreFourth(windows, choices, identity) {
  const report = results('blind-fourth', windows, choices, identity, {cases:originalHash});
  report.overall = summary(report.perWindow);
  report.strictMail = summary(windows.map((w, i) =>
    scoreWindow(w, choices[i], (a, b) => w.mail[a - 1] !== w.mail[b - 1])));
  for (const field of ['language', 'usageStyle']) {
    report[field] = {};
    for (const key of new Set(windows.map(w => w[field]))) {
      report[field][key] = summary(report.perWindow.filter((row, i) => windows[i][field] === key));
    }
  }
  report.tabCompanions = {
    all:relatedTabCoverage(windows, choices),
    email:relatedTabCoverage(windows, choices, (w, id) => w.mail[id - 1]),
    emailToOrdinaryTabs:relatedTabCoverage(windows, choices, (w, id) => w.mail[id - 1], (w, id) => !w.mail[id - 1])
  };
  function subset(name, matches) {
    const ids = windows.flatMap((w, i) => matches(w) ? [i] : []);
    const ws = ids.map(i => ({...windows[i], family:name}));
    return results('grouped-' + name, ws, ids.map(i => choices[i]), {}, {}).families[name];
  }
  report.generalAndEmailFamilies = {
    ordinaryWeb:subset('ordinaryWeb', w => w.family === 'web'),
    emailWindows:subset('emailWindows', w => w.family !== 'web'),
    mixedLanguage:subset('mixedLanguage', w => w.language === 'mixed'),
    mixedMatchedAndUnmatched:subset('mixedMatchedAndUnmatched', w => w.family === 'mixed')
  };
  report.unmatched = {};
  windows.forEach((w, i) => {
    const assignments = new Map();
    for (const pick of choices[i]) if (!assignments.has(pick.tabId)) assignments.set(pick.tabId, pick.project);
    for (const tab of w.input.tabs) {
      if (!w.mail[tab.id - 1] || w.truth.has(tab.id)) continue;
      const role = w.roles[tab.id - 1];
      const row = report.unmatched[role] ??= {total:0, grouped:0};
      row.total++;
      if (assignments.has(tab.id) && [...assignments].some(([id, project]) =>
        id !== tab.id && project === assignments.get(tab.id))) row.grouped++;
    }
  });
  return report;
}

async function evaluate(directory, output) {
  for (const [name, expected] of Object.entries(requiredAssets)) {
    assert.equal(sha(fs.readFileSync(path.join(directory, name))), expected, 'Different frozen release asset: ' + name);
  }
  const windows = readFrozen();
  const {choices, ...identity} = await runPackagedPlanner(windows.map(({id, input}) => ({id, input})), directory, output);
  assert.equal(identity.assetSignature, '41bea2f93e8ba2583b7f0954a5dc8c073bd50fc750ed60507de8881223e8d7f3', 'Changed packaged runtime');
  const report = scoreFourth(windows, choices, identity);
  fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
  console.log('All pairs', report.overall.micro_precision, report.overall.micro_recall);
  console.log('Email to web', report.strictMail.micro_precision, report.strictMail.micro_recall);
}
module.exports = {readFrozen, scoreFourth, evaluate};
if (require.main === module) {
  const [directory, output] = process.argv.slice(2);
  if (!directory || !output) throw Error('Provide the frozen extension directory and an output JSON path.');
  evaluate(path.resolve(directory), path.resolve(output)).catch(error => {console.error(error); process.exitCode = 1;});
}
