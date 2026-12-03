// Export the train-only observations used to fit the tab grouping decoder.
// The 384D feature files come from the same packaged encoder and text functions
// as the browser. No validation or test observation enters the output.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { gunzipSync } = require('node:zlib');
const assert = require('node:assert/strict');
const { makeWindow } = require('./evaluate_windows.cjs');
const root = path.resolve(__dirname, '../..');
for (const name of ['purpose-head','purpose-metric']) require(path.join(root, 'vendor/minilm', name + '.js'));
const model = require(path.join(root, 'project-model.js'));
const [cleanDirectory, focusDirectory, output] = process.argv.slice(2);
if (!output) throw Error('Provide the clean feature directory, focused training feature directory, and output directory.');
const dataDirectory = path.join(__dirname, 'data/transfer');
const digest = (value) => createHash('sha256').update(value).digest('hex');
const load = (name) => gunzipSync(fs.readFileSync(path.join(dataDirectory, name + '.jsonl.gz'))).toString().trimEnd().split('\n').map(JSON.parse);

function floatMatrix(file, hash) {
  const bytes = fs.readFileSync(file);
  assert.equal(digest(bytes), hash);
  const header = bytes.readUInt16LE(8) + 10;
  assert.equal(bytes.subarray(1, 6).toString(), 'NUMPY');
  assert.equal(bytes[6], 1);
  assert.match(bytes.subarray(10, header).toString(), /'descr': '<f4'/);
  return new Float32Array(bytes.buffer, bytes.byteOffset + header, (bytes.length - header) / 4);
}

const docs = load('documents');
const clean = JSON.parse(fs.readFileSync(path.join(cleanDirectory,'clean-bank.json')));
const focused = JSON.parse(fs.readFileSync(path.join(focusDirectory,'focused-training.json')));
assert.equal(clean.documents_sha256, digest(fs.readFileSync(path.join(dataDirectory,'documents.jsonl.gz'))));
assert.equal(clean.ordered_ids_sha256, digest(docs.map((d) => d.id).join('\n') + '\n'));
assert.equal(clean.model_sha256, focused.encoder);
assert.equal(clean.model_sha256, globalThis.LocalPurposeHead.encoder);
const cleanBank = floatMatrix(path.join(cleanDirectory, 'clean-bank.npy'), clean.embeddings_sha256);
const focusedBank = floatMatrix(path.join(focusDirectory, focused.file), focused.sha256);
const trainDocs = new Map();
const vectors = new Map();
const focusIds = [];
for (const [i,d] of docs.entries()) {
  if (d.split !== 'train') continue;
  trainDocs.set(d.id, d);
  if (!d.projectId) continue;
  const title = (d.subject || d.title).trim().slice(0, 210);
  const body = d.body.trim().slice(0, 1250);
  const j = focusIds.length;
  vectors.set(title + (body ? '. ' + body : ''), cleanBank.subarray(i * 384, (i + 1) * 384));
  vectors.set(model.focusText(title, body), focusedBank.subarray(j * 384, (j + 1) * 384));
  focusIds.push(d.id);
}
assert.equal(focusedBank.length, focusIds.length * 384);
assert.equal(focused.ordered_ids_sha256, digest(focusIds.join('\n') + '\n'));
const versions = load('versions').filter((w) => w.split === 'train');
assert.equal(versions.length, 12000);
const categories = [...new Set(globalThis.LocalPurposeHead.labels)];
fs.mkdirSync(output, {recursive: true});
function file(name) { return path.join(output, name); }
const pairs = fs.openSync(file('decoder-train.bin.partial'), 'w');
const index = fs.openSync(file('decoder-windows.jsonl.partial'), 'w');
let seed = 932109903;
let start = 0;
try {
  for (const [wi, row] of versions.entries()) {
    const w = makeWindow(row, trainDocs);
    // Vary category availability on training examples to represent novel
    // projects without modifying their texts, activity or true memberships.
    const omit = new Set();
    const rate = [0, 0.18, 0.50][wi % 3];
    for (const k of categories.keys()) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      if (seed / 4294967296 < rate) omit.add(k);
    }
    const graph = model.trainingPairs({...w.input, vectors}, omit);
    const labels = graph.ids.map((id) => w.truth.get(id) ?? -id - 1);
    const count = graph.pairs.length;
    const records = new Float32Array(count * 11);
    for (const [k, e] of graph.pairs.entries()) records.set([e.i, e.j, e.gap, e.agreement, e.raw,
      e.metric, e.words, e.switches, Number(e.opener), Number(e.same), Number(labels[e.i] === labels[e.j])], k * 11);
    fs.writeSync(pairs, Buffer.from(records.buffer));
    fs.writeSync(index, JSON.stringify({versionId:w.id, name:'transfer-' + w.family, n:labels.length, labels, start, count}) + '\n');
    start += count;
  }
} finally {
  fs.closeSync(pairs);
  fs.closeSync(index);
}
for (const name of ['decoder-train.bin','decoder-windows.jsonl']) fs.renameSync(file(name + '.partial'), file(name));
fs.writeFileSync(file('decoder-train.ready'), 'ready\n');
console.log(versions.length + ' training windows, ' + start + ' unordered pairs');
