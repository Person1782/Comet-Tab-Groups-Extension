const test = require('node:test');
const assert = require('node:assert/strict');
const {reconcile} = require('../interest-groups');

const tab = (id, title, more = {}) => ({id, title, url:'https://example.test/' + id, groupId:-1, ...more});
const choice = (tabId, project, more) => ({tabId, project, ...more});
const names = decisions => Object.fromEntries(decisions.map(p => [p.tabId, p.project]));

test('a hobby keyword does not overwrite separate multi-page tasks', () => {
  const tabs = [tab(1, 'Pasta recipes'), tab(2, 'Cooking photos'),
    tab(3, 'Meal delivery recipes'), tab(4, 'Cooking box prices')];
  const choices = tabs.map(t => choice(t.id, t.id < 3 ? 'Recipe blog' : 'Meal delivery'));
  assert.deepEqual(names(reconcile({tabs}, choices)), names(choices));
});

test('a previously unlisted interest can be recovered from either project names or headings', () => {
  const tabs = [tab(1, 'Marquetry patterns'), tab(2, 'Marquetry tools')];
  for (const decisions of [[], [choice(1, 'Marquetry patterns'), choice(2, 'Marquetry tools')]]) {
    assert.deepEqual(names(reconcile({tabs}, decisions)), {1:'Marquetry', 2:'Marquetry'});
  }
});

test('different projects with purchases at the same store remain distinct', () => {
  const tabs = ['VEX robotics tension cord', 'VEX winch', 'Conrad challenge camera', 'Conrad project sensor']
    .map((title, i) => tab(i + 1, title));
  assert.deepEqual(names(reconcile({tabs}, tabs.map(t => choice(t.id, 'Shopping')))),
    {1:'VEX', 2:'VEX', 3:'Conrad', 4:'Conrad'});
});

test('a class and a hobby with the same title stay distinct while a neutral tab needs direct support', () => {
  const tabs = [
    tab(1, 'Chess class'), tab(2, 'Annotated positions', {pageContent:'Our chess class is on Thursdays.'}),
    tab(3, 'Chess for fun'), tab(4, 'Chess club', {pageContent:'Our weekend club plays in the park.'}),
    tab(5, 'Chess glossary'), tab(6, 'Chess openings')
  ];
  const choices = tabs.map(t => choice(t.id,'Chess'));
  const result = names(reconcile({tabs,usage:{edges:{'1:6':5,'3:6':0.5}}}, choices));
  assert.deepEqual(result,{1:'Chess class',2:'Chess class',3:'Chess',4:'Chess',6:'Chess class'});
});

test('opposed direct switches cannot bridge school and personal tabs', () => {
  const tabs = [tab(1, 'Chess class'), tab(2, 'Chess homework'), tab(3, 'Chess hobby'), tab(4, 'Weekend chess'), tab(5,'Chess openings')];
  const choices = tabs.map(t => choice(t.id,'Chess'));
  assert.equal(reconcile({tabs,usage:{edges:{'1:5':3,'3:5':5}}}, choices).some(p => p.tabId === 5),false);
});

test('merging leisure reading respects the assigned reading category', () => {
  const tabs = [
    tab(1,'Chapter questions', {pageContent:'A class handout for chapter three.'}),tab(2,'Comprehension check'),
    tab(3,'Community book club'),tab(4,'A novel for the flight'),tab(5,'Book club picks')
  ];
  const choices = ['Reading','Reading','Book club','Outside reading','Book club'].map((p, i) => choice(i + 1,p));
  const result = names(reconcile({tabs}, choices));
  assert.equal(result[1],result[2]);
  assert.equal(result[3],result[4]);
  assert.notEqual(result[1],result[3]);
});

test('a single boilerplate hobby mention cannot rehome an unrelated project or unmatched Gmail', () => {
  const tabs = [
    tab(1, 'Device firmware', {pageContent:'Footer: photography.'}),tab(2,'Device boot sequence'),
    tab(3,'Weekend photography walk'),tab(4,'Photography portfolio'),
    tab(5,'Photography newsletter',{url:'https://mail.google.com/mail/u/0/#inbox/example'})
  ];
  const result = names(reconcile({tabs}, [choice(1,'Firmware'),choice(2,'Firmware'),choice(3,'Photography club'),choice(4,'Photography gear')]));
  assert.deepEqual(result,{1:'Firmware',2:'Firmware',3:'Photography',4:'Photography'});
});

