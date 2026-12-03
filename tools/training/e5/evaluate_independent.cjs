// Replay the two previously scored independent banks with the frozen guarded E5 worker.
const assert = require('node:assert/strict');
const {writeFileSync} = require('node:fs');
const {resolve} = require('node:path');
const {usingRuntime} = require('../frozen-runtime.cjs');
const {prepare, results} = require('../evaluate_independent.cjs');
const {loadFrozen} = require('../evaluate_confirmation.cjs');
const {runWindows} = require('./native-worker.cjs');

async function evaluate(family, output) {
  assert.ok(['release', 'multilingual'].includes(family));
  const {windows, banks} =
    family === 'release'
      ? prepare('release')
      : await usingRuntime('3.4.2', (directory) => {
          const {manifest, windows} = loadFrozen(directory);
          return {windows, banks: {bank: manifest.sha256}};
        });
  await usingRuntime('guarded-e5', async (directory) => {
    const {choices, ...runtime} = await runWindows(windows, directory, output, 1);
    assert.equal(runtime.assetSignature, '304841e4439095f84a9f57493424ad158507b26c8920e74a0a8e43bce7bfa283');
    const report = results(family, windows, choices, runtime, banks);
    writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
    for (const [name, {allPairs}] of Object.entries(report.families)) {
      console.log(name, allPairs.micro_precision, allPairs.micro_recall);
    }
  });
}

if (require.main === module) {
  const [, , family, output] = process.argv;
  if (!output) throw Error('Use release|multilingual OUTPUT.json');
  evaluate(family, resolve(output)).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
