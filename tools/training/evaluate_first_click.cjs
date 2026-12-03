// A first click starts with zero native groups. Count every unordered pair,
// including missed pairs and unrelated tabs combined by a broad group name.
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {readFileSync, writeFileSync} = require('node:fs');
const {join, resolve} = require('node:path');
const {sample, makeWindow, summary, scoreWindow, runPlanner, plannerAssets, readRows, root} = require('./evaluate_windows.cjs');

function illustrativeWindows() {
  const examples = JSON.parse(readFileSync(join(__dirname, 'first-click-examples.json'))).map(scene => {
    const pages = [...scene.groups.flat(), ...scene.alone].sort((a,b) => a[0].localeCompare(b[0]));
    const truth = new Map();
    const tabs = pages.map((record,i) => {
      const [url,title,pageContent] = record;
      const group = scene.groups.findIndex(members => members.includes(record));
      if (group >= 0) truth.set(i+1, group);
      return {id:i+1, windowId:1, groupId:-1, url, title, pageContent};
    });
    return {id:scene.scenario, truth, input:{tabs,groups:[],usage:{}}};
  });
  const reserved = JSON.parse(readFileSync(join(__dirname,'data/transfer/handwritten.json')));
  const docs = new Map(reserved.documents.map(d => [d.id,d]));
  return examples.concat(reserved.versions.map(window => makeWindow(window,docs)));
}

function relatedTabCoverage(scenarios, choices, includeTab = () => true, includePeer = () => true) {
  let relatedTabs = 0, withCorrectCompanion = 0, groupedTabs = 0, withUnrelatedCompanion = 0;
  let withOnlyCorrectCompanions = 0, withEveryCorrectCompanionOnly = 0;
  for (const [i, w] of scenarios.entries()) {
    const predicted = new Map();
    for (const p of choices[i]) if (!predicted.has(p.tabId)) predicted.set(p.tabId, p.project);
    for (const a of w.input.tabs) {
      if (!includeTab(w, a.id)) continue;
      let hasPeer = false, correct = false, placed = false, unrelated = false, missed = false;
      for (const b of w.input.tabs) if (b.id !== a.id && includePeer(w, b.id)) {
        const together = predicted.has(a.id) && predicted.get(a.id) === predicted.get(b.id);
        const intended = w.truth.has(a.id) && w.truth.get(a.id) === w.truth.get(b.id);
        hasPeer ||= intended;
        correct ||= intended && together;
        missed ||= intended && !together;
        placed ||= together;
        unrelated ||= !intended && together;
      }
      relatedTabs += Number(hasPeer);
      withCorrectCompanion += Number(correct);
      groupedTabs += Number(placed);
      withUnrelatedCompanion += Number(unrelated);
      withOnlyCorrectCompanions += Number(correct && !unrelated);
      withEveryCorrectCompanionOnly += Number(correct && !unrelated && !missed);
    }
  }
  return {relatedTabs, withCorrectCompanion, groupedTabs, withUnrelatedCompanion,
    withOnlyCorrectCompanions, withEveryCorrectCompanionOnly};
}

async function evaluate(split, output, directory = root) {
  assert.ok(['validation', 'test'].includes(split), 'Choose validation or test');
  const docs = new Map(readRows('transfer/documents.jsonl.gz').map(d => [d.id,d]));
  const scenarios = readRows('transfer/versions.jsonl.gz').filter(d => d.split === split)
    .map(row => makeWindow(row, docs));
  const historical = split === 'test' ? sample() : [];
  if (historical.length) {
    const previous = JSON.parse(readFileSync(join(__dirname,'versions-planner-benchmark.json')));
    const content = JSON.stringify(historical.map(w => w.input));
    assert.equal(createHash('sha256').update(content).digest('hex'), previous.input_sha256);
  }
  const examples = split === 'test' ? illustrativeWindows() : [];
  const all = [...scenarios, ...historical, ...examples];
  const {choices, ...identity} = await runPlanner(join(directory, 'vendor/minilm/model_quantized.onnx'), all,
    plannerAssets(directory), directory, split === 'test', output);
  const measures = {};
  const results = all.map((w,i) => scoreWindow(w, choices[i]));
  for (const [name, rows] of Object.entries({
    general: results.slice(0,scenarios.length).filter((r,i) => scenarios[i].family === 'general'),
    emailWindows: results.slice(0,scenarios.length).filter((r,i) => scenarios[i].family === 'email'),
    emailToReference: scenarios.flatMap((w,i) => w.family !== 'email' ? [] : [scoreWindow(w, choices[i], (a,b) => {
      const left = w.types[a-1], right = w.types[b-1];
      return (left === 'email') !== (right === 'email') && left !== 'mailbox' && right !== 'mailbox';
    })]),
    ...(historical.length ? {previouslyReported96: results.slice(scenarios.length,scenarios.length+historical.length)} : {})
  })) {
    assert.equal(rows.length, name === 'general' ? 1000 : name === 'previouslyReported96' ? 96 : 200);
    measures[name] = {windows: rows.length,...summary(rows)};
  }
  const coverage = relatedTabCoverage(scenarios,choices);
  const emailCoverage = relatedTabCoverage(scenarios, choices,
    (w,id) => w.family === 'email' && w.types[id-1] === 'email',
    (w,id) => !['email','mailbox'].includes(w.types[id-1]));
  const byActivity = {};
  for (const state of new Set(scenarios.map(w => w.state))) {
    const rows = scenarios.flatMap((w,i) => w.state === state ? [results[i]] : []);
    byActivity[state] = {windows:rows.length,...summary(rows)};
  }
  let mailboxes = 0, mailboxesGrouped = 0;
  for (const [i,w] of scenarios.entries()) {
    for (const [index,type] of w.types.entries()) if (type === 'mailbox') {
      mailboxes++;
      if (choices[i].some(p => p.tabId === index+1)) mailboxesGrouped++;
    }
  }
  assert.ok(mailboxes > 0);
  const exampleChecks = examples.map((window,i) => {
    const row = scenarios.length+historical.length+i;
    return {...results[row], placements: choices[row].map(p => [window.input.tabs[p.tabId-1].title,p.project])};
  });
  const report = {split, mode:'one pass; empty native groups; all eligible pairs; no group labels provided',
    targets:{pair_precision:0.90,pair_recall:0.90}, ...identity, measures, coverage, emailCoverage, byActivity,
    mailboxes, mailboxesGrouped, exampleChecks, ...(identity.shards ? {perWindow:results} : {})};
  report.allPairTargetsMet = Object.values(measures).every(m => m.micro_precision >= 0.90 && m.micro_recall >= 0.90);
  if (historical.length) {
    const previous = JSON.parse(readFileSync(join(__dirname,'versions-planner-benchmark.json')));
    report.previousRelease = {windows:historical.length, input_sha256:previous.input_sha256,
      precision:previous.scenario_candidate.micro_precision, recall:previous.scenario_candidate.micro_recall};
  }
  writeFileSync(output, JSON.stringify(report,null,2)+'\n');
  for (const [name, s] of Object.entries(measures)) console.log(name, 'precision', s.micro_precision, 'recall', s.micro_recall);
}
module.exports = {illustrativeWindows, relatedTabCoverage};
if (require.main === module) {
  const [, , split, output, directory] = process.argv;
  if (!output) throw Error('Usage: node evaluate_first_click.cjs validation|test output.json [extension-directory]');
  evaluate(split, output, directory && resolve(directory)).catch(error => {console.error(error); process.exitCode = 1;});
}
