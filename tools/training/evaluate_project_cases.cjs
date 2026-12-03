// Run one packaged planner pass per window. Only browser-visible inputs go to the worker.
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {gunzipSync, gzipSync} = require('node:zlib');
const {readFrozen} = require('./evaluate_fourth.cjs');
const {audit: auditPairCounts} = require('./e5/audit_native.cjs');
const {results} = require('./evaluate_independent.cjs');
const {scoreWindow, summary} = require('./evaluate_windows.cjs');
const {runPackagedPlanner} = require('./run_packaged_planner.cjs');

function loadBank(name) {
  if (name === 'previous108') return readFrozen();
  const banks = {
    new48: ['confirmation-345', '93f5bb2e22e5c9c2a6a1779b8e6940e20c75b65bba4b202ed216d56de4afd50c'],
    blind48: ['confirmation-blind-345', '243e6c38abdf4fad5495d20148efb5bf9b946d516a0130eefca71c3858906c6a']
  };
  assert.ok(Object.hasOwn(banks, name), 'Choose previous108, new48 or blind48.');
  const [folder, expected] = banks[name];
  const bytes = gunzipSync(fs.readFileSync(path.join(__dirname, 'data', folder, 'cases.json.gz')));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), expected);
  return JSON.parse(bytes).map(w => ({...w, truth: new Map(
    w.truth.flatMap((label, i) => label === null ? [] : [[w.input.tabs[i].id, label]]))}));
}

function measure(name, windows, choices, identity) {
  assert.equal(choices.length, windows.length);
  const report = results(name, windows, choices, identity, {});
  const emailPairs = windows.map((w, i) => scoreWindow(w, choices[i],
    (a, b) => w.mail[a - 1] !== w.mail[b - 1]));
  report.overall = summary(report.perWindow);
  report.strictMail = summary(emailPairs);
  report.exactWindows = report.perWindow.filter(w => w.fp === 0 && w.fn === 0).length;
  let unmatched = 0, grouped = 0;
  for (const [i, w] of windows.entries()) {
    const assignments = new Map(choices[i].map(pick => [pick.tabId, pick.project]));
    assert.equal(assignments.size, choices[i].length, 'Each tab must have one placement: ' + w.id);
    assert.ok([...assignments].every(([id, label]) => w.input.tabs.some(t => t.id === id) &&
      typeof label === 'string' && label.trim()), 'Unexpected placement in ' + w.id);
    for (const {id} of w.input.tabs) {
      if (!w.mail[id - 1] || w.truth.has(id)) continue;
      unmatched++;
      if (assignments.has(id) && [...assignments].some(([other, name]) =>
        other !== id && name === assignments.get(id))) grouped++;
    }
  }
  report.unmatchedEmails = {grouped, total: unmatched};
  return report;
}

function audit(name, output) {
  const windows = loadBank(name);
  const saved = JSON.parse(fs.readFileSync(output));
  const choices = JSON.parse(gunzipSync(fs.readFileSync(output + '.placements.json.gz')));
  const hash = createHash('sha256').update(JSON.stringify(windows.map(w => w.input))).digest('hex');
  assert.equal(hash, saved.input_sha256, 'Window inputs changed');
  // Independently count within-group links from the intersection of each
  // predicted and expected group, in addition to replaying the pair scorer.
  auditPairCounts(saved, windows, choices);
  const recount = measure(name, windows, choices, {});
  for (const field of ['overall', 'strictMail', 'exactWindows', 'unmatchedEmails', 'perWindow']) {
    assert.deepEqual(recount[field], saved[field], 'Placements differ from report: ' + field);
  }
  console.log('Verified all placements across', windows.length, 'windows.');
}

async function evaluate(name, directory, output) {
  const windows = loadBank(name);
  const {choices, ...identity} = await runPackagedPlanner(windows.map(({id, input}) => ({id, input})), directory, output);
  const report = measure(name, windows, choices, identity);
  fs.writeFileSync(output + '.placements.json.gz', gzipSync(JSON.stringify(choices)));
  fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
  console.log(name, 'precision/recall', report.overall.micro_precision, report.overall.micro_recall,
    'email-to-page', report.strictMail.micro_precision, report.strictMail.micro_recall, 'exact windows', report.exactWindows);
}

module.exports = {loadBank, measure};
if (require.main === module) {
  const [name, directory, output] = process.argv.slice(2);
  if (!output) throw Error('Supply previous108|new48|blind48, extension directory or --audit, and output JSON path.');
  if (directory === '--audit') audit(name, path.resolve(output));
  else evaluate(name, path.resolve(directory), path.resolve(output)).catch(error => {console.error(error); process.exitCode = 1;});
}
