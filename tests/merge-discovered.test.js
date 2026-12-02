const test = require('node:test');
const assert = require('node:assert/strict');
const { urlKey, areDuplicateGroups, mergeGroups, coalesceGroups } = require('../group-dedup');

const group = (id, urls, title = id) => ({ id, title, tabs: urls.map((url) => ({ url, title: url })) });
const page = (path) => `https://example.com/${path}`;
const list = (entry) => entry.tabs.map((tab) => tab.url);
const equivalent = (left, right) => {
  assert.equal(urlKey(left), urlKey(right));
  const inputs = [group('left', [left]), group('right', [right])];
  const result = coalesceGroups(inputs);
  assert.equal(result.groups.length, 1);
  assert.deepEqual(list(result.groups[0]), [left]);
  assert.equal(result.aliases.get('right'), 'left');
};
const distinct = (left, right) => {
  assert.notEqual(urlKey(left), urlKey(right));
  const inputs = [group('left', [left]), group('right', [right])];
  assert.equal(areDuplicateGroups(...inputs), false);
  assert.deepEqual(list(mergeGroups(...inputs)), [left, right]);
};

// Twenty focused regression/boundary cases complement the generated corpus.
// Cases that already pass document verified behavior, not newly fixed defects.
test('review boundary: decimal IPv4 browser spelling identifies the same address', () => {
  equivalent('http://2130706433/article', 'http://127.0.0.1/article');
});

test('review boundary: hexadecimal IPv4 browser spelling identifies the same address', () => {
  equivalent('http://0x7f000001/article', 'http://127.0.0.1/article');
});

test('review boundary: percent-encoded dot path segments follow browser URL resolution', () => {
  equivalent('https://example.com/parent/%2E%2E/article', page('article'));
});

test('review boundary: localhost file URL follows browser host canonicalization', () => {
  equivalent('file://localhost/tmp/report.pdf', 'file:///tmp/report.pdf');
});

test('review boundary: Unicode password characters follow browser percent encoding', () => {
  equivalent('https://user:é@example.com/', 'https://user:%C3%A9@example.com/');
});

test('review boundary: a percent-encoded slash remains distinct from a path separator', () => {
  distinct(page('project%2Fdocument'), page('project/document'));
});

test('review boundary: an empty query marker can identify a distinct address', () => {
  distinct(page('article'), page('article?'));
});

test('review boundary: an empty fragment marker can identify a distinct address', () => {
  distinct(page('article'), page('article#'));
});

test('review boundary: explicit port zero does not collapse into the default port', () => {
  distinct('https://example.com:0/article', page('article'));
});

test('review boundary: distinct blob identifiers remain separately recoverable', () => {
  distinct('blob:https://example.com/1234', 'blob:https://example.com/5678');
});

test('review boundary: opaque data document MIME types retain their identity', () => {
  distinct('data:text/plain,Hello%20world', 'data:text/html,Hello%20world');
});

test('review boundary: encoded credentials do not erase a credential separator distinction', () => {
  distinct('https://alice%3Abob:secret@example.com/', 'https://alice:bob%3Asecret@example.com/');
});

test('review boundary: duplicate core occurrences cannot exceed saved URL multiplicities', () => {
  const left = group('left', [page('a'), page('b'), page('c')], 'Work');
  left.dedupBasis = { urls: [page('a'), page('a')], maxSize: 3, title: 'work' };
  const right = group('right', [page('a'), page('b'), page('d')], 'Work');
  assert.equal(areDuplicateGroups(left, right), false);
  assert.deepEqual(coalesceGroups([left, right]).groups, [left, right]);
});

test('review boundary: non-finite basis sizes remain disabled through durable JSON storage', () => {
  for (const maxSize of [NaN, Infinity, -Infinity]) {
    const left = group('left', [page('a'), page('b'), page('c')], 'Work');
    left.dedupBasis = { urls: [page('a'), page('b')], maxSize, title: 'work' };
    const right = group('right', [page('a'), page('b'), page('d')], 'Work');
    assert.equal(areDuplicateGroups(left, right), false);
    assert.equal(areDuplicateGroups(JSON.parse(JSON.stringify(left)), right), false);
  }
});

test('review boundary: empty titles do not activate the small-group name exception', () => {
  const left = group('left', [page('a'), page('b'), page('c')], '  \n\t');
  const right = group('right', [page('a'), page('b'), page('d')], '\u2003');
  assert.equal(areDuplicateGroups(left, right), false);
  assert.equal(coalesceGroups([left, right]).groups.length, 2);
});

test('review boundary: matching repeated tabs retains the larger intentional occurrence count', () => {
  const left = group('left', Array(5).fill(page('same')));
  const right = group('right', Array(6).fill(page('same')));
  const result = coalesceGroups([left, right]);
  assert.equal(result.groups.length, 1);
  assert.equal(result.groups[0].tabs.length, 6);
  assert.deepEqual(result.groups[0].tabs.slice(0, 5), left.tabs);
});

test('review boundary: an empty common core after a forced lineage union cannot create a bridge', () => {
  const left = group('left', [page('a'), page('b')]);
  const right = group('right', [page('c'), page('d')]);
  const merged = mergeGroups(left, right);
  const candidate = group('candidate', [page('a'), page('b'), page('c'), page('e')]);
  assert.deepEqual(merged.dedupBasis.urls, []);
  assert.equal(areDuplicateGroups(merged, candidate), false);
  assert.equal(areDuplicateGroups(JSON.parse(JSON.stringify(merged)), candidate), false);
});

test('review boundary: exact reserved property IDs resolve through Maps without prototype mutation', () => {
  const inputs = ['__proto__', 'constructor', 'hasOwnProperty', 'toString'].map((id) => group(id, [page('same')]));
  const before = JSON.stringify(inputs);
  const result = coalesceGroups(inputs);
  assert.equal(result.groups.length, 1);
  assert.equal(result.groups[0].id, '__proto__');
  for (const id of ['constructor', 'hasOwnProperty', 'toString']) assert.equal(result.aliases.get(id), '__proto__');
  assert.equal(JSON.stringify(inputs), before);
  assert.equal(Object.getPrototypeOf(result.groups[0]), Object.prototype);
});

test('review boundary: identical current tab lists merge despite different conservative histories', () => {
  const names = [page('a'), page('b'), page('c'), page('d')];
  const left = group('left', names);
  const right = group('right', names.slice().reverse());
  left.dedupBasis = { urls: names.slice(0, 2), maxSize: 3, title: null };
  right.dedupBasis = { urls: names.slice(2), maxSize: 3, title: null };
  const before = structuredClone([left, right]);
  const result = coalesceGroups([left, right]);
  assert.equal(result.groups.length, 1);
  assert.deepEqual(list(result.groups[0]), names);
  assert.deepEqual(result.groups[0].dedupBasis.urls, []);
  assert.deepEqual([left, right], before);
});

test('review boundary: forced unions preserve query hash Unicode and distinct credential addresses together', () => {
  const left = group('left', ['https://例え.テスト/資料?id=1#甲', 'https://alice@example.com/project'], '日本語');
  const right = group('right', ['https://例え.テスト/資料?id=2#乙', 'https://bob@example.com/project'], 'Español');
  const merged = mergeGroups(left, right);
  assert.deepEqual(list(merged), list(left).concat(list(right)));
  assert.equal(merged.id, 'left');
  assert.equal(merged.title, '日本語');
  assert.deepEqual(coalesceGroups(JSON.parse(JSON.stringify([merged]))).groups, [merged]);
});
