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

test('Portuguese excerpts are translated locally and a different detected language is preserved', async () => {
  const vm = require('node:vm'), fs = require('node:fs');
  let code = 'pt-BR';
  const detectLanguage = async () => ({isReliable:true, languages:[{language:code, percentage:100}]});
  const context = vm.createContext({chrome:{i18n:{detectLanguage}}});
  vm.runInContext(fs.readFileSync(require.resolve('../local-translation.js'), 'utf8'), context);
  const languages = [];
  const prepare = () => context.LocalTabLanguage.create({convert: async (lang, rows) => {
    languages.push(lang);
    return rows.map(() => 'Comparing the measured dose.');
  }});
  const tab = {url:'https://reading.test/notes', title:'Pesquisa', pageContent:'Como comparar os dados da pesquisa?'};
  const result = await prepare().prepare([tab]);
  assert.equal(result[0].pageContent, 'Comparing the measured dose.');
  assert.equal(result[0].title, tab.title);
  code = 'it';
  assert.equal((await prepare().prepare([tab]))[0], tab);
  assert.deepEqual(languages, ['pt']);
});
