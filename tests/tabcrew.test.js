const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const client = fs.readFileSync(path.join(__dirname, '../tabcrew-client.js'), 'utf8');
const reviewWeights = vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../vendor/minilm/window-review.js'), 'utf8') + '\nWindowReviewWeights');
const rows = [{tab:{title:'VEX team',url:'https://secret:password@example.org/vex?key=private#fragment'}},
  {tab:{title:'Gear design',url:'https://example.org/cad'}}];
function load(sendNativeMessage) {
  const context = {URL, chrome:{runtime:{sendNativeMessage}, i18n:{getUILanguage:()=>'en-US'}}};
  vm.runInNewContext(client,context);
  return context.LocalTabCrew;
}

test('whole-window review sends limited on-device evidence and the requested intent', async () => {
  let request;
  const model = load(async (host, message) => {request = message; return {labels:[3,3]};});
  assert.deepEqual(await model.partition(rows, 'Combine robotics and CAD'),[3,3]);
  assert.equal(request.tabs[0].url,'https://example.org/vex');
  assert.equal(request.intent,'Combine robotics and CAD');
  assert.equal(request.locale,'en');
});

test('incomplete, invalid and unavailable window predictions fall back as a whole', async () => {
  for (const labels of [[1],[0,-1],[1,10],[1,'0'],null]) {
    const model = load(async () => ({labels}));
    assert.equal(await model.partition(rows,''),null);
    assert.equal(model.stats.completed,0);
  }
  let attempts = 0;
  const missing = load(async () => { attempts++; throw Error('Specified native messaging host not found'); });
  assert.equal(await missing.partition(rows,''),null);
  assert.equal(await missing.partition(rows,''),null);
  assert.equal(attempts,1);
});

test('a provisional saved name can match only one newly recognized project', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../concrete-projects.js'), 'utf8');
  const context = {
    WindowReviewWeights:reviewWeights,
    PublicTabAffinity:{encode:title => ({vector:title.includes('staff') ? [1,0] : [0,1]}), windowScorer:() => () => 0},
    LocalTabCrew:{partition:async open => open.map(row => row.tab.title.includes('staff') ? 0 : 1)}
  };
  vm.runInNewContext(source,context);
  const rows = Array.from({length:10}, (_,i) => {
    const title = i < 5 ? 'Training museum staff '+i : 'Comparing guide prices '+i;
    return {id:i,tab:{id:i,title,url:'https://example.org/'+i,groupId:-1},doc:{}};
  });
  const archived = {title:'Museum',tabs:[{title:'Preparing museum staff',url:'https://archive.org/staff'}]};
  const choices = rows.map(row => ({tabId:row.id,project:'Museum'}));
  const input = {savedGroups:[archived], vectors:new Map(rows.map(row => [row.tab.title,{foundation:[1,0]}]))};
  const review = () => context.LocalConcreteProjects.reviewTitles({
    rows, makeName:()=>'Guide prices',reserved:['Museum'],usage:{}
  },choices,input);
  const expected = [...Array(5).fill('Museum'),...Array(5).fill('Guide prices')];
  assert.deepEqual(Array.from(await review(), p => p.project),expected);
  delete context.LocalTabCrew;
  context.PublicTabAffinity.windowScorer = () => (i,j) => (i < 5) === (j < 5) ? 4 : -6;
  context.PublicTabAffinity.mergeCutoff = () => 0;
  assert.deepEqual(Array.from(await review(), p => p.project),expected);
  assert.deepEqual(archived.tabs,[{title:'Preparing museum staff',url:'https://archive.org/staff'}]);
});

