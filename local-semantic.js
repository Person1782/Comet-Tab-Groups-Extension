// Sentence embeddings for the project sorter. Model and runtime assets are part
// of the extension, and tab text is used only as input to the local WASM model.
globalThis.LocalSemantic = (() => {
  const cache = new Map();
  const cacheLimit = 768;
  const batchSize = 8;
  const tokenLimit = 80;
  let initialized;

  async function load() {
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;
    ort.env.wasm.simd = true;
    ort.env.wasm.wasmPaths = chrome.runtime.getURL('vendor/ort/');
    const [weights, words] = await Promise.all([
      fetch(chrome.runtime.getURL('vendor/minilm/model_quantized.onnx')),
      fetch(chrome.runtime.getURL('vendor/minilm/vocab.txt'))
    ]);
    if (!weights.ok || !words.ok) throw new Error('Could not read the bundled project model.');
    const vocabulary = new Map((await words.text()).trimEnd().split(/\r?\n/).map((word, id) => [word, id]));
    const session = await ort.InferenceSession.create(new Uint8Array(await weights.arrayBuffer()), {
      executionProviders: ['wasm']
    });
    return { session, vocabulary };
  }

  // BERT uncased basic tokenization followed by longest-match WordPiece.
  function tokenize(text, vocabulary) {
    const normalized = text.slice(0, 2000).replace(/\s+/gu, ' ')
      .replace(/[\u0000\ufffd\p{Cc}\p{Cf}]/gu, '').toLowerCase()
      .normalize('NFD').replace(/\p{Mn}/gu, '')
      .replace(/(\p{Script=Han}|\p{P}|[!-/:-@\[-`{-~])/gu, ' $1 ');
    const tokens = [101]; // [CLS]
    for (const word of normalized.trim().split(/\s+/u)) {
      if (!word) continue;
      const characters = Array.from(word);
      const pieces = [];
      let start = 0;
      while (start < characters.length && characters.length <= 100) {
        let end = characters.length;
        let id;
        while (end > start) {
          const piece = (start ? '##' : '') + characters.slice(start, end).join('');
          id = vocabulary.get(piece);
          if (id !== undefined) break;
          end--;
        }
        if (id === undefined) break;
        pieces.push(id);
        start = end;
      }
      tokens.push(...(start === characters.length ? pieces : [100])); // [UNK]
      if (tokens.length >= tokenLimit - 1) {
        tokens.length = tokenLimit - 1;
        break;
      }
    }
    tokens.push(102); // [SEP]
    return tokens;
  }

  async function infer(texts, { session, vocabulary }) {
    const encoded = texts.map((text) => tokenize(text, vocabulary));
    const width = Math.max(...encoded.map((ids) => ids.length));
    const shape = [texts.length, width];
    const ids = new BigInt64Array(texts.length * width);
    const mask = new BigInt64Array(ids.length);
    for (let row = 0; row < encoded.length; row++) {
      ids.set(encoded[row].map(BigInt), row * width);
      mask.fill(1n, row * width, row * width + encoded[row].length);
    }
    const feeds = {
      input_ids: new ort.Tensor('int64', ids, shape),
      attention_mask: new ort.Tensor('int64', mask, shape),
      token_type_ids: new ort.Tensor('int64', new BigInt64Array(ids.length), shape)
    };
    const output = await session.run(feeds);
    function pool(tensor, tokens, row) {
      const dimensions = tensor.dims[2], embedding = new Float32Array(dimensions);
      for (let token = 0; token < tokens.length; token++) {
        const offset = (row * width + token) * dimensions;
        for (let i = 0; i < dimensions; i++) embedding[i] += tensor.data[offset + i];
      }
      const norm = Math.hypot(...embedding) || 1;
      for (let i = 0; i < dimensions; i++) embedding[i] /= norm;
      return embedding;
    }
    return encoded.map((tokens,row) => {
      const embedding = pool(output.last_hidden_state,tokens,row);
      if (output['foundation/last_hidden_state']) embedding.foundation = pool(output['foundation/last_hidden_state'],tokens,row);
      return embedding;
    });
  }

  async function embed(texts, {onBatch} = {}) {
    const result = new Map();
    const missing = [];
    for (const text of new Set(texts)) {
      if (typeof text !== 'string' || !text.trim()) continue;
      if (cache.has(text)) {
        const cached = cache.get(text);
        cache.delete(text);
        cache.set(text, cached);
        result.set(text, cached);
      } else {
        missing.push(text);
      }
    }
    if (!missing.length) return result;
    await onBatch?.(0, missing.length);
    initialized ??= load().catch((error) => { initialized = undefined; throw error; });
    const model = await initialized;
    for (let i = 0; i < missing.length; i += batchSize) {
      const batch = missing.slice(i, i + batchSize);
      const vectors = await infer(batch, model);
      for (const [index, text] of batch.entries()) {
        cache.set(text, vectors[index]);
        result.set(text, vectors[index]);
        if (cache.size > cacheLimit) cache.delete(cache.keys().next().value);
      }
      if (onBatch) await onBatch(i + batch.length, missing.length);
    }
    return result;
  }

  return Object.freeze({ embed });
})();
