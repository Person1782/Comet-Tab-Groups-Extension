const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const {createHash} = require('node:crypto'),
  assert = require('node:assert/strict');
const {chromium} = require('playwright');
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
function identities(dir) {
  const worker = fs.readFileSync(path.join(dir, 'worker.js'), 'utf8');
  const imports = [...worker.match(/importScripts\(([^)]*)\)/)[1].matchAll(/['"]([^'"]+)['"]/g)].map(
    (m) => m[1],
  );
  const assets = [
    'worker.js',
    ...imports,
    'vendor/minilm/model_quantized.onnx',
    'vendor/minilm/vocab.txt',
    'vendor/ort/ort-wasm-simd.wasm',
    'vendor/e5/model.onnx',
    'vendor/e5/tokenizer.json',
  ];
  return Object.fromEntries(assets.map((f) => [f, sha(fs.readFileSync(path.join(dir, f)))]));
}
async function shard(rows, index, from, signature, dir, dest) {
  const artifact = dest + '.shard-' + index + '.json';
  if (fs.existsSync(artifact)) {
    const existing = JSON.parse(fs.readFileSync(artifact));
    assert.equal(existing.signature, signature);
    assert.equal(existing.requestSHA, sha(JSON.stringify(rows.map((w) => w.input))));
    assert.equal(existing.picks.length, rows.length);
    return existing;
  }
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'comet-native-canonical-'));
  let ctx;
  try {
    const executable =
      process.env.TAB_ARCHIVE_BROWSER_EXECUTABLE ||
      (fs.existsSync('/Applications/Comet.app/Contents/MacOS/Comet')
        ? '/Applications/Comet.app/Contents/MacOS/Comet'
        : null);
    ctx = await chromium.launchPersistentContext(profile, {
      ...(executable ? {executablePath: executable} : {channel: 'chromium'}),
      headless: true,
      args: [
        '--disable-extensions-except=' + dir,
        '--load-extension=' + dir,
        '--disable-background-networking',
      ],
    });
    await ctx.setOffline(true);
    const worker = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'));
    const picks = [],
      time = Date.now();
    let views = 0,
      full = 0;
    for (const [i, w] of rows.entries()) {
      const result = await worker.evaluate(async (input) => {
        const texts = ProjectModel.texts(input),
          vectors = await LocalSemantic.embed(texts);
        const selected = texts.e5Texts || [];
        for (const key of selected)
          if (vectors.get(key)?.e5?.length !== 384) throw Error('Missing guarded E5 input');
        return {choices: ProjectModel.plan({...input, vectors}), primary: texts.length, full: selected.length};
      }, w.input);
      picks.push(result.choices);
      views += result.primary;
      full += result.full;
      if (i === 0 || (i + 1) % 50 === 0 || i + 1 === rows.length)
        console.log('shard', index, i + 1, '/', rows.length, 'seconds', Math.round((Date.now() - time) / 1000));
    }
    const out = {
      signature,
      requestSHA: sha(JSON.stringify(rows.map((w) => w.input))),
      index,
      from,
      count: rows.length,
      views,
      full,
      engine: await worker.evaluate(() => navigator.userAgent),
      elapsedMs: Date.now() - time,
      picks,
    };
    fs.writeFileSync(artifact + '.partial', JSON.stringify(out));
    fs.renameSync(artifact + '.partial', artifact);
    return out;
  } finally {
    if (ctx) await ctx.close();
    fs.rmSync(profile, {recursive: true, force: true});
  }
}

// Each start owns a separate fresh MV3 worker. Windows within that shard stay
// sequential so its quantized batching and real text caches follow first-click use.
async function runWindows(windows, directory, output, shardCount = 3) {
  const runtime = identities(directory);
  const signature = sha(JSON.stringify(runtime));
  const width = Math.ceil(windows.length / shardCount);
  const pending = [];
  for (let first = 0; first < windows.length; first += width) {
    const subset = windows.slice(first, first + width);
    pending.push(shard(subset, pending.length, first, signature, directory, output));
  }
  // Give every browser its cleanup time even if another shard fails.
  const completed = await Promise.allSettled(pending);
  const failed = completed.find((part) => part.status === 'rejected');
  if (failed) throw failed.reason;
  const shards = completed.map((part) => part.value);
  assert.equal(new Set(shards.map(({engine}) => engine)).size, 1, 'Browser engine differs across shards');
  assert.deepEqual(identities(directory), runtime, 'Runtime changed during native inference');
  const choices = shards.flatMap((part) => part.picks);
  assert.equal(choices.length, windows.length);
  return {
    choices,
    runtime_sha256: runtime,
    assetSignature: signature,
    shards: shards.map(({picks, ...metadata}) => metadata),
    userAgent: shards[0].engine,
    input_sha256: sha(JSON.stringify(windows.map((w) => w.input))),
    window_ids_sha256: sha(windows.map((w) => w.id).join('\n') + '\n'),
  };
}
module.exports = {runWindows};
