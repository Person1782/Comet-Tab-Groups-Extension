const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

function fixture(reply) {
  const jobs = [];
  let hosts = 0;
  const context = {
    crypto: webcrypto,
    TextEncoder,
    clearTimeout,
    setTimeout: (fn, ms) => setTimeout(fn, ms).unref(),
    chrome: {
      runtime: {
        getURL: (path) => 'chrome-extension://synthetic/' + path,
        getContexts: async () => (hosts ? [{}] : []),
        sendMessage: async (job) => {
          jobs.push(job);
          return reply(job, jobs.length);
        }
      },
      offscreen: {
        createDocument: async () => {
          hosts++;
        },
        closeDocument: async () => {
          hosts--;
        }
      }
    }
  };
  vm.runInNewContext(readFileSync(require.resolve('../qwen-client.js'), 'utf8'), context);
  return { api: context.LocalQwen, jobs, hosts: () => hosts };
}

test('local pair scores start on demand, preserve order, avoid duplicates and cache directional comparisons', async () => {
  const { api, jobs, hosts } = fixture(({ refs }) => ({ scores: refs.map((_, i) => i + 1) }));
  assert.equal(hosts(), 0);
  assert.deepEqual(Array.from(await api.scorePairs(['a'], [])), []);
  assert.equal(hosts(), 0);
  const docs = ['a', 'b', 'c', ''];
  assert.deepEqual(
    Array.from(
      await api.scorePairs(docs, [
        [0, 1],
        [0, 2],
        [0, 1],
        [3, 1],
        [9, 1]
      ])
    ),
    [1, 2, 1, null, null]
  );
  assert.equal(hosts(), 1);
  assert.equal(jobs.length, 1);
  assert.deepEqual(
    Array.from(
      await api.scorePairs(docs, [
        [0, 2],
        [0, 1],
        [1, 0]
      ])
    ),
    [2, 1, 1]
  );
  assert.equal(jobs.length, 2);
  assert.equal(jobs[1].query, 'b');
  assert.equal(api.getStats().computed, 3);
  assert.equal(api.getStats().cacheHits, 2);
});

test('a failed GPU batch leaves unscored pairs unavailable and retains completed scores', async () => {
  const { api, jobs } = fixture(({ refs }, n) =>
    n === 1 ? { scores: refs.map(() => 3.5) } : { failure: 'gpu-unavailable' }
  );
  const docs = Array.from({ length: 12 }, (_, i) => 'page ' + i);
  const pairs = Array.from({ length: 11 }, (_, i) => [0, i + 1]);
  const scores = Array.from(await api.scorePairs(docs, pairs));
  assert.deepEqual(scores, [...Array(8).fill(3.5), null, null, null]);
  assert.ok(jobs.every((job) => job.refs.length <= 8));
  assert.equal(api.getStats().lastFailure, 'gpu-unavailable');
  assert.deepEqual(Array.from(await api.scorePairs(docs, pairs)), scores);
  assert.equal(jobs.length, 2);
});
