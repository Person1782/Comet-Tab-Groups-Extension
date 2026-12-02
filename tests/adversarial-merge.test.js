const test = require('node:test');
const assert = require('node:assert/strict');
const { urlKey, areDuplicateGroups, mergeGroups, coalesceGroups } = require('../group-dedup');

const url = (name) => `https://example.com/${name}`;
const group = (id, urls, title = id) => ({ id, title, color: 'blue', collapsed: false,
  tabs: urls.map((address, index) => ({ url: address, title: `${id} ${index}` })) });
const addresses = (entry) => entry.tabs.map((tab) => tab.url);
const pages = (count, start = 0) => Array.from({ length: count }, (_, index) => url(`document-${index + start}`));
const roundTrip = (value) => JSON.parse(JSON.stringify(value));
function bag(values) {
  const result = new Map();
  for (const value of values) {
    const key = new URL(value).href;
    result.set(key, (result.get(key) ?? 0) + 1);
  }
  return result;
}
function assertUnion(actual, members) {
  const expected = new Map();
  for (const member of members) for (const [key, count] of bag(addresses(member))) {
    expected.set(key, Math.max(expected.get(key) ?? 0, count));
  }
  assert.deepEqual(bag(addresses(actual)), expected);
}
function assertArchivePreserved(result, inputs) {
  const survivors = new Set(result.groups.map((entry) => entry.id));
  assert.equal(survivors.size, result.groups.length);
  for (const input of inputs) assert.ok(survivors.has(result.aliases.get(input.id) ?? input.id));
  for (const [removed, survivor] of result.aliases) {
    assert.ok(!survivors.has(removed));
    assert.ok(survivors.has(survivor));
  }
  for (const entry of result.groups) {
    const members = inputs.filter((input) => input.id === entry.id || result.aliases.get(input.id) === entry.id);
    assertUnion(entry, members);
    const primary = inputs.find((input) => input.id === entry.id);
    assert.deepEqual(addresses(entry).slice(0, primary.tabs.length), addresses(primary));
  }
  const restored = roundTrip(result.groups);
  const repeated = coalesceGroups(restored);
  assert.deepEqual(repeated.groups, restored);
  assert.equal(repeated.aliases.size, 0);
}
function rng(seed) {
  let state = seed >>> 0;
  return () => ((state = (Math.imul(state, 1103515245) + 12345) >>> 0) / 0x100000000);
}
function shuffle(values, next) {
  const result = values.slice();
  for (let index = result.length - 1; index > 0; index -= 1) {
    const other = Math.floor(next() * (index + 1));
    [result[index], result[other]] = [result[other], result[index]];
  }
  return result;
}
function freeze(value) {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
}

