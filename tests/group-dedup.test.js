const test = require('node:test');
const assert = require('node:assert/strict');
const { urlKey, areDuplicateGroups, mergeGroups, coalesceGroups } = require('../group-dedup');

const page = (name) => `https://example.com/${name}`;
const group = (id, urls, title = id) => ({
  id, title, color: 'blue', collapsed: false,
  tabs: urls.map((url, index) => ({ title: `${id} tab ${index}`, url }))
});
const urls = (entry) => entry.tabs.map((tab) => tab.url);
function multiplicities(entries) {
  const result = new Map();
  for (const url of entries) {
    const key = new URL(url).href;
    result.set(key, (result.get(key) ?? 0) + 1);
  }
  return result;
}
function assertUnion(actual, inputs) {
  const expected = new Map();
  for (const input of inputs) {
    for (const [key, count] of multiplicities(urls(input))) {
      expected.set(key, Math.max(count, expected.get(key) ?? 0));
    }
  }
  assert.deepEqual(multiplicities(urls(actual)), expected);
}
function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}
function shuffled(values, next) {
  const result = values.slice();
  for (let index = result.length - 1; index > 0; index -= 1) {
    const other = Math.floor(next() * (index + 1));
    [result[index], result[other]] = [result[other], result[index]];
  }
  return result;
}

test('URL normalization retains semantic path, protocol, query, fragment, and credentials differences', () => {
  assert.equal(urlKey('https://EXAMPLE.com:443'), 'https://example.com/');
  for (const [left, right] of [
    ['https://example.com/a', 'https://example.com/a/'],
    ['http://example.com/', 'https://example.com/'],
    ['https://example.com/?a=1&b=2', 'https://example.com/?b=2&a=1'],
    ['https://example.com/#one', 'https://example.com/#two'],
    ['https://alice@example.com/', 'https://bob@example.com/'],
    ['https://example.com/A', 'https://example.com/a']
  ]) assert.notEqual(urlKey(left), urlKey(right));
});

test('empty or malformed groups are not silently consolidated', () => {
  for (const value of [null, {}, [], { tabs: [] }, { tabs: [null] }, { tabs: [{ url: '' }] }]) {
    assert.equal(areDuplicateGroups(value, value), false);
  }
  const invalid = [null, { id: 'missing-tabs' }, group('', [page('one')]), group('duplicate', [page('one')]), group('duplicate', [page('one')])];
  assert.deepEqual(coalesceGroups(invalid).groups, invalid);
});

test('equivalent browser URL spellings consolidate without erasing intentional repeated tabs', () => {
  const first = group('first', ['https://EXAMPLE.com:443', 'https://example.com/']);
  const second = group('second', ['https://example.com/']);
  assert.equal(areDuplicateGroups(first, second), false, 'half the occurrences differ');
  const merged = mergeGroups(first, second);
  assert.deepEqual(urls(merged), urls(first));
  assertUnion(merged, [first, second]);
});

test('invalid optional provenance cannot broaden a match or throw', () => {
  const left = group('left', [page('one'), page('two'), page('three')], 'Research');
  const right = group('right', [page('one'), page('two'), page('four')], 'Research');
  for (const dedupBasis of [null, [], {}, { urls: [], maxSize: 0, title: '' },
    { urls: [page('missing')], maxSize: 3, title: 'research' },
    { urls: [page('one'), page('one')], maxSize: 3, title: 'research' },
    { urls: [page('one')], maxSize: 4, title: 'research' },
    { urls: [null], maxSize: 3, title: 'research' }]) {
    const entry = { ...left, dedupBasis };
    assert.equal(areDuplicateGroups(entry, right), false);
    assert.deepEqual(coalesceGroups([entry, right]).groups, [entry, right]);
    const exact = group('exact', urls(entry));
    assert.equal(areDuplicateGroups(entry, exact), true);
    assertUnion(mergeGroups(entry, exact), [entry, exact]);
  }
});

test('a forced lineage union with no common URLs cannot start approximate merge chains', () => {
  const merged = mergeGroups(group('one', [page('a'), page('b')]), group('two', [page('c'), page('d')]));
  const similarUnion = group('three', [page('a'), page('b'), page('c'), page('e')]);
  assert.equal(areDuplicateGroups(merged, similarUnion), false);
  assertUnion(merged, [group('one', [page('a'), page('b')]), group('two', [page('c'), page('d')])]);
});

