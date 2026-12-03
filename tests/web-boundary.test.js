const test = require('node:test');
const assert = require('node:assert/strict');
const model = require('../project-model.js');
require('../vendor/minilm/purpose-boundary.js');

const docs = [
  ['Orchard irrigation timing', 'Soil moisture, drip lines and irrigation intervals for orchard trees.'],
  ['Orchard irrigation intervals', 'Calculate orchard irrigation timing using soil moisture and drip lines.'],
  ['Pottery kiln repair', 'Check the ceramic kiln heating elements and replace worn terminals.'],
  ['Pottery kiln elements', 'Replace the ceramic kiln heating elements and test the repair.']
];
function tabs() {
  return docs.map(([title,pageContent],i) => ({id:i+1, groupId:-1, title, pageContent,
    url:'https://reference.example.test/page/'+(i+1)}));
}
function embedding(i) {
  const result = new Float32Array(384);
  result[i < 2 ? 0 : 1] = Math.sqrt(1 - .01**2);
  result[i + 2] = .01;
  return result;
}
function rows() {
  return tabs().map((tab,i) => ({tab,vector:{e5:embedding(i)},unknown:.98}));
}
function members(parts) {
  return parts.map((part) => part.map(({tab})=>tab.id).sort((a,b)=>a-b)).sort((a,b)=>a[0]-b[0]);
}

test('the bounded boundary check separates two corroborated activities even when input order reverses', () => {
  const input=rows();
  assert.deepEqual(members(LocalWebBoundaries.split(input)), [[1,2],[3,4]]);
  assert.deepEqual(members(LocalWebBoundaries.split([...input].reverse())), [[1,2],[3,4]]);
});

test('duplicate observations including signed zero, invalid vectors and groups over eight skip the split', () => {
  const skip=(input) => assert.strictEqual(LocalWebBoundaries.split(input)[0],input);
  for (const malformed of [[], Array(384).fill(NaN),Array(384).fill(0),{length:384}]) {
    const input=rows();input[0].vector.e5=malformed;skip(input);
  }
  const duplicate=rows();duplicate[1].vector.e5=duplicate[0].vector.e5.slice();
  duplicate[0].vector.e5[7]=-0;skip(duplicate);
  skip(Array.from({length:9}, (_,i)=>({...rows()[0],tab:{id:i+1}})));
  const incomplete=rows();incomplete[1].unknown=undefined;skip(incomplete);
});

test('only all-new web proposals can be split and fresh names respect existing browser titles', () => {
  const original=Object.fromEntries(['LocalPurposeHead','LocalBroadPurpose','LocalPairMetric','LocalPurposeDecoder','LocalOpenPurpose']
    .map((name)=>[name,globalThis[name]]));
  const packed={scales:[1,1],data:Buffer.from([1,0,0,1]).toString('base64')};
  const labels=['Handcrafts','Hiking'];
  globalThis.LocalPurposeHead={labels,dimension:2,centers:packed,weights:packed,offsets:[0,0],idf:{}};
  globalThis.LocalBroadPurpose={labels,classify:()=>[.15,.14]};
  globalThis.LocalPairMetric={score:()=>.9};
  globalThis.LocalPurposeDecoder={partition:count=>Array(count).fill(0)};
  globalThis.LocalOpenPurpose=null;
  try {
    function plan(items,extra={}) {
      const input={tabs:items,...extra};
      const vectors=new Map(model.texts(input).map((text)=>{
        const v=[1,0];v.foundation=[1,0];
        const i=items.findIndex(t=>text.startsWith(t.title+'. '));
        if(i>=0)v.e5=embedding(i);
        return [text,v];
      }));
      return new Map(model.plan({...input,vectors}).map(p=>[p.tabId,p.project]));
    }
    const items=tabs(),emptyGroup={id:12,title:'Orchard irrigation timing'};
    const split=plan(items);
    assert.equal(split.size,4);
    assert.equal(split.get(1),split.get(2));assert.equal(split.get(3),split.get(4));
    assert.notEqual(split.get(1),split.get(3));
    const collision=plan(items,{groups:[emptyGroup]});
    assert.equal(collision.get(1),emptyGroup.title);
    assert.equal(collision.get(3),collision.get(4));
    assert.notEqual(collision.get(3),emptyGroup.title);
    // The learned split still sees two strongly separated pairs, but the
    // recognized broader activity keeps the four pages together.
    globalThis.LocalBroadPurpose.classify=()=>[.95,.02];
    const recognized=plan(items);
    assert.equal(recognized.size,4);
    assert.deepEqual([...new Set(recognized.values())],['Handcrafts']);
    globalThis.LocalBroadPurpose.classify=()=>[.15,.14];
    const mail=items.map((t,i)=>i===0?{...t,url:'https://mail.google.com/mail/u/0/#inbox/conversation'}:t);
    assert.equal(new Set(plan(mail).values()).size,1);
    const native=items.map((t,i)=>i<2?{...t,groupId:12}:t);
    const proposed=plan(native,{groups:[{id:12,title:'Orchard irrigation'}]});
    assert.equal(proposed.has(1),false);assert.equal(proposed.has(2),false);
    assert.equal(plan(items.map((t,i)=>i===0?{...t,pinned:true}:t)).has(1),false);
  } finally {Object.assign(globalThis,original);}
});
