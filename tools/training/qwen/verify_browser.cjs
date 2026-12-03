const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require(path.resolve('node_modules/playwright'));
(async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'qwen-offline-chromium-'));
  const ext = process.cwd();
  let c;
  try {
    c = await chromium.launchPersistentContext(profile, {
      headless: true,
      channel: 'chromium',
      args: [
        '--disable-background-networking',
        '--load-extension=' + ext,
        '--disable-extensions-except=' + ext
      ]
    });
    await c.setOffline(true);
    const worker = c.serviceWorkers()[0] || (await c.waitForEvent('serviceworker'));
    const result = await worker.evaluate(async () => {
      const docs = [
        'Please compare the simulated radiation therapy dose to our measured absorbed dose in the water phantom.',
        'Monte Carlo transport in a water phantom. Absorbed dose and deposited energy simulation documentation.',
        'Buying lettuce for the picnic. Weekly grocery shopping list.'
      ];
      const before = performance.now();
      const scores = await LocalQwen.scorePairs(docs, [
        [0, 1],
        [0, 2],
        [0, 1]
      ]);
      const first = performance.now();
      const stats = LocalQwen.getStats();
      const cached = await LocalQwen.scorePairs(docs, [
        [0, 2],
        [0, 1]
      ]);
      return {
        scores,
        cached,
        stats,
        after: LocalQwen.getStats(),
        initMs: Math.round(first - before),
        cachedMs: Math.round(performance.now() - first)
      };
    });
    console.log(JSON.stringify(result));
    assert.equal(result.stats.computed, 2);
    assert.ok(result.scores[0] > result.scores[1]);
    assert.deepEqual(result.cached, [result.scores[1], result.scores[0]]);
    assert.equal(result.scores[2], result.scores[0]);
  } finally {
    if (c) await c.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
