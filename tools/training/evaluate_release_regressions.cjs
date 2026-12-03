// Re-score independently written regression windows on the current packaged worker.
const assert = require('node:assert/strict');
const {readFileSync, writeFileSync} = require('node:fs');
const {join, resolve} = require('node:path');
const {gzipSync, gunzipSync} = require('node:zlib');
const {loadConfirmationData} = require('./evaluate_confirmation.cjs');
const {prepare, results} = require('./evaluate_independent.cjs');
const {summary} = require('./evaluate_windows.cjs');
const {runPackagedPlanner} = require('./run_packaged_planner.cjs');
const {audit: auditPairCounts} = require('./e5/audit_native.cjs');

async function evaluate(name, output, directory) {
  assert.ok(['multilingual', 'release'].includes(name), 'Choose multilingual or release');
  const source = name === 'multilingual' ? loadConfirmationData() : prepare('release');
  const banks = source.banks || {bank: source.manifest.sha256};
  if (directory === '--audit') {
    const saved = JSON.parse(readFileSync(output));
    const placements = JSON.parse(gunzipSync(readFileSync(output + '.placements.json.gz')));
    assert.deepEqual(placements.map(row => row.id), source.windows.map(row => row.id));
    const choices = placements.map(row => row.groups.map(([tabId, project]) => ({tabId, project})));
    auditPairCounts(saved, source.windows, choices);
    const counted = results(name, source.windows, choices, {}, banks);
    assert.deepEqual(saved.perWindow, counted.perWindow);
    assert.deepEqual(saved.families, counted.families);
    assert.deepEqual(saved.overall, summary(counted.perWindow));
    console.log('Verified placements and Gmail-to-reference counts in', choices.length, 'windows.');
    return;
  }
  const {choices, ...identity} = await runPackagedPlanner(source.windows, directory);
  const report = results(name, source.windows, choices, identity, banks);
  report.overall = summary(report.perWindow);
  report.extensionVersion = JSON.parse(readFileSync(join(directory, 'manifest.json'))).version;
  const placements = source.windows.map(({id}, i) => ({id, groups: choices[i].map(p => [p.tabId, p.project])}));
  writeFileSync(output + '.placements.json.gz', gzipSync(JSON.stringify(placements)));
  writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
  for (const [family, {allPairs, emailToReferencePairs}] of Object.entries(report.families)) {
    console.log(family, allPairs.micro_precision, allPairs.micro_recall,
      emailToReferencePairs.micro_precision, emailToReferencePairs.micro_recall);
  }
}

if (require.main === module) {
  const [, , name, output, directory] = process.argv;
  if (!output) throw Error('Use release|multilingual OUTPUT.json [extension-directory|--audit]');
  const extension = directory === '--audit' ? directory : resolve(directory || join(__dirname, '../..'));
  evaluate(name, resolve(output), extension)
    .catch(error => { console.error(error); process.exitCode = 1; });
}
