// Local multilingual evidence for tab grouping. All assets are packaged with the extension.
(() => {
  const base = globalThis.LocalSemantic;
  const cache = new Map();
  const limit = 768;
  let engine;
  let queue = Promise.resolve();
  let retryAfter = 0;

  async function load() {
    const asset = (name) => chrome.runtime.getURL('vendor/e5/' + name);
    const names = ['model-part1.bin', 'model-part2.bin', 'tokenizer.json'];
    const [first, second, vocabulary] = await Promise.all(names.map(name => fetch(asset(name))));
    if (!first.ok || !second.ok || !vocabulary.ok) throw new Error('Could not read the bundled multilingual model.');
    const [a, b, pieces] = await Promise.all([first.arrayBuffer(), second.arrayBuffer(), vocabulary.json()]);
    const weights = new Uint8Array(a.byteLength + b.byteLength);
    weights.set(new Uint8Array(a));
    weights.set(new Uint8Array(b), a.byteLength);
    const tokenizer = new HFTokenizer.Tokenizer(pieces, {});
    const session = await ort.InferenceSession.create(weights, {executionProviders: ['wasm']});
    return {session, tokenizer};
  }

  async function encode(texts, {session, tokenizer}) {
    const tokens = texts.map(text => {
      const ids = tokenizer.encode('query: ' + text).ids;
      return ids.length <= 96 ? ids : [...ids.slice(0, 95), ids.at(-1)];
    });
    const width = Math.max(...tokens.map(ids => ids.length)), shape = [texts.length, width];
    const ids = new BigInt64Array(texts.length * width).fill(1n);
    const mask = new BigInt64Array(ids.length);
    for (const [row, line] of tokens.entries()) {
      ids.set(line.map(BigInt), row * width);
      mask.fill(1n, row * width, row * width + line.length);
    }
    const feeds = {
      input_ids: new ort.Tensor('int64', ids, shape),
      attention_mask: new ort.Tensor('int64', mask, shape),
      token_type_ids: new ort.Tensor('int64', new BigInt64Array(ids.length), shape)
    };
    let outputs;
    try {
      outputs = await session.run(feeds);
      const y = outputs.last_hidden_state;
      const dimensions = y.dims[2];
      return tokens.map((line,row) => {
        const vector = new Float32Array(dimensions);
        for (let j = 0; j < line.length; j++) {
          const start = (row * width + j) * dimensions;
          for (let k = 0; k < dimensions; k++) vector[k] += y.data[start + k] / line.length;
        }
        const norm = Math.hypot(...vector) || 1;
        for (let k = 0; k < dimensions; k++) vector[k] /= norm;
        return vector;
      });
    } finally {
      for (const tensor of Object.values(feeds)) tensor.dispose?.();
      if (outputs) for (const tensor of Object.values(outputs)) tensor.dispose?.();
    }
  }

  async function attach(map, keys, onBatch) {
    const result = new Map();
    const missing = [];
    for (const key of new Set(keys)) {
      if (!map.has(key)) continue;
      if (!cache.has(key)) { missing.push(key); continue; }
      const value = cache.get(key);
      cache.delete(key);
      cache.set(key, value);
      result.set(key, value);
    }
    if (missing.length) {
      await onBatch?.(0, missing.length);
      engine ??= load().catch(error => { engine = undefined; throw error; });
      const model = await engine;
      for (let offset = 0; offset < missing.length; offset += 8) {
        const batch = missing.slice(offset, offset + 8);
        const vectors = await encode(batch, model);
        for (const [i, key] of batch.entries()) {
          cache.set(key, vectors[i]);
          result.set(key, vectors[i]);
          if (cache.size > limit) cache.delete(cache.keys().next().value);
        }
        await onBatch?.(offset + batch.length, missing.length);
      }
    }
    for (const [key, e5] of result) {
      // The primary cache is shared with other text views. Preserve its entry
      // so a string later used only as a group label cannot inherit E5 data.
      const original = map.get(key);
      const adapted = original.slice();
      if (original.foundation) adapted.foundation = original.foundation;
      adapted.e5 = e5;
      map.set(key, adapted);
    }
    return map;
  }

  globalThis.LocalSemantic = Object.freeze({
    async embed(texts, {e5Texts = texts.e5Texts || [], onBatch, onSecondaryBatch} = {}) {
      const vectors = await base.embed(texts, {onBatch});
      if (!e5Texts.length && !(e5Texts instanceof Set && e5Texts.size)) return vectors;
      // A secondary model failure must leave the primary planner usable for
      // every tab in this pass. A later click can retry local initialization.
      const finished = queue.then(async () => {
        if (Date.now() < retryAfter) return vectors;
        try {
          return await attach(new Map(vectors), e5Texts, onSecondaryBatch);
        } catch {
          retryAfter = Date.now() + 30_000;
          const previous = engine;
          engine = undefined;
          if (previous) {
            try { await (await previous).session.release(); } catch { /* Failure already handled. */ }
          }
          return vectors;
        }
      });
      queue = finished.then(() => {}, () => {});
      return finished;
    }
  });
})();