// Exactly 20 independent behavioral families with 99 deterministic structural
// variants each. These add 1,980 cases; focused regressions add the other 20.
for (let seed = 1; seed <= 99; seed += 1) {
  test(`adversarial exact mixed-scheme multisets ${seed}`, () => {
    const next = rng(0x5f3759df + seed * 97 + 1);
    const schemes = ['https://example.com/', 'http://example.com:80/', 'file:///tmp/', 'chrome://settings/',
      'comet://extensions/', 'data:text/plain,', 'https://user:pass@example.com/', 'https://xn--bcher-kva.example/'];
    const list = Array.from({ length: 2 + seed % 21 }, (_, index) => `${schemes[index % schemes.length]}${index % (1 + seed % 11)}`);
    const inputs = [group('primary', list, 'First'), group('secondary', shuffle(list, next), 'Second')];
    const result = coalesceGroups(inputs);
    assert.equal(result.groups.length, 1);
    assertArchivePreserved(result, inputs);
  });

  test(`adversarial just-below asymmetric overlap boundary ${seed}`, () => {
    const largest = seed + 4;
    const shared = Math.ceil(largest * 4 / 5) - 1;
    const inputs = [group('left', pages(largest)), group('right', pages(shared).concat(pages(seed % 3, 1000)))];
    assert.equal(areDuplicateGroups(...inputs), false);
    assert.equal(areDuplicateGroups(inputs[1], inputs[0]), false);
    assertArchivePreserved(coalesceGroups(inputs), inputs);
  });

  test(`adversarial exact-eighty-percent asymmetric overlap ${seed}`, () => {
    const largest = (1 + seed % 33) * 5;
    const shared = largest * 4 / 5;
    const inputs = [group('left', pages(largest)), group('right', pages(shared).concat(pages(seed % (largest - shared + 1), 1000)))];
    assert.equal(areDuplicateGroups(...inputs), true);
    const result = coalesceGroups(inputs);
    assert.equal(result.groups.length, 1);
    assertArchivePreserved(result, inputs);
  });

  test(`adversarial normalized-title small multiset exception ${seed}`, () => {
    const spellings = [['  Research\tNotes ', 'research notes'], ['\nWORK\u00a0TABS\t', 'work tabs'],
      ['旅行  計画', '旅行 計画'], ['  CAFÉ\n', 'café'], ['\u2003Alpha\u2003Beta', 'alpha beta']];
    const [leftTitle, rightTitle] = spellings[seed % spellings.length];
    const shared = seed % 2 ? [url(`common-${seed % 7}`), url(`common-${seed % 7}`)] : pages(2, seed % 9);
    const inputs = [group('left', shared.concat(url('left-only')), leftTitle),
      group('right', shared.concat(url('right-only')), rightTitle)];
    assert.equal(areDuplicateGroups(...inputs), true);
    assertArchivePreserved(coalesceGroups(inputs), inputs);
  });

  test(`adversarial title similarity cannot replace URL overlap ${seed}`, () => {
    const size = 3 + seed % 31;
    const sharedCount = Math.max(0, Math.ceil(size * 0.8) - 1);
    const left = group('left', pages(size), `Project ${seed % 13}`);
    const right = group('right', pages(sharedCount).concat(pages(size - sharedCount, 1000)), `Project ${seed % 13} copy`);
    assert.equal(areDuplicateGroups(left, right), false);
    assert.deepEqual(coalesceGroups([left, right]).groups, [left, right]);
  });

  test(`adversarial query syntax and document identity ${seed}`, () => {
    const encoded = encodeURIComponent(['a b', 'a+b', 'é', '中', '?&#=', '%2F', '\u0000', '/', '\\'][seed % 9]);
    const pairs = [
      [`?id=${seed}&version=1`, `?id=${seed}&version=2`],
      [`?key=${encoded}&key=${seed}`, `?key=${seed}&key=${encoded}`],
      [`?value=${encoded}`, `?value=${encoded}&`],
      [`?value=${seed}`, `?value=${seed}#`],
      [`?a=${seed}&b=2`, `?b=2&a=${seed}`]
    ];
    const [left, right] = pairs[seed % pairs.length];
    const inputs = [group('left', [url(`query${left}`)]), group('right', [url(`query${right}`)])];
    assert.notEqual(urlKey(addresses(inputs[0])[0]), urlKey(addresses(inputs[1])[0]));
    assert.equal(areDuplicateGroups(...inputs), false);
    assertUnion(mergeGroups(...inputs), inputs);
  });

  test(`adversarial hash routes and encoded fragment identity ${seed}`, () => {
    const suffix = encodeURIComponent(['café', '日本語', '/', 'a b', '?v=1', '%20', '🧭'][seed % 7]);
    const base = url(`app-${seed % 17}`);
    const inputs = [group('left', [`${base}#/${suffix}/${seed % 5}`]),
      group('right', [`${base}#/${suffix}/${1 + seed % 5}`])];
    assert.equal(areDuplicateGroups(...inputs), false);
    assertUnion(mergeGroups(...inputs), inputs);
  });

  test(`adversarial credential protocol port and semantic path distinctions ${seed}`, () => {
    const choices = [
      [`http://example.com/${seed}`, `https://example.com/${seed}`],
      [`https://alice:${seed}@example.com/`, `https://bob:${seed}@example.com/`],
      [`https://user:${seed}@example.com/`, `https://user:${seed + 1}@example.com/`],
      [`https://example.com:${1000 + seed}/`, `https://example.com:${1001 + seed}/`],
      [`https://example.com/a${seed}`, `https://example.com/a${seed}/`],
      [`https://example.com/A${seed}`, `https://example.com/a${seed}`],
      [`https://example.com/a%2Fb${seed}`, `https://example.com/a/b${seed}`],
      [`file:///tmp/A${seed}`, `file:///tmp/a${seed}`],
      [`data:text/plain,a${seed}`, `data:text/html,a${seed}`]
    ];
    const pair = choices[seed % choices.length];
    const inputs = pair.map((address, index) => group(String(index), [address]));
    assert.equal(areDuplicateGroups(...inputs), false);
    assertUnion(mergeGroups(...inputs), inputs);
  });

  test(`adversarial browser-equivalent URL spellings ${seed}`, () => {
    const pairs = [
      [`https://EXAMPLE.COM:443/a${seed}`, `https://example.com/a${seed}`],
      [`http://EXAMPLE.COM:80/a${seed}`, `http://example.com/a${seed}`],
      [`https://example.com/parent/../a${seed}`, `https://example.com/a${seed}`],
      [`https://example.com/./a${seed}`, `https://example.com/a${seed}`],
      [`https://bücher.example/a${seed}`, `https://xn--bcher-kva.example/a${seed}`],
      [` https://example.com/a${seed}\n`, `https://example.com/a${seed}`],
      [`https://[0:0:0:0:0:0:0:1]/a${seed}`, `https://[::1]/a${seed}`],
      [`https://example.com/日${seed}`, `https://example.com/%E6%97%A5${seed}`],
      [`https://example.com/a b${seed}`, `https://example.com/a%20b${seed}`]
    ];
    const [raw, canonical] = pairs[seed % pairs.length];
    const repetitions = 1 + Math.floor(seed / pairs.length);
    const inputs = [group('left', Array(repetitions).fill(raw)), group('right', Array(repetitions).fill(canonical))];
    assert.equal(urlKey(raw), urlKey(canonical));
    assert.equal(areDuplicateGroups(...inputs), true);
    const result = coalesceGroups(inputs);
    assert.equal(result.groups.length, 1);
    assertArchivePreserved(result, inputs);
  });

  test(`adversarial malformed optional merge provenance ${seed}`, () => {
    const size = 5 + seed % 29;
    const invalid = [null, [], '', false, 7, {}, { urls: [], maxSize: -1, title: null },
      { urls: pages(2), maxSize: 2.5, title: '' }, { urls: pages(2), maxSize: 2, title: {} },
      { urls: [null], maxSize: 2, title: null }, { urls: 'bad', maxSize: 2, title: null }][seed % 11];
    const left = { ...group('left', pages(size), 'Research'), dedupBasis: invalid };
    const right = group('right', pages(size - 1).concat(url('extra')), 'Research');
    assert.equal(areDuplicateGroups(left, right), false);
    assert.deepEqual(coalesceGroups([left, right]).groups, [left, right]);
  });

  test(`adversarial stale merge provenance cannot escape its saved tab multiset ${seed}`, () => {
    const size = 5 + seed % 23;
    const left = group('left', pages(size));
    const stale = [
      { urls: pages(size + 1), maxSize: size, title: 'left' },
      { urls: [url('missing')], maxSize: size, title: 'left' },
      { urls: [url('document-0'), url('document-0')], maxSize: size, title: 'left' },
      { urls: pages(size), maxSize: size + 1, title: 'left' },
      { urls: pages(size), maxSize: Number.MAX_SAFE_INTEGER + 1, title: 'left' }
    ][seed % 5];
    left.dedupBasis = stale;
    const right = group('right', pages(size - 1).concat(url('extra')));
    assert.equal(areDuplicateGroups(left, right), false);
    const before = structuredClone([left, right]);
    assert.deepEqual(coalesceGroups([left, right]).groups, before);
  });

  test(`adversarial transitive chain remains separate across all orders and restarts ${seed}`, () => {
    const step = 1 + seed % 33;
    const size = step * 5;
    const original = [group('a', pages(size)), group('b', pages(size, step)), group('c', pages(size, step * 2))];
    for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
      const inputs = order.map((index) => original[index]);
      const result = coalesceGroups(inputs);
      assert.equal(result.groups.length, 2);
      assertArchivePreserved(result, inputs);
    }
  });

  test(`adversarial aliases resolve reserved Unicode and control-character IDs ${seed}`, () => {
    const next = rng(0x5f3759df + seed * 97 + 13);
    const identities = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', '\u0000', '\n', '名前', '🧭', 'a/b', '01', '1', ' '];
    const list = pages(1 + seed % 13);
    const inputs = Array.from({ length: 2 + seed % 11 }, (_, index) =>
      group(`${identities[(seed + index) % identities.length]}-${index}`, shuffle(list, next)));
    const result = coalesceGroups(inputs);
    assert.equal(result.groups.length, 1);
    assert.equal(result.groups[0].id, inputs[0].id);
    assertArchivePreserved(result, inputs);
  });

  test(`adversarial ambiguous IDs stay untouched while identities remain distinguishable ${seed}`, () => {
    const names = pages(1 + seed % 17);
    const duplicate = ['__proto__', 'duplicate', 'same\u0000id', '名前'][seed % 4];
    const inputs = [group(duplicate, names), group(duplicate, names.slice().reverse()),
      group(`unique-${seed}`, names)];
    const before = structuredClone(inputs);
    const result = coalesceGroups(inputs);
    assert.deepEqual(result.groups, before);
    assert.equal(result.aliases.size, 0);
    assert.deepEqual(inputs, before);
  });

  test(`adversarial forced lineage multiset union preserves every occurrence maximum ${seed}`, () => {
    const next = rng(0x5f3759df + seed * 97 + 15);
    const pool = pages(2 + seed % 19);
    const leftList = pool.flatMap((value) => Array(Math.floor(next() * 7)).fill(value));
    const rightList = pool.flatMap((value) => Array(Math.floor(next() * 7)).fill(value));
    if (!leftList.length) leftList.push(pool[0]);
    if (!rightList.length) rightList.push(pool[1]);
    const inputs = [group('left', shuffle(leftList, next)), group('right', shuffle(rightList, next))];
    const before = structuredClone(inputs);
    const merged = mergeGroups(...inputs);
    assertUnion(merged, inputs);
    assert.deepEqual(addresses(merged).slice(0, leftList.length), addresses(inputs[0]));
    assert.deepEqual(inputs, before);
    assertUnion(mergeGroups(inputs[1], inputs[0]), inputs);
  });

  test(`adversarial invalid tab addresses reject forced union without modifying inputs ${seed}`, () => {
    const malformed = ['', ' ', '\n\t', 'relative/path', 'https://', 'https://[::g]/', 'http://exa mple.com', null, 1, {}];
    const left = group('left', pages(1 + seed % 31));
    const right = group('right', pages(1 + seed % 29));
    right.tabs[seed % right.tabs.length].url = malformed[seed % malformed.length];
    const before = structuredClone([left, right]);
    assert.throws(() => mergeGroups(left, right), TypeError);
    assert.equal(areDuplicateGroups(left, right), false);
    assert.deepEqual([left, right], before);
  });

  test(`adversarial malformed archive entries coexist with safe consolidation ${seed}`, () => {
    const invalidEntries = [null, false, 9, 'group', [], {}, { id: 'invalid', tabs: null },
      { id: 'invalid', tabs: [null] }, { id: 'invalid', tabs: [{ url: '' }] }];
    const malformed = invalidEntries[seed % invalidEntries.length];
    const list = pages(1 + seed % 23);
    const left = group('left', list);
    const right = group('right', list.slice().reverse());
    const inputs = seed % 2 ? [malformed, left, right] : [left, malformed, right];
    const before = structuredClone(inputs);
    const result = coalesceGroups(inputs);
    assert.equal(result.groups.length, 2);
    assert.ok(result.groups.includes(malformed));
    const merged = result.groups.find((entry) => entry?.id === 'left');
    assertUnion(merged, [left, right]);
    assert.deepEqual(inputs, before);
  });

  test(`adversarial exact merging cannot rehabilitate corrupt approximate-match provenance ${seed}`, () => {
    const next = rng(0x5f3759df + seed * 97 + 18);
    const size = 5 + seed % 31;
    const left = { ...group('left', pages(size)), dedupBasis: null };
    const identical = group('copy', shuffle(pages(size), next));
    const result = coalesceGroups([left, identical]);
    assert.equal(result.groups.length, 1);
    assert.equal(result.groups[0].dedupBasis, null);
    const candidate = group('candidate', pages(size - 1).concat(url('extra')));
    assert.equal(areDuplicateGroups(roundTrip(result.groups[0]), candidate), false);
    assertArchivePreserved(result, [left, identical]);
  });

  test(`adversarial frozen primary ordering and metadata survive consolidation ${seed}`, () => {
    const next = rng(0x5f3759df + seed * 97 + 19);
    const size = 5 + seed % 29;
    const left = group('left', shuffle(pages(size), next), `Primary ${seed % 11}`);
    left.color = ['blue', 'red', 'cyan', 'purple'][seed % 4];
    left.collapsed = Boolean(seed % 2);
    const right = group('right', shuffle(pages(size - 1).concat(url('new')), next), 'Secondary');
    const inputs = freeze([left, right]);
    const result = coalesceGroups(inputs);
    assert.equal(result.groups.length, 1);
    assert.equal(result.groups[0].title, left.title);
    assert.equal(result.groups[0].color, left.color);
    assert.equal(result.groups[0].collapsed, left.collapsed);
    assertArchivePreserved(result, inputs);
  });

  test(`adversarial mixed archive preservation and durable fixed-point fuzz ${seed}`, () => {
    const next = rng(0x5f3759df + seed * 97 + 20);
    const pool = pages(3 + seed % 23);
    const inputs = Array.from({ length: 3 + seed % 12 }, (_, index) => {
      const selected = pool.filter(() => next() > 0.35).flatMap((value) => Array(1 + Math.floor(next() * 3)).fill(value));
      if (!selected.length) selected.push(pool[index % pool.length]);
      return group(`entry-${index}`, shuffle(selected, next), index % 3 ? 'Research' : 'Miscellaneous');
    });
    const before = structuredClone(inputs);
    const result = coalesceGroups(inputs);
    assertArchivePreserved(result, inputs);
    assert.deepEqual(inputs, before);
  });
}
