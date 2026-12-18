/* Normalize readable excerpts for the local English MiniLM. All resources are packaged. */
globalThis.LocalTabLanguage = (() => {
  const functionWords = [
    /\b(?:the|and|with|their|these|that|for|what|from|this|which|have|will|our|are|you|its|of|how)\b/gi,
    /\b(?:el|los|las|una|unos|unas|que|por|para|con|del|como|cuando|estos|esta|sus|pero|hay|entre|porque|cómo|cuáles|más|qué|sobre)\b/giu,
    /\b(?:les|des|du|une|est|sont|avec|sur|pour|aux|cette|ces|dans|nous|vous|leur|leurs|quand|quels|comment|mais|par|au|quelle|quelles|aussi|tout)\b/giu,
    /\b(?:os|um|uma|uns|umas|dos|das|aos|não|nosso|nossa|com|pelo|pela|pelos|pelas|essa|esse|esses|também|quando|qual|quais|porque|sobre|para)\b/giu
  ];
  const languageCodes = ['en', 'es', 'fr', 'pt'];
  async function sourceLanguage(text) {
    if (text.length < 10) return null;
    let reported;
    try { reported = await chrome.i18n.detectLanguage(text); } catch { /* Use the word counts below. */ }
    const best = reported?.languages?.[0];
    if (best?.language && !['un','und'].includes(best.language) && best.percentage >= 65 &&
        (reported.isReliable || best.percentage >= 85)) {
      const code = best.language.toLowerCase().split('-')[0];
      return code !== 'en' && languageCodes.includes(code) ? code : null;
    }
    const counts = functionWords.map(re => (text.match(re) || []).length);
    const count = Math.max(...counts);
    const index = counts.indexOf(count);
    return count >= 2 && index > 0 && counts.lastIndexOf(count) === index ? languageCodes[index] : null;
  }

  const precisionFunctions = {
    int8_prepare_a: 'int8PrepareAFallback', int8_prepare_b: 'int8PrepareBFallback',
    int8_prepare_b_from_transposed: 'int8PrepareBFromTransposedFallback',
    int8_prepare_b_from_quantized_transposed: 'int8PrepareBFromQuantizedTransposedFallback',
    int8_prepare_bias: 'int8PrepareBiasFallback', int8_multiply_and_add_bias: 'int8MultiplyAndAddBiasFallback',
    int8_select_columns_of_b: 'int8SelectColumnsOfBFallback'
  };
  const config = [
    'beam-size: 1', 'normalize: 1', 'word-penalty: 0', 'cpu-threads: 0',
    'gemm-precision: int8shiftAlphaAll', 'skip-cost: true', 'alignment: soft',
    'quiet: true', 'quiet-translation: true', 'max-length-break: 128',
    'mini-batch-words: 1024', 'workspace: 128', 'max-length-factor: 2'
  ].join('\n');
  const asset = async file => {
    const response = await fetch(chrome.runtime.getURL('vendor/bergamot/' + file));
    if (!response.ok) throw Error('Local language resource unavailable.');
    return response.arrayBuffer();
  };
  let enginePromise;
  function engine() {
    if (!enginePromise) enginePromise = (async () => {
      const bytes = await asset('engine.wasm');
      const module = await new Promise((resolve, reject) => {
        const options = {
          onRuntimeInitialized: () => resolve(options),
          onAbort: reject,
          instantiateWasm: (imports, receive) => {
            const gemm = Object.fromEntries(Object.entries(precisionFunctions)
              .map(([name, impl]) => [name, (...args) => options.asm[impl](...args)]));
            WebAssembly.instantiate(bytes, {...imports, wasm_gemm: gemm})
              .then(result => receive(result.instance)).catch(reject);
            return {};
          }
        };
        globalThis.startBergamot(options);
      });
      return {module, service: new module.BlockingService({cacheSize: 0}), models: new Map()};
    })().catch(error => { enginePromise = undefined; throw error; });
    return enginePromise;
  }
  async function loadModel(module, language) {
    const pair = language + 'en';
    const files = ['model.' + pair + '.intgemm.alphas.bin', 'lex.50.50.' + pair + '.s2t.bin', 'vocab.' + pair + '.spm'];
    const buffers = await Promise.all(files.map(asset));
    const memory = buffers.map((buffer, i) => {
      const aligned = new module.AlignedMemory(buffer.byteLength, i === 0 ? 256 : 64);
      aligned.getByteArrayView().set(new Int8Array(buffer));
      return aligned;
    });
    const vocab = new module.AlignedMemoryList();
    try {
      vocab.push_back(memory[2]);
      return new module.TranslationModel(config, memory[0], memory[1], vocab, null);
    } finally {
      vocab.delete();
      for (const item of memory) item.delete();
    }
  }
  async function translate(language, texts) {
    const {module, service, models} = await engine();
    if (!models.has(language)) models.set(language, loadModel(module, language)
      .catch(error => { models.delete(language); throw error; }));
    const model = await models.get(language);
    const input = new module.VectorString(), options = new module.VectorResponseOptions();
    let output;
    try {
      for (const text of texts) {
        input.push_back(text);
        options.push_back({alignment: false, html: false, qualityScores: false});
      }
      output = service.translate(model, input, options);
      return texts.map((_, i) => {
        const item = output.get(i);
        try { return item.getTranslatedText(); } finally { item.delete(); }
      });
    } finally { output?.delete(); options.delete(); input.delete(); }
  }

  function create({detect = sourceLanguage, convert = translate} = {}) {
    const cache = new Map();
    let retryAfter = 0;
    function remember(key, value) {
      cache.delete(key);
      cache.set(key, value);
      if (cache.size > 512) cache.delete(cache.keys().next().value);
    }
    async function prepare(tabs, onTranslate) {
      const keys = tabs.map(tab => {
        if (tab.pinned || tab.incognito || !/^https?:\/\//i.test(tab.url || '')) return '';
        const title = (tab.title || '').replace(/\s*[-–—]\s*[^\s@]+@.*$/u, '').trim();
        return (title + '. ' + (tab.pageContent || '')).trim().slice(0, 2200);
      });
      const pending = [...new Set(keys.filter(key => key && !cache.has(key)))];
      const translated = new Map(keys.filter(key => cache.has(key)).map(key => [key, cache.get(key)]));
      if (Date.now() >= retryAfter) {
        const byLanguage = new Map();
        await Promise.all(pending.map(async key => {
          let lang;
          try { lang = await detect(key); } catch { return; }
          if (!lang) { remember(key, null); return; }
          if (!byLanguage.has(lang)) byLanguage.set(lang, []);
          byLanguage.get(lang).push(key);
        }));
        for (const [lang, group] of byLanguage) {
          try {
            for (let i = 0; i < group.length; i += 8) {
              const batch = group.slice(i, i + 8);
              const name = {es:'Spanish', fr:'French', pt:'Portuguese'}[lang] || lang;
              await onTranslate?.(name, i + 1, i + batch.length, group.length);
              const results = await convert(lang, batch);
              for (const [index, key] of batch.entries()) if (results[index]) {
                translated.set(key, results[index]);
                remember(key, results[index]);
              }
              if (i + 8 < group.length) await new Promise(resolve => setTimeout(resolve, 0));
            }
          } catch { retryAfter = Date.now() + 30000; }
        }
      }
      return tabs.map((tab, i) => translated.get(keys[i]) ? {...tab, pageContent: translated.get(keys[i])} : tab);
    }
    return {prepare};
  }
  return {create, prepare: create().prepare};
})();
