const test = require('node:test');
const assert = require('node:assert/strict');
const verifier = require('../concrete-projects.js');

function row(id, title, body, options = {}) {
  return {id, tab:{id, title, pageContent:body}, familiarity:.1, mail:false, ...options};
}
const run = (rows, prior, scorer, stats = {}) => verifier.review({
  rows, prior, reserved:[], usage:{}, makeName:members => members[0].tab.title
},scorer,stats);
const project = (picks, id) => picks.find(p => p.tabId === id)?.project;

test('concrete verification uses the thread body and keeps a verified native placement', async () => {
  const rows = [
    row(14,'Absorbed dose','Reference measurements in a water phantom.',{native:'Physics'}),
    row(17,'Invoice dispute','Submitting a claim to the insurer.',{native:'Billing'}),
    row(8,'Checking in - team@example.invalid - Gmail','How should we estimate absorbed dose in the phantom?',{mail:true}),
    row(9,'Weather','Afternoon weather report.')
  ];
  const prior = [{tabId:8,project:'Billing'}];
  const stats = {};
  const picks = await run(rows,prior,async(texts,pairs) => pairs.map(([a,b]) => {
    if (rows[a].mail) assert.equal(texts[a],rows[a].tab.pageContent);
    return new Set([rows[a].id,rows[b].id]).has(14) && new Set([rows[a].id,rows[b].id]).has(8) ? 12 : -14;
  }),stats);
  assert.equal(project(picks,8),'Physics');
  assert.equal(project(picks,9),undefined);
  assert.equal(stats.scored,stats.requested);
});

test('missing or partial GPU scores preserve every original decision',async () => {
  const rows=[row(1,'One','Some text'),row(2,'Two','Other text'),row(3,'Three','Three')];
  const prior=[{tabId:1,project:'First'},{tabId:3,project:'First'}];
  for (const answer of [[],[NaN,3,-1],[null,4,9]]) {
    const stats={};
    assert.deepEqual(await run(rows,prior,async()=>answer,stats),prior);
    assert.ok(stats.fallback);
  }
  assert.deepEqual(await run(rows,prior,async()=>{throw Error('no adapter');}),prior);
});

test('verification preserves earlier legitimate regrouping of a native tab',async () => {
  const rows=[row(1,'Modern history','Source analysis',{native:'Revolution notes'}),
    row(2,'History class','Essay sources',{native:'History'}),
    row(3,'Plant propagation','Seedlings and roots.'),row(4,'Cuttings notebook','Testing rooting powder.')];
  const prior=[{tabId:1,project:'History',reason:'These are the same course.'}];
  const picks=await run(rows,prior,async(_,pairs)=>pairs.map(([a,b]) => a>1 && b>1 ? 9 : -12));
  assert.deepEqual(picks.find(p=>p.tabId===1),prior[0]);
  assert.equal(project(picks,3),project(picks,4));
  assert.notEqual(project(picks,3),'History');
});

test('a large established window compares emails with real native references, including a late thread',async () => {
  const rows=Array.from({length:82},(_,i)=>row(i+1,'Routine page '+i,'Other content',{familiarity:.98}));
  rows[0]=row(1,'Physics notebook','Dose simulation.',{native:'Physics',familiarity:.98});
  rows[1]=row(2,'Travel receipts','Trip expenses.',{native:'Travel',familiarity:.98});
  for (let i=65;i<82;i++) rows[i]=row(i+1,'Quick question','Measurements '+i,{mail:true,familiarity:.98});
  const prior=[{tabId:81,project:'Travel'},{tabId:14,project:'Existing'}];
  const seen=new Set();
  const picks=await run(rows,prior,async(_,pairs)=>pairs.map(([a,b])=>{
    assert.equal(rows[a].mail,true);
    assert.ok(rows[b].native);
    seen.add(rows[a].id);
    return rows[a].id===82 && rows[b].id===1 ? 11 : -13;
  }));
  assert.equal(seen.size,17);
  assert.equal(project(picks,82),'Physics');
  assert.equal(project(picks,81),undefined);
  assert.equal(project(picks,14),'Existing');
});

test('two confident pages keep a broad subject together during open-project review',async () => {
  const rows=[row(1,'A','Text',{label:'History',familiarity:.83}),row(2,'B','Text',{label:'History',familiarity:.94}),
    ...Array.from({length:5},(_,i)=>row(i+3,'Other '+i,'Separate text'))];
  const prior=[{tabId:1,project:'History'},{tabId:2,project:'History'}];
  const picks=await run(rows,prior,async(_,pairs)=>pairs.map(()=>-14));
  assert.equal(project(picks,1),'History');
  assert.equal(project(picks,2),'History');
});

test('two established pairs need stronger cross-group evidence than an unattached tab', async () => {
  const rows = ['A','B','C','D','E'].map((name,i) => row(i+1,name,'Description '+name));
  const picks = await run(rows,[],async (_,pairs) => pairs.map(([a,b]) => {
    const ids = [rows[a].id,rows[b].id].sort((x,y) => x-y).join(':');
    if (ids === '1:2' || ids === '3:4') return 10;
    if (ids === '1:5' || ids === '2:5') return -.7;
    if (ids.includes('5')) return -15;
    return -1.8;
  }));
  assert.equal(project(picks,1),project(picks,2));
  assert.equal(project(picks,3),project(picks,4));
  assert.notEqual(project(picks,1),project(picks,3));
  assert.equal(project(picks,5),project(picks,1));
});

