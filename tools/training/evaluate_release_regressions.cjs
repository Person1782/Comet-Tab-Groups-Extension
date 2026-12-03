// Re-score independently written regression windows on the current packaged worker.
const assert = require('node:assert/strict');
const {readFileSync, writeFileSync} = require('node:fs');
const {join, resolve} = require('node:path');
const {gzipSync} = require('node:zlib');
const {loadConfirmationData} = require('./evaluate_confirmation.cjs');
const {prepare, results} = require('./evaluate_independent.cjs');
const {summary} = require('./evaluate_windows.cjs');
const {runPackagedPlanner} = require('./run_packaged_planner.cjs');

async function evaluate(name, output, directory) {
  assert.ok(['multilingual', 'release'].includes(name), 'Choose multilingual or release');
  const source = name === 'multilingual' ? loadConfirmationData() : prepare('release');
  const {choices, ...identity} = await runPackagedPlanner(source.windows, directory);
  const banks = source.banks || {bank: source.manifest.sha256};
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
  if (!output) throw Error('Use release|multilingual OUTPUT.json [extension-directory]');
  evaluate(name, resolve(output), directory ? resolve(directory) : resolve(__dirname, '../..'))
    .catch(error => { console.error(error); process.exitCode = 1; });
}
