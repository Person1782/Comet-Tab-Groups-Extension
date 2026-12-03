const {test} = require('node:test');
const assert = require('node:assert/strict');

require('../vendor/minilm/purpose-broad.js');
require('../vendor/minilm/purpose-open.js');
const {review} = globalThis.LocalOpenPurpose;

function fixture(topics, mail, anchor=-1) {
  const vectors = new Map();
  const rows = topics.map((topic,i) => {
    const vector = new Float32Array(384);
    vector[topic] = 1;
    vector.foundation = vector.slice();
    const key = 'focus-' + i;
    vectors.set(key,vector);
    return {id:i+1, vector, project:i===anchor?{isLive:true}:null,
      doc:{host:mail[i]?'mail.google.com':'notes.example', focus:key,
        body:{keys:new Set(['subject-'+topic,'independent-page-'+i])}},
      scores:[.82,.16], centers:[.68,.15]};
  });
  const decisions=rows.map(()=>({confidence:.87,best:0}));
  const edges=[];
  for(let i=1;i<rows.length;i++) for(let j=0;j<i;j++) {
    const same=topics[i]===topics[j];
    edges.push({i,j,same, raw:same?.91:.03,metric:same?.89:.05,words:same?.65:0,
      agreement:same?.96:.02,gap:same?0:-.7,opener:false,switches:0});
  }
  return {context:{rows,decisions},edges,vectors};
}

test('the first unfamiliar research conversation can join two independent references', () => {
  const {context,edges,vectors}=fixture([1,1,1,2],[true,false,false,true]);
  // Initial graph connected the references but declined to attach either email.
  const next = review(context,edges,[0,1,1,3],vectors);
  assert.equal(next[0],next[1]);
  assert.equal(next[0],next[2]);
  assert.notEqual(next[3],next[1]);
});

test('open project evidence cannot add to or remove from a protected native group', () => {
  const {context,edges,vectors}=fixture([1,2,1,1],[false,false,false,true],0);
  const prior=[0,0,2,3];
  const next=review(context,edges,prior,vectors);
  for(let i=0;i<next.length;i++) assert.equal(next[i]===next[0],prior[i]===prior[0]);
  assert.equal(next[2],next[3]);
});

test('an absent second encoder view and a large sparse window return the initial partition', () => {
  const {context,edges,vectors}=fixture([1,1,3],[true,false,false]);
  delete context.rows[0].vector.foundation;
  const prior=[0,1,2];
  assert.equal(review(context,edges,prior,vectors),prior);
  const large=Array.from({length:73},(_,i)=>i);
  assert.equal(review({},[],large,new Map()),large);
});
