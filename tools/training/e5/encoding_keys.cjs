const fs = require('node:fs'),
  d = process.env.OPEN_WORK,
  root = process.env.OPEN_RUNTIME;
for (const name of ['purpose-head', 'purpose-broad', 'purpose-metric', 'purpose-decoder'])
  require(root + '/vendor/minilm/' + name + '.js');
const model = require(root + '/project-model.js'),
  docs = JSON.parse(fs.readFileSync(d + '/documents.json', 'utf8'));
const texts = new Set();
for (const doc of docs) {
  const t = {id: 1, windowId: 1, groupId: -1, url: doc.url, title: doc.title, pageContent: doc.body};
  for (const k of model.texts({tabs: [t], groups: [], usage: {}})) texts.add(k);
}
fs.writeFileSync(d + '/strings.json', JSON.stringify([...texts]));
console.log(texts.size);