test('compact evidence can split a mistaken whole-window merge in a small window', async () => {
  const context = {
    WindowReviewWeights:reviewWeights,
    PublicTabAffinity:{encode:() => ({vector:[1]}), windowScorer:() => (i,j) => i%2 === j%2 ? 4 : -6},
    LocalTabCrew:{partition:async open => open.map(() => 0)}
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../concrete-projects.js'),'utf8'),context);
  const titles = ['V5 gear ratios','Film sound effects','Drivetrain CAD','Foley recording'];
  const rows = titles.map((title,id) => ({id,tab:{id,title,url:'https://example.org/'+id,groupId:-1},doc:{}}));
  const choices = await context.LocalConcreteProjects.reviewTitles({rows,usage:{},reserved:[],
    makeName:members => members[0].id % 2 ? 'Film audio' : 'Robotics'},[],
    {vectors:new Map(titles.map(title => [title,{foundation:[1]}]))});
  const names = new Map(choices.map(choice => [choice.tabId,choice.project]));
  assert.deepEqual(rows.map(row => names.get(row.id)),['Robotics','Film audio','Robotics','Film audio']);
});

test('clear task boundaries can skip a title review while instructions and excerpts reach the reviewer', async () => {
  const calls = [];
  const context = {
    WindowReviewWeights:{vote:1, cutoff:0, continuity:{gap:.35, cutoff:.25}},
    PublicTabAffinity:{encode:() => ({vector:[1]}),
      windowScorer:() => (i,j) => Math.floor(i/5) === Math.floor(j/5) ? 6 : -6},
    LocalTabCrew:{partition:async (pages,intent) => {
      calls.push([intent, pages[0].readableExcerpt]);
      return pages.map(p => Math.floor(p.id/5));
    }}
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../concrete-projects.js'),'utf8'),context);
  const rows = Array.from({length:10}, (_,id) => ({id,doc:{},tab:{id,title:'Title '+id,groupId:-1}}));
  const vectors = new Map(rows.map(r => [r.tab.title,{foundation:[1]}]));
  const input = {rows,usage:{},reserved:[],makeName:members => members[0].id < 5 ? 'CAD' : 'Audio'};
  const review = options => context.LocalConcreteProjects.reviewTitles(input,[],{vectors,...options});
  const decisions = await review({});
  assert.deepEqual(Array.from(decisions, p => p.project),[...Array(5).fill('CAD'),...Array(5).fill('Audio')]);
  assert.deepEqual(calls,[]);
  await review({sortingIntent:'Sort by subject'});
  await review({readableBodies:new Map([[0,'Gear design']])});
  assert.deepEqual(calls,[['Sort by subject',null],[undefined,'Gear design']]);
});

test('a second review maps reversed rows back to the original tabs and retains the first pass on failure', async () => {
  const rows = ['one','two','three','four','five'].map((title,id) => ({
    id,tab:{id,title,url:'https://example.org/'+id,groupId:-1},doc:{}
  }));
  for (const second of [[4,4,7,7,7],null]) {
    const calls = [];
    const context = {
      WindowReviewWeights:{vote:4,cutoff:0,order:{conflict:.05,vote:5,fraction:1,cutoff:0}},
      PublicTabAffinity:{encode:() => ({vector:[1]}),windowScorer:() => () => -1},
      LocalTabCrew:{partition:async (pages,intent) => {
        calls.push([pages.map(p => p.id).join(','),intent]);
        return calls.length === 1 ? [0,0,0,0,0] : second;
      }}
    };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../concrete-projects.js'),'utf8'),context);
    const picks = await context.LocalConcreteProjects.reviewTitles({
      rows,usage:{},reserved:[],makeName:members => 'Topic '+members[0].id
    },[],{sortingIntent:'Group by project',vectors:new Map(rows.map(r => [r.tab.title,{foundation:[1]}]))});
    assert.deepEqual(calls,[['0,1,2,3,4','Group by project'],['4,3,2,1,0','Group by project']]);
    const byId = new Map(picks.map(p => [p.tabId,p.project]));
    for (const a of rows) for (const b of rows) {
      assert.equal(byId.get(a.id)===byId.get(b.id),second ? (a.id<3)===(b.id<3) : true);
    }
    assert.equal(byId.size,5);
  }
});
