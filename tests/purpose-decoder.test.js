const {test} = require('node:test');
const assert = require('node:assert/strict');

require('../vendor/minilm/purpose-decoder.js');
const {partition, maxDenseTabs} = globalThis.LocalPurposeDecoder;

function edge(i, j, shared) {
  return shared
    ? {i, j, gap: 0, agreement: 0.99, same: true, raw: 0.85, metric: 0.88, words: 0.68, switches: 4, opener: true}
    : {i, j, gap: -0.8, agreement: 0.005, same: false, raw: 0.06, metric: -0.12, words: 0, switches: 0, opener: false};
}

test('dense grouping preserves the two independent projects', () => {
  const edges = [];
  for (let i = 0; i < 4; i++) {
    for (let j = i + 1; j < 4; j++) edges.push(edge(i, j, (i & 1) === (j & 1)));
  }
  const groups = partition(4, edges);
  assert.equal(groups[0], groups[2]);
  assert.equal(groups[1], groups[3]);
  assert.notEqual(groups[0], groups[1]);
});

test('sparse grouping follows shortlisted cross-site links through the end of a 1,000-tab window', () => {
  const edges = [];
  const left = [7, 347, 996], right = [9, 546, 999];
  for (const group of [left, right]) {
    for (let a = 0; a < group.length; a++) {
      for (let b = a+1; b < group.length; b++) edges.push(edge(group[a], group[b], true));
    }
  }
  for (const i of left) for (const j of right) edges.push(edge(i, j, false));
  const groups = partition(1000, edges);
  assert.equal(groups.length, 1000);
  assert.equal(new Set(left.map((i) => groups[i])).size, 1);
  assert.equal(new Set(right.map((i) => groups[i])).size, 1);
  assert.notEqual(groups[7], groups[999]);
  assert.equal(new Set(groups).size, 996);
});

test('missing sparse links cannot join unrelated components of a large window', () => {
  const count = 300;
  const edges = [];
  for (let i = 0; i < count - 1; i++) edges.push(edge(i, i + 1, true));
  const groups = partition(count, edges);
  assert.ok(groups.length === count && new Set(groups).size > 8);
  assert.notEqual(groups[0], groups[count-1]);
});

test('an isolated tab needs independent support from multiple members of its destination', () => {
  const anchors = [
    {...edge(2, 10, true), metric: 0.92},
    {...edge(2, 15, true), metric: 0.88},
    {...edge(10, 15, true), metric: 0.92},
  ];
  const first = {i: 95, j: 2, metric: 0.2, raw: 0.15, words: 0.14, switches: 0.6,
    opener: true, agreement: 0.65, gap: -0.18, same: false};
  const second = {...first, j: 10, metric: 0.15, raw: 0.175, words: 0.07, switches: 0.42, opener: false};
  const insufficient = partition(100, [...anchors, first]);
  assert.notEqual(insufficient[95], insufficient[2]);
  const connected = partition(100, [...anchors, first, second]);
  assert.equal(connected[95], connected[2]);
  assert.equal(connected[2], connected[15]);
  assert.equal(new Set(connected).size, 97);
});

test('malformed, over-budget, and partial dense evidence returns control to the existing classifier', () => {
  assert.equal(partition(4, [edge(0, 1, true)]), null);
  assert.equal(partition(2, [null]), null);
  assert.equal(partition(3, [edge(0,1,true), edge(1,0,true), edge(0,2,false)]), null);
  assert.equal(partition(97, [edge(90,90,true)]), null);
  assert.equal(partition(97, new Array(maxDenseTabs * 97 + 1)), null);
  assert.equal(partition(97, [edge(96,95,true),edge(95,96,true)]), null);
  assert.deepEqual(partition(76, []), Array.from({length:76}, (_,i) => i));
});

test('thread review abstains when the only open references are unrelated', () => {
  const edges = [];
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < i; j++) edges.push(edge(i, j, i > 0 && j > 0));
  }
  const groups = partition(4, edges, [true, false, false, false]);
  assert.notEqual(groups[0], groups[1]);
  assert.deepEqual(groups.slice(1), [groups[1], groups[1], groups[1]]);
  assert.deepEqual(partition(4, edges, [true,true,true,true]), partition(4, edges));
});

test('every optional dense move preserves all members of an anchored native group', () => {
  let state = 281998;
  function random() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  }
  for (let trial = 0; trial < 30; trial++) {
    const n = 12, edges = [];
    for (let i = 1; i < n; i++) for (let j = 0; j < i; j++) {
      edges.push({i,j, raw:random(), metric:random(), words:random()*.5, gap:-random(),
        same:random()>.7, agreement:random(), switches:random(), opener:random()>.9});
    }
    const old = partition(n, edges);
    const anchor = trial % n;
    const nativeFlags = Array.from({length:n}, (_,i)=>i===anchor);
    for (const mail of [new Array(n).fill(false), Array.from({length:n},(_,i)=>i%3===0)]) {
      const next = partition(n, edges, mail, nativeFlags);
      for (let i = 0; i < n; i++) assert.equal(next[i]===next[anchor], old[i]===old[anchor]);
    }
  }
});
