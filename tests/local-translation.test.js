const {test} = require('node:test');
const assert = require('node:assert/strict');
require('../local-translation.js');
const {create} = globalThis.LocalTabLanguage;

test('sorting can translate two tabs once without changing their live titles or URLs', async () => {
  const calls = [];
  const language = create({detect: async text => text.startsWith('Compte rendu') ? 'fr' : null,
    convert: async (lang, rows) => { calls.push([lang, ...rows]); return rows.map(() => 'Study report. Comparing phantom dose.'); }});
  const a = {id: 1, url: 'https://mail.google.com/mail/u/0/#inbox/1234', title: 'Compte rendu – account@example.invalid – Gmail', pageContent: 'Calcul de dose.'};
  const b = {...a, id: 2};
  const english = {id: 3,url:'https://reading.test',title:'Assigned reading',pageContent:'Required literature.'};
  const result = await language.prepare([a,b,english]);
  assert.deepEqual(calls,[['fr','Compte rendu. Calcul de dose.']]);
  assert.deepEqual(result.map(t=>t.id),[1,2,3]);
  assert.equal(result[0].title,a.title);
  assert.equal(result[1].url,b.url);
  assert.equal(result[0].pageContent,'Study report. Comparing phantom dose.');
  assert.equal(a.pageContent,'Calcul de dose.');
  assert.equal(result[2],english);
  await language.prepare([a,b]);
  assert.equal(calls.length,1);
});

test('private, pinned and browser settings pages never enter language detection', async () => {
  const input = [{title:'x', url:'https://example.test/a', pinned:true}, {title:'x',url:'https://example.test/b',incognito:true}, {title:'x',url:'chrome://settings/'}];
  let calls=0;
  const language=create({detect: async () => { ++calls; return 'es'; }});
  assert.deepEqual(await language.prepare(input),input);
  assert.equal(calls,0);
});

test('an unavailable translation resource preserves the original excerpts and backs off', async () => {
  let attempts=0;
  const language=create({detect:async ()=>'es',convert: async ()=>{++attempts;throw Error('model unavailable');}});
  const tab={url:'https://notes.test/',title:'Tema de la reunión',pageContent:'Texto del correo.'};
  assert.deepEqual(await language.prepare([tab]),[tab]);
  assert.deepEqual(await language.prepare([tab]),[tab]);
  assert.equal(attempts,1);
});

test('a confidently detected Portuguese page retains its wording for the multilingual encoder', async () => {
  const vm=require('node:vm'), fs=require('node:fs');
  const context=vm.createContext({chrome:{i18n:{detectLanguage:async()=>({isReliable:true,languages:[{language:'pt',percentage:100}]})}}});
  vm.runInContext(fs.readFileSync(require.resolve('../local-translation.js'),'utf8'),context);
  let calls=0;
  const language=context.LocalTabLanguage.create({convert: async () => { ++calls; return ['wrong language']; }});
  const tab={url:'https://colegio.example.test',title:'Pesquisa',pageContent:'O que podemos fazer para comparar os dados para a pesquisa?'};
  const result=await language.prepare([tab]);
  assert.equal(calls,0);
  assert.equal(result[0],tab);
});
