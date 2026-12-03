const fs = require('node:fs'),
  d = process.env.OPEN_WORK,
  root = process.env.OPEN_RUNTIME;
for (const f of ['purpose-head', 'purpose-broad', 'purpose-metric', 'purpose-decoder'])
  require(root + '/vendor/minilm/' + f + '.js');
const Module = require('node:module'),
  m = new Module(),
  source = fs.readFileSync(root + '/project-model.js', 'utf8');
const marker = 'const api = { texts, plan, matchesGeneratedTitle, focusText };';
const extra = `const api = {texts, plan, matchesGeneratedTitle, focusText, openContext(input) {
 const bundle=dataFor(input), c=purposeContext(bundle.candidates,bundle.profiles,input.usage || {},input.vectors);
 if(!c)return null;
 const edges=pairEvidence(c);const vectors=input.vectors;
 const rows=c.rows.map((r,k)=>({id:r.id,mail:r.doc.host==='mail.google.com',
   v:r.vector,focus:vectors.get(r.doc.focus)||r.vector,
   prob:c.decisions[k].confidence,aff:r.centers[c.decisions[k].best],
   max:Math.max(...r.scores),credible:c.decisions[k].confident,
   terms:r.doc.body?.keys??r.doc.keys,known:c.decisions[k].best}));
 return {rows,edges};
}};`;
if (!source.includes(marker)) throw Error('Feature extraction requires the frozen 3.4.2 planner');
m._compile(source.replace(marker, extra), root + '/project-model.js');
const model = m.exports;
const D = JSON.parse(fs.readFileSync(d + '/documents.json', 'utf8')),
  texts = JSON.parse(fs.readFileSync(d + '/strings.json', 'utf8'));
const file = fs.readFileSync(d + '/bank.bin'),
  raw = new Float32Array(file.buffer, file.byteOffset, file.length / 4),
  bank = new Map();
texts.forEach((s, i) => {
  const v = raw.subarray(i * 768, i * 768 + 384);
  v.foundation = raw.subarray(i * 768 + 384, (i + 1) * 768);
  bank.set(s, v);
});
function tab(d, id) {
  return {
    id,
    windowId: 1,
    groupId: -1,
    title: d.title,
    url: d.url,
    pageContent: d.body,
    lastAccessed: 1800000000,
  };
}
function input(w) {
  const tabs = w.docs.map((i, k) => tab(D[i], k + 1));
  const ix = new Map(w.docs.map((id, k) => [id, k + 1])),
    edges = {};
  for (const [a, b, n, o] of w.edges) {
    const i = ix.get(a),
      j = ix.get(b);
    edges[[Math.min(i, j), Math.max(i, j)].join(':')] = n;
    if (o) tabs[i - 1].openerTabId = j;
  }
  return {tabs, groups: [], usage: {edges}, vectors: bank};
}
const dot = (a, b) => {
  if (!a || !b) return 0;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};
function evidence(context) {
  const {rows, edges} = context,
    n = rows.length,
    tbl = Array.from({length: n}, () => Array(n).fill(null));
  const features = edges.map((e) => {
    const a = rows[e.i],
      b = rows[e.j],
      f = dot(a.focus.foundation, b.focus.foundation),
      c = dot(a.v.foundation, b.v.foundation),
      fa = dot(a.focus, b.focus);
    let both = 0;
    for (const s of a.terms) if (b.terms.has(s)) both++;
    const intersection = both / Math.max(1, Math.sqrt(a.terms.size * b.terms.size));
    const combo = 0.58 * f + 0.3 * c + 0.12 * e.metric;
    tbl[e.i][e.j] = tbl[e.j][e.i] = {f, c, combo};
    return [
      f,
      c,
      fa,
      e.raw,
      e.metric,
      e.words,
      intersection,
      Math.log1p(e.switches),
      Number(e.opener),
      e.gap,
      e.agreement,
      Number(e.same),
      Number(a.mail !== b.mail),
      Number(a.mail && b.mail),
      Math.min(a.prob, b.prob),
      Math.max(a.prob, b.prob),
      Math.min(a.aff, b.aff),
      Math.max(a.aff, b.aff),
      Math.min(a.max, b.max),
      Math.max(a.max, b.max),
      combo,
      f - c,
    ];
  });
  function compare(i, j) {
    const row = tbl[i],
      r = rows[i],
      type = rows[j].mail;
    const sel = row
      .map((e, k) => (e && k !== j && (r.mail === type || rows[k].mail === type) ? [e.combo, k] : null))
      .filter(Boolean)
      .sort((a, b) => b[0] - a[0]);
    const all = row
      .map((e, k) => (e && k !== j ? e.combo : null))
      .filter((x) => x !== null)
      .sort((a, b) => b - a);
    const v = row[j].combo;
    return [
      v - (sel[0]?.[0] ?? 0),
      v - (sel[1]?.[0] ?? 0),
      v - (sel[Math.floor(sel.length / 2)]?.[0] ?? 0),
      v - (all[0] ?? 0),
      1 / (1 + sel.filter((x) => x[0] > v).length),
    ];
  }
  for (const [ix, e] of edges.entries()) {
    const a = compare(e.i, e.j),
      b = compare(e.j, e.i);
    for (let k = 0; k < a.length; k++) features[ix].push(Math.min(a[k], b[k]), Math.max(a[k], b[k]));
    const common = [];
    for (let k = 0; k < n; k++)
      if (k !== e.i && k !== e.j) common.push(Math.min(tbl[e.i][k].combo, tbl[e.j][k].combo));
    common.sort((a, b) => b - a);
    features[ix].push(common[0] ?? 0, common[1] ?? 0, Math.log1p(n));
  }
  return {features, edges, rows};
}
if (require.main === module) {
  const sources = process.argv.slice(2);
  const out = fs.openSync(d + '/open-edges.bin', 'w'),
    meta = fs.openSync(d + '/open-index.jsonl', 'w');
  let offset = 0;
  for (const src of sources) {
    const ws = fs
      .readFileSync(d + '/' + src + '.jsonl', 'utf8')
      .trim()
      .split('\n')
      .map(JSON.parse);
    for (const [k, w] of ws.entries()) {
      const data = input(w),
        ctx = model.openContext(data),
        {rows, features, edges} = evidence(ctx);
      const gold = rows.map((r) => D[w.docs[r.id - 1]].topic),
        mail = rows.map((r) => Number(r.mail)),
        docs = rows.map((r) => w.docs[r.id - 1]);
      const rec = [];
      for (const [ix, e] of edges.entries())
        rec.push(e.i, e.j, ...features[ix], Number(gold[e.i] === gold[e.j]));
      fs.writeSync(
        meta,
        JSON.stringify({
          src,
          k,
          offset,
          count: edges.length,
          n: rows.length,
          mail,
          gold,
          docs,
          usage: w.usage,
        }) + '\n',
      );
      fs.writeSync(out, Buffer.from(new Float32Array(rec).buffer));
      offset += edges.length;
    }
    console.log(src, offset, Date.now());
  }
  fs.closeSync(meta);
  fs.closeSync(out);
}
