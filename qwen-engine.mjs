import * as ort from './vendor/qwen/ort.webgpu.bundle.min.mjs';
import './vendor/e5/tokenizer.js';
import './qwen-adapter.js';

const asset = (name) => new URL('vendor/qwen/' + name, import.meta.url).href;
async function loadWeights() {
  // Read in order so at most a single 48 MiB part is held alongside the graph.
  const bytes = new Uint8Array(432851270);
  let offset = 0;
  for (let part = 1; part <= 9; part++) {
    const response = await fetch(asset('rank-' + String(part).padStart(2, '0') + '.bin'));
    if (!response.ok) throw new Error('Local model part unavailable');
    const data = new Uint8Array(await response.arrayBuffer());
    bytes.set(data, offset);
    offset += data.length;
  }
  if (offset !== bytes.length) throw new Error('Incomplete model');
  return bytes;
}
const model = globalThis.LocalQwenVerifier.create({
  ort,
  asset,
  loadWeights,
  loadTokenizer: (config) => new globalThis.HFTokenizer.Tokenizer(config, {})
});
self.onmessage = async ({ data }) => {
  const result = await model.score(data.query, data.refs, { batchSize: 4 });
  const answer = result.status === 'ok' ? { scores: result.scores } : { failure: result.why };
  self.postMessage({ id: data.id, answer });
};