test('a verified email cannot be redirected to an opposite-purpose destination', () => {
  const tabs = [tab(1, 'Homework: chess assignment', {url:'https://mail.google.com/mail/u/0/#inbox/test'}),
    tab(2,'Personal chess practice',{groupId:7}),tab(3,'Chess hobby',{groupId:7})];
  const verified = choice(1,'Chess',{verifiedThreadMove:true});
  const input = {tabs,groups:[{id:7,title:'Chess',color:'grey'}],subjectGroupIds:[7]};
  assert.deepEqual(reconcile(input,[verified]),[]);
  tabs[0] = {...tabs[0],title:'Weekend chess plans'};
  assert.deepEqual(reconcile(input,[verified]),[verified]);
});

test('identical generic proposals cannot bridge unrelated school and personal interests', () => {
  const tabs = [tab(1,'Chess class'),tab(2,'Weekend photography')];
  assert.deepEqual(reconcile({tabs}, tabs.map(t => choice(t.id,'General'))), []);
});

test('incidental words do not create a shared interest across unrelated activities', () => {
  const tabs = [tab(1,'Chess openings'),tab(2,'Manatee migration survey'),tab(3,'Chess tactics')];
  const result = names(reconcile({tabs}, [choice(1,'Research'),choice(2,'Research'),choice(3,'Chess tactics')]));
  assert.equal(result[1],result[3]);
  assert.notEqual(result[2],result[3]);
  assert.deepEqual(reconcile({tabs:[tab(1,'Movie marathon this weekend'),tab(2,'Marathon training for my first road race')]},[]),[]);
});

test('hobby classes stay personal and a software class is not evidence of school', () => {
  const tabs = [tab(1,'Photography class for fun this weekend'),tab(2,'My personal photography album'),
    tab(3,'Weekend photography homework for my instructor'),tab(4,'Photography class handout')];
  const result = names(reconcile({tabs}, tabs.map(t => choice(t.id,'Photography'))));
  assert.deepEqual(result,{1:'Photography',2:'Photography',3:'Photography class',4:'Photography class'});
  const programming = [tab(1,'Tutorial: public class ThreadPool'),tab(2,'ThreadPool hobby project')];
  const choices = programming.map(t => choice(t.id,'ThreadPool'));
  assert.deepEqual(reconcile({tabs:programming},choices),choices);
});

test('invalid recommendations are ignored and the first valid proposal per tab wins', () => {
  const tabs = [tab(1,'Opaque heading'),tab(2,'Other heading')];
  const choices = [null,{tabId:1,project:{}},choice(1,'   '),choice(1,'Maps'),choice(1,'Geology'),choice(2,'Maps')];
  assert.deepEqual(names(reconcile({tabs},choices)),{1:'Maps',2:'Maps'});
});

test('a generated leisure group named Reading cannot become assigned reading on the next click', () => {
  const tabs = [
    tab(1,'Assigned reading: chapter one',{groupId:10}),tab(2,'Assigned reading: chapter two',{groupId:10}),
    tab(3,'Chapter bookmarks',{groupId:20}),tab(4,'Book recommendations',{groupId:20})
  ];
  const input = {tabs,groups:[{id:10,title:'Reading class'}, {id:20,title:'Reading'}],subjectGroupIds:[10,20]};
  assert.deepEqual(reconcile(input,[]),[]);
  input.interestContexts = new Map([[1,'school'],[2,'school'],[3,'personal'],[4,'personal']]);
  assert.deepEqual(reconcile(input,[]),[]);
  assert.deepEqual(reconcile(input,tabs.map(t=>choice(t.id,'Reading'))),[]);
});

test('current coursework evidence supersedes a stored leisure context', () => {
  const tabs = [tab(1,'Chess homework'),tab(2,'Chess class assignment'),tab(3,'Chess hobby'),tab(4,'Chess for fun')];
  const input = {tabs,interestContexts:new Map(tabs.map(t=>[t.id,'personal']))};
  assert.deepEqual(names(reconcile(input,tabs.map(t=>choice(t.id,'Chess')))),
    {1:'Chess class',2:'Chess class',3:'Chess',4:'Chess'});
});
