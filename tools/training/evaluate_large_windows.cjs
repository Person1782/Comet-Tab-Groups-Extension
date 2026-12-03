// Each mixed window contains one existing user-named group. Score the
// memberships that remain after applying the first new suggestion per tab.
const assert = require('node:assert/strict');
const {writeFileSync} = require('node:fs');
const {join} = require('node:path');
const {readRows, runPlanner, plannerAssets, scoreWindow, summary, root} = require('./evaluate_windows.cjs');

function scenario(window, reverse) {
  const tabs = window.rows.map(({id, groupId, title, url, body}) => ({
    id, groupId, windowId:1, title, url, pageContent:body,
    lastAccessed:1800000000000 - 60000 * window.ages[id],
    ...(window.opens[id] ? {openerTabId:window.opens[id]} : {})
  }));
  if (reverse) tabs.reverse();
  const truth = new Map(window.rows.filter(tab => tab.gt != null).map(tab => [tab.id, tab.gt]));
  return {id:window.id + (reverse ? '-reverse' : ''), truth, suite:window.suite, reverse,
    input:{tabs, groups:window.groups, usage:{edges:window.edges, visits:{}, recent:{}},
      reassessGrouped:true, ownedTabIds:[], subjectGroupIds:[]}};
}

async function evaluate(output) {
  const selected = readRows('large/mixed-windows.jsonl.gz').flatMap(window =>
    [scenario(window, false), scenario(window, true)]);
  const {choices, ...identity} = await runPlanner(join(root, 'vendor/minilm/model_quantized.onnx'),
    selected, plannerAssets(root), root, true);
  const scores = selected.map((w,i) => {
    const groups = new Map(w.input.groups.map(g => [g.id, g.title]));
    const anchors = w.input.tabs.filter(t => groups.has(t.groupId));
    const existing = anchors.map(t => ({tabId:t.id, project:groups.get(t.groupId)}));
    const anchored = new Map(existing.map(p => [p.tabId,p.project]));
    const movedAnchors = choices[i].filter(p => anchored.has(p.tabId) && p.project !== anchored.get(p.tabId));
    assert.equal(movedAnchors.length, 0, 'Moved a user-created group member in ' + w.id);
    const measured = scoreWindow(w, [...choices[i], ...existing]);
    return {...measured, suite:w.suite, reverse:w.reverse, existingMembers:existing.length};
  });
  // The reverse-order runs are a repeat on the same data, scored separately.
  const measures = {};
  for (const suite of new Set(selected.map(s => s.suite))) {
    measures[suite] = {forward:summary(scores.filter(s => s.suite === suite && !s.reverse)),
      reverse:summary(scores.filter(s => s.suite === suite && s.reverse))};
  }
  writeFileSync(output, JSON.stringify({...identity, measures, windows:scores}, null, 2) + '\n');
  console.log(JSON.stringify(measures));
}

if (!process.argv[2]) throw Error('Usage: node evaluate_large_windows.cjs output.json');
evaluate(process.argv[2]).catch(error => {console.error(error); process.exitCode = 1;});