test('independent catalog votes preserve broad coursework at its original granularity', async () => {
  const rows = Array.from({length:8},(_,i) => row(i+1,'Course reading '+i,'Chapter '+i,{
    category:'History', label:'History', categoryPeak:.5, categoryMargin:.14, categoryCenter:.73
  }));
  const prior = rows.map(r => ({tabId:r.tab.id,project:'History'}));
  const stats = {};
  const picks = await run(rows,prior,async (_,pairs) => pairs.map(() => -6),stats);
  assert.equal(stats.requested,28);
  assert.equal(stats.scored,28);
  assert.deepEqual(picks,prior);
});

test('an unplaced email can match a whole proposed group while a thread with no reference stays alone',async () => {
  const previousPair = globalThis.ConcretePairWeights;
  const previousMail = globalThis.LocalMailGroupWeights;
  const width = 38;
  const weights = Array(width).fill(0);
  weights[0] = 4;
  globalThis.LocalMailGroupWeights = {a:0,b:[-2],v:[5],w:[weights],mean:Array(width).fill(0),scale:Array(width).fill(1)};
  globalThis.ConcretePairWeights = {centers:Array.from({length:3},() => [0,0,0])};
  const make = (id,values,mail=false) => {
    const vector = Float32Array.from(values);
    vector.foundation = Float32Array.from(values);
    vector.e5 = Float32Array.from(values);
    return row(id,'Document '+id,'Full excerpt '+id,{vector,mail,label:'Course',category:'Course',
      familiarity:.98,categoryPeak:.44,categoryMargin:.11,categoryCenter:.68});
  };
  try {
    const rows = [make(1,[1,0,0]),make(2,[1,0,0]),make(3,[0,1,0]),make(4,[0,1,0]),
      make(5,[1,0,0],true),make(6,[0,0,1],true)];
    const prior = rows.slice(0,4).map(r => ({tabId:r.tab.id,project:r.tab.id<=2?'One':'Two'}));
    const result = await run(rows,prior,async () => { throw Error('The first partition is already established'); });
    assert.equal(project(result,5),'One');
    assert.equal(project(result,6),undefined);
  } finally {
    globalThis.ConcretePairWeights = previousPair;
    globalThis.LocalMailGroupWeights = previousMail;
  }
});

test('two supported activities can split an inferred project with a common label',async () => {
  const rows = ['Draft form','Rule explanation','Audition list','Cast notes'].map((title,i) =>
    row(i+1,title,'Project document '+i,{label:'Activities', category:'Activities', familiarity:.8}));
  const prior = rows.map(r => ({tabId:r.tab.id,project:'Activities'}));
  const scores = (_,pairs) => pairs.map(([i,j]) => Math.floor(i/2) === Math.floor(j/2) ? 2 : -8);
  const picks = await run(rows,prior,scores);
  assert.equal(project(picks,1),project(picks,2));
  assert.equal(project(picks,3),project(picks,4));
  assert.notEqual(project(picks,1),project(picks,3));
});

test('a weakly related singleton alone does not divide an established broad project',async () => {
  const rows = ['Logic analyzer','Multimeter','Schematic notes'].map((title,i) =>
    row(i+1,title,title,{familiarity:.9,label:'Electronics',category:'Electronics'}));
  const prior = rows.map(r => ({tabId:r.tab.id,project:'Electronics'}));
  const picks = await run(rows,prior,async (_,pairs) => pairs.map(([i,j]) => i+j===1 ? 5 : -9));
  assert.deepEqual(picks,prior);
});

test('a contradicted inferred thread and sole web reference can remain separate',async () => {
  const rows = [
    row(7,'Time update','Can you meet later this afternoon?',{mail:true,familiarity:.92,label:'Scheduling',category:'Events'}),
    row(2,'Waterproofing','Reapply a coating to a canvas shell.',{familiarity:.93,label:'Camping',category:'Supplies'})
  ];
  const prior = rows.map(r => ({tabId:r.tab.id,project:'Supplies'}));
  assert.deepEqual(await run(rows,prior,async () => [-11]),[]);
  const kept = await verifier.review({rows,prior,usage:{edges:{'2:7':4}},reserved:[],makeName:()=>'Supplies'},
    async () => [-11]);
  assert.deepEqual(kept,prior);
});

test('an independently supported reference and thread can form a project when neither had one',async () => {
  const saved = globalThis.LocalProjectContrast;
  const zeros = Array(8).fill(0);
  globalThis.LocalProjectContrast = {scope:{w:Array(11).fill(0),b:-40},reference:{w:zeros,b:5}};
  const rows = ['Question','Reference','Other'].map((title,i) => row(i+1,title,title+' excerpt',{
    mail:i===0, label:title, category:title, categoryPeak:.7, categoryCenter:.9, categoryMargin:.2
  }));
  try {
    const picks = await run(rows,[],async (_,pairs) =>
      pairs.map(([i,j]) => Math.max(i,j)===1 ? -2.4 : -10));
    assert.ok(project(picks,1));
    assert.equal(project(picks,2),project(picks,1));
    assert.equal(project(picks,3),undefined);
  } finally {
    globalThis.LocalProjectContrast = saved;
  }
});
