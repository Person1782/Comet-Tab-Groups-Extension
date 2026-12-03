// One optional verifier owned by the worker. No network endpoint or model is opened at registration.
globalThis.LocalQwenVerifier = (() => {
  const instruction =
    'Retrieve a page used for the same concrete work or activity as this tab. Different goals within the same subject are separate.';
  const system =
    '<|im_start|>system\nJudge whether the Document meets the requirements based on the Query and the Instruct provided. Note that the answer can only be "yes" or "no".<|im_end|>\n<|im_start|>user\n<Instruct>: ';
  const end = '<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n';
  const limit = 512,
    maxPrefix = 384,
    maxReferences = 8;
  const clean = (s, max) =>
    typeof s === 'string'
      ? s
          .slice(0, max)
          .replace(/<\|[^|<>]{1,64}\|>/g, ' ')
          .trim()
      : '';
  function prepare(tokenizer, query, references) {
    let text = clean(query, 1600);
    const tokenIds = (s) => tokenizer.encode(s).ids;
    if (!text || !Array.isArray(references) || !references.length || references.length > maxReferences)
      return null;
    const refs = references.map((s) => clean(s, 3200));
    if (refs.some((s) => !s)) return null;
    const header = () => system + instruction + '\n\n<Query>: ' + text + '\n\n<Document>:';
    let prefix = tokenIds(header());
    while (prefix.length > maxPrefix && text.length) {
      text = text.slice(0, Math.floor(text.length * 0.75));
      prefix = tokenIds(header());
    }
    const suffix = tokenIds(end);
    const tails = refs.map((ref) => {
      const full = tokenIds(header() + ' ' + ref + end);
      if (!prefix.every((v, i) => full[i] === v)) throw Error('Tokenizer prefix mismatch');
      const ids = full.length <= limit ? full : full.slice(0, limit - suffix.length).concat(suffix);
      return ids.slice(prefix.length);
    });
    return { prefix, tails };
  }
  function create({ ort, asset, loadTokenizer, loadWeights, gpu = () => navigator.gpu }) {
    let session,
      tokenizer,
      pastNames,
      cache,
      busy = false;
    function dispose(tensors) {
      for (const t of new Set(tensors.filter(Boolean))) t.dispose?.();
    }
    function dropCache() {
      if (cache) dispose(Object.values(cache.tensors));
      cache = undefined;
    }
    async function close() {
      dropCache();
      if (session) await session.release();
      session = undefined;
      tokenizer = undefined;
    }
    async function gpuReady() {
      const adapter = await gpu()?.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter || adapter.info?.isFallbackAdapter || adapter.isFallbackAdapter) return false;
      if (
        adapter.limits.maxBufferSize < 256 * 1024 ** 2 ||
        adapter.limits.maxStorageBufferBindingSize < 128 * 1024 ** 2
      )
        return false;
      return adapter;
    }
    async function init() {
      if (session) return true;
      const adapter = await gpuReady();
      if (!adapter) return false;
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.wasmPaths = { wasm: asset('ort-wasm-simd-threaded.asyncify.wasm') };
      ort.env.wasm.proxy = false;
      ort.env.logLevel = 'warning';
      const config = fetch(asset('tokenizer.json')).then((r) => {
        if (!r.ok) throw Error('Local tokenizer unavailable');
        return r.json();
      });
      const weights = loadWeights();
      const [vocab, model] = await Promise.all([config, weights]);
      tokenizer = loadTokenizer(vocab);
      session = await ort.InferenceSession.create(model, {
        executionProviders: ['webgpu'],
        graphOptimizationLevel: 'all'
      });
      pastNames = session.inputNames.filter((k) => k.startsWith('past_key_values.'));
      if (
        pastNames.length !== 56 ||
        pastNames.some((k) => !session.outputNames.includes(k.replace('past_key_values', 'present')))
      )
        throw Error('Mismatched model signature');
      return true;
    }
    function makeFeeds(rows, prefixTensors, offset) {
      const count = rows.length,
        width = Math.max(...rows.map((r) => r.length));
      const temp = [];
      const ids = new BigInt64Array(count * width),
        positions = new BigInt64Array(ids.length);
      const stride = offset + width,
        mask = new BigInt64Array(count * stride).fill(1n);
      for (let i = 0; i < count; i++) {
        const delay = width - rows[i].length;
        for (let j = 0; j < rows[i].length; j++) {
          ids[i * width + delay + j] = BigInt(rows[i][j]);
          positions[i * width + delay + j] = BigInt(offset + j);
        }
        mask.fill(0n, i * stride + offset, i * stride + offset + delay);
      }
      const add = (type, data, shape) => {
        const t = new ort.Tensor(type, data, shape);
        temp.push(t);
        return t;
      };
      const feeds = {
        input_ids: add('int64', ids, [count, width]),
        position_ids: add('int64', positions, [count, width]),
        attention_mask: add('int64', mask, [count, stride])
      };
      for (const k of pastNames) {
        if (!offset) {
          feeds[k] = add('float32', new Float32Array(0), [1, 8, 0, 128]);
          continue;
        }
        if (count === 1) {
          feeds[k] = prefixTensors[k];
          continue;
        }
        const src = prefixTensors[k].data,
          repeat = new Float32Array(src.length * count);
        for (let i = 0; i < count; i++) repeat.set(src, i * src.length);
        feeds[k] = add('float32', repeat, [count, 8, offset, 128]);
      }
      return { feeds, temp };
    }
    async function run(rows, cache, offset, fetches) {
      const { feeds, temp } = makeFeeds(rows, cache, offset);
      try {
        return await session.run(feeds, fetches);
      } finally {
        dispose(temp);
      }
    }
    async function score(query, refs, { batchSize = 2 } = {}) {
      if (busy) return { status: 'fallback', why: 'busy' };
      if (
        !clean(query, 1600) ||
        !Array.isArray(refs) ||
        !refs.length ||
        refs.length > maxReferences ||
        refs.some((x) => !clean(x, 3200))
      )
        return { status: 'fallback', why: 'unsupported-input' };
      busy = true;
      try {
        if (!(await init())) return { status: 'fallback', why: 'gpu-unavailable' };
        const { prefix, tails } = prepare(tokenizer, query, refs);
        const same = Boolean(
          cache && cache.ids.length === prefix.length && cache.ids.every((x, i) => x === prefix[i])
        );
        if (!same) {
          dropCache();
          const outputs = await run([prefix], null, 0, session.outputNames);
          const kv = {};
          for (const k of pastNames) kv[k] = outputs[k.replace('past_key_values', 'present')];
          outputs.matches.dispose();
          cache = { ids: prefix, tensors: kv };
        }
        const maximumCopies = Math.max(
          1,
          Math.floor((96 * 1024 ** 2) / (pastNames.length * 8 * prefix.length * 128 * 4))
        );
        const width = Math.min(4, maximumCopies, Math.max(1, Math.floor(batchSize) || 1));
        const order = tails.map((r, i) => i).sort((a, b) => tails[a].length - tails[b].length),
          scores = new Array(tails.length);
        for (let ix = 0; ix < order.length; ix += width) {
          const rows = order.slice(ix, ix + width);
          const output = await run(
            rows.map((i) => tails[i]),
            cache.tensors,
            prefix.length,
            ['matches']
          );
          try {
            if (output.matches.data.length !== rows.length) throw Error('Unexpected output');
            rows.forEach((id, k) => {
              const v = output.matches.data[k];
              if (!Number.isFinite(v)) throw Error('Invalid output');
              scores[id] = v;
            });
          } finally {
            output.matches.dispose();
          }
        }
        return { status: 'ok', scores };
      } catch {
        await close().catch(() => {});
        return { status: 'fallback', why: 'model-unavailable' };
      } finally {
        busy = false;
      }
    }
    return Object.freeze({ score, close });
  }
  return Object.freeze({ create, prepare });
})();
