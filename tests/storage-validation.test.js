const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness } = require('./chrome-harness');

for (const key of ['savedTabGroups', 'savedTabCollections', 'tabGroupSnapshots', 'activeCollectionGroups']) {
  test(`a stored null ${key} is reported and preserved instead of erased as missing data`, async () => {
    const storage = { [key]: null };
    const harness = await createHarness({ storage }).start();
    const response = await harness.command('getState');
    assert.equal(response.ok, false);
    assert.match(response.error, /invalid.*unchanged/);
    assert.deepEqual(harness.local, storage);
    assert.equal(harness.calls.some((call) => call.name === 'storage.local.set'), false);
  });
}
