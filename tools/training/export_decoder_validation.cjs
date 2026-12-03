// Rebuild the validation feature windows used to select the grouping cutoff.
// No data in this file is used to fit the pair coefficients.
const fs = require('node:fs');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const {makeWindow} = require('./evaluate_windows.cjs');
const root = path.resolve(__dirname, '../..');
const [output, python = 'python3'] = process.argv.slice(2);
if (!output) throw Error('Provide a directory for validation evidence and optionally the training Python executable.');
fs.mkdirSync(output, {recursive:true});
require(path.join(root,'vendor/minilm/purpose-head.js'));
require(path.join(root,'vendor/minilm/purpose-metric.js'));
const model = require(path.join(root,'project-model.js'));
function rows(prefix, name) {
  const file = path.join(__dirname,'data',prefix,name+'.jsonl.gz');
  return gunzipSync(fs.readFileSync(file)).toString().trimEnd().split('\n').map(JSON.parse);
}
const sets = new Map();
for (const prefix of ['', 'transfer']) {
  const docs = new Map(rows(prefix,'documents').filter((d) => d.split === 'validation').map((d) => [d.id,d]));
  for (const row of rows(prefix,'versions')) if (row.split === 'validation') {
    const name = (prefix || 'old') + '-' + (row.family || 'general');
    if (!sets.has(name)) sets.set(name, []);
    sets.get(name).push(makeWindow(row, docs));
  }
}
const windows = [...sets.values()].flat();
assert.equal(windows.length, 2200);
const head = globalThis.LocalPurposeHead;
globalThis.LocalPurposeHead = {...head,focusWeights:undefined};
const ordinary = [...new Set(windows.flatMap((w) => model.texts(w.input)))];
globalThis.LocalPurposeHead = head;
const original = new Set(ordinary);
const focused = [...new Set(windows.flatMap((w) => model.texts(w.input)))].filter((t) => !original.has(t));
const texts = [...ordinary, ...focused];
const textFile = path.resolve(output,'validation-texts.json');
const bankFile = path.resolve(output,'validation-vectors.bin');
fs.writeFileSync(textFile, JSON.stringify([ordinary, focused]));
// Keep the original and the focused encoder batches separate. Dynamic int8
// quantization in ONNX Runtime can change slightly with the batch composition.
const encode = `import json,sys
from pathlib import Path
sys.path.insert(0,'tools/training')
from train_graph import evaluate_export
with open(sys.argv[2],'wb') as target:
    for batch in json.load(open(sys.argv[1])):
        docs=[{'text':s} for s in batch]
        features=evaluate_export(Path('vendor/minilm/model_quantized.onnx'),Path('vendor/minilm/vocab.txt'),docs,range(len(docs)),3)
        features.tofile(target)`;
const run = spawnSync(python, ['-c',encode,textFile,bankFile], {cwd:root,stdio:'inherit'});
if (run.status !== 0) throw Error('Validation encoder failed: '+(run.error || run.status));
const buffer = fs.readFileSync(bankFile);
assert.equal(buffer.length, texts.length * 384 * 4);
const bank = new Float32Array(buffer.buffer,buffer.byteOffset,buffer.length/4);
const vectors = new Map(texts.map((s,i) => [s,bank.subarray(i*384,(i+1)*384)]));
const result = [];
for(const [name,group] of sets) for(const w of group) {
  const {ids, pairs} = model.trainingPairs({...w.input,vectors});
  result.push({name,labels:ids.map((id) => w.truth.get(id) ?? -id-1),
    feats:pairs.map((p) => [p.i,p.j,Math.fround(p.gap),p.agreement,p.raw,p.metric,p.words,p.switches,Number(p.opener),Number(p.same)]),
    ids,n:w.input.tabs.length});
}
fs.writeFileSync(path.join(output,'validation.json'),JSON.stringify(result));
console.log('Exported '+result.length+' validation windows');