test('all survivor aliases resolve to surviving IDs, including reserved object property names', () => {
  const inputs = ['__proto__', 'constructor', 'toString'].map((id) => group(id, [page('same')]));
  const result = coalesceGroups(inputs);
  assert.deepEqual(result.groups.map((entry) => entry.id), ['__proto__']);
  assert.equal(result.aliases.get('constructor'), '__proto__');
  assert.equal(result.aliases.get('toString'), '__proto__');
  assert.deepEqual([...result.mergedIds], ['__proto__']);
});

// Each seed varies sizes, overlap boundaries, URL values, duplicate counts,
// ordering, and metadata. Assertions use preservation and identity invariants,
// including JSON round trips to model repeated durable storage/restarts.
for (let seed = 1; seed <= 100; seed += 1) {
  const next = random(seed);
  const count = 5 + Math.floor(next() * 56);
  const unique = (prefix, size) => Array.from({ length: size }, (_, index) => page(`${seed}/${prefix}/${index}`));

  test(`generated exact duplicate permutation and immutability ${seed}`, () => {
    const entries = unique('exact', count);
    const left = group('left', entries, `First ${seed}`);
    const right = group('right', shuffled(entries, next), `Second ${seed}`);
    const input = [left, right];
    const before = structuredClone(input);
    const result = coalesceGroups(input);
    assert.equal(result.groups.length, 1);
    assert.equal(result.groups[0].id, 'left');
    assert.deepEqual(urls(result.groups[0]), entries);
    assertUnion(result.groups[0], input);
    assert.deepEqual(input, before);
    assert.equal(result.aliases.get('right'), 'left');
  });

  test(`generated near duplicate at 80 percent boundary ${seed}`, () => {
    const sharedCount = Math.ceil(count * 0.8);
    const shared = unique('shared', sharedCount);
    const left = group('left', shuffled(shared.concat(unique('left-only', count - sharedCount)), next));
    const right = group('right', shuffled(shared.concat(unique('right-only', count - sharedCount)), next));
    assert.equal(areDuplicateGroups(left, right), true);
    assert.equal(areDuplicateGroups(right, left), true);
    const result = coalesceGroups([left, right]);
    assert.equal(result.groups.length, 1);
    assertUnion(result.groups[0], [left, right]);
    assert.deepEqual(urls(result.groups[0]).slice(0, count), urls(left));
  });

  test(`generated below overlap threshold keeps groups separate ${seed}`, () => {
    const sharedCount = Math.ceil(count * 0.8) - 1;
    const shared = unique('shared', sharedCount);
    const left = group('left', shared.concat(unique('left-only', count - sharedCount)));
    const right = group('right', shared.concat(unique('right-only', count - sharedCount)));
    assert.equal(areDuplicateGroups(left, right), false);
    assert.equal(areDuplicateGroups(right, left), false);
    assert.deepEqual(coalesceGroups([left, right]).groups, [left, right]);
  });

  test(`generated same title one-tab differences consolidate ${seed}`, () => {
    const smallCount = 3 + seed % 2;
    const common = unique('small-common', smallCount - 1);
    const left = group('left', common.concat(unique('left', 1)), '  My  Research  ');
    const right = group('right', shuffled(common.concat(unique('right', 1)), next), 'my research');
    assert.equal(areDuplicateGroups(left, right), true);
    const result = coalesceGroups([left, right]);
    assert.equal(result.groups.length, 1);
    assertUnion(result.groups[0], [left, right]);
  });

  test(`generated same title unrelated content stays separate ${seed}`, () => {
    const common = unique('homepage', 1);
    const left = group('left', common.concat(unique('left', count)), 'Work');
    const right = group('right', common.concat(unique('right', count)), 'Work');
    assert.equal(areDuplicateGroups(left, right), false);
    assert.deepEqual(coalesceGroups([left, right]).groups, [left, right]);
  });

  test(`generated singleton subset cannot absorb a different small group ${seed}`, () => {
    const left = group('left', unique('shared', 1), 'Work');
    const right = group('right', urls(left).concat(unique('other', 1)), 'Work');
    assert.equal(areDuplicateGroups(left, right), false);
    assert.equal(areDuplicateGroups(right, left), false);
  });

  test(`generated invalid URL input preserves both entries ${seed}`, () => {
    const left = group('left', unique('valid', count), 'Work');
    const right = structuredClone(left);
    right.id = 'right';
    right.tabs[seed % count].url = ['', 'not a URL', 'https://[broken', 'https://', '   '][seed % 5];
    assert.equal(areDuplicateGroups(left, right), false);
    assert.deepEqual(coalesceGroups([left, right]).groups, [left, right]);
  });

  test(`generated query parameters retain distinct documents ${seed}`, () => {
    const left = group('left', [page(`document?id=${seed}&revision=${seed + 1}`)]);
    const right = group('right', [page(`document?id=${seed}&revision=${seed + 2}`)]);
    assert.equal(areDuplicateGroups(left, right), false);
    assertUnion(mergeGroups(left, right), [left, right]);
  });

  test(`generated fragment routes retain distinct documents ${seed}`, () => {
    const left = group('left', [page(`app#/document/${seed}`)]);
    const right = group('right', [page(`app#/document/${seed + 1}`)]);
    assert.equal(areDuplicateGroups(left, right), false);
    assertUnion(mergeGroups(left, right), [left, right]);
  });

  test(`generated duplicate tab multiplicity uses maximum rather than sum ${seed}`, () => {
    const repetitions = 5 + seed % 20;
    const left = group('left', Array(repetitions).fill(page(`repeat/${seed}`)));
    const right = group('right', Array(repetitions + 1).fill(page(`repeat/${seed}`)));
    const result = coalesceGroups([left, right]);
    assert.equal(result.groups.length, 1);
    assert.equal(result.groups[0].tabs.length, repetitions + 1);
    assertUnion(result.groups[0], [left, right]);
  });

  test(`generated permutations prevent transitive overlap chains ${seed}`, () => {
    const entries = unique('chain', 7);
    const inputs = [group('a', entries.slice(0, 5)), group('b', entries.slice(1, 6)), group('c', entries.slice(2, 7))];
    for (const permutation of [inputs, [inputs[0], inputs[2], inputs[1]], [inputs[1], inputs[0], inputs[2]],
      [inputs[1], inputs[2], inputs[0]], [inputs[2], inputs[0], inputs[1]], [inputs[2], inputs[1], inputs[0]]]) {
      const result = coalesceGroups(permutation);
      assert.equal(result.groups.length, 2);
      assert.equal(coalesceGroups(JSON.parse(JSON.stringify(result.groups))).groups.length, 2);
      for (const entry of result.groups) {
        const members = inputs.filter((input) => input.id === entry.id || result.aliases.get(input.id) === entry.id);
        assertUnion(entry, members);
        for (const member of members) for (const other of members) assert.equal(areDuplicateGroups(member, other), true);
      }
    }
  });

  test(`generated coalescing is durable, idempotent, and preserves every URL ${seed}`, () => {
    const common = unique('core', 8);
    const inputs = Array.from({ length: 5 }, (_, index) => group(`g${index}`,
      shuffled(common.concat(unique(`variant-${index}`, 2)), next), `Research ${seed}`));
    inputs.push(group('unrelated', unique('unrelated', count), `Research ${seed}`));
    const result = coalesceGroups(shuffled(inputs, next));
    assert.equal(result.groups.length, 2);
    const restored = JSON.parse(JSON.stringify(result.groups));
    const again = coalesceGroups(restored);
    assert.deepEqual(again.groups, restored);
    assert.equal(again.aliases.size, 0);
    assert.equal(again.mergedIds.size, 0);
    const merged = result.groups.find((entry) => entry.id !== 'unrelated');
    assertUnion(merged, inputs.filter((entry) => entry.id !== 'unrelated'));
    assert.equal(merged.tabs.length, 18);
    for (const input of inputs) {
      const survivor = result.aliases.get(input.id) ?? input.id;
      assert.ok(result.groups.some((entry) => entry.id === survivor));
    }
  });
}
