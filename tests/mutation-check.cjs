const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// Deliberate faults are applied only to a disposable copy. Each control must
// pass and each syntactically valid mutant must fail a behavioral assertion.
const mutations = [
  {
    name: 'drop differing tabs from a merged union', file: 'group-dedup.js',
    from: 'if (occurrence > (primaryCounts.get(key) ?? 0)) tabs.push({ ...tab });',
    to: 'if (false) tabs.push({ ...tab });', files: ['tests/group-dedup.test.js']
  },
  {
    name: 'combine unrelated archives', file: 'group-dedup.js',
    from: 'if (left.fingerprint === right.fingerprint) return true;',
    to: 'return true;', files: ['tests/group-dedup.test.js']
  },
  {
    name: 'forget group counts for repeated URLs', file: 'group-dedup.js',
    from: 'counts.set(key, (counts.get(key) ?? 0) + 1);',
    to: 'counts.set(key, 1);', files: ['tests/group-dedup.test.js']
  },
  {
    name: 'treat meaningful URL queries as identical', file: 'group-dedup.js',
    from: 'try { return new URL(value).href; } catch { return null; }',
    to: "try { const url = new URL(value); url.search = ''; return url.href; } catch { return null; }",
    files: ['tests/group-dedup.test.js']
  },
  {
    name: 'consume a saved URL after navigation during restore setup', file: 'background.js',
    from: ' ||\n      liveTabs.some((tab) => tab.windowId !== windowId ||\n        TabGroupDedup.urlKey(tab.pendingUrl || tab.url) !== TabGroupDedup.urlKey(created.tabs.get(tab.id)?.url))',
    to: '', files: ['tests/transaction-discovered.test.js']
  },
  {
    name: 'close tabs before the archive commit', file: 'background.js',
    from: 'await persist(data);\n\n  const open = selected.filter',
    to: 'await Promise.resolve();\n\n  const open = selected.filter',
    files: ['tests/background.test.js'], pattern: 'saving a collection captures|failed save leaves'
  },
  {
    name: 'lose the last tab edit before immediate closure', file: 'background.js',
    from: 'const entry = tabSnapshot(tab, snapshot.tabs.find((old) => old.id === tab.id));',
    to: 'const entry = null;', files: ['tests/background.test.js'], pattern: 'immediately before close|final navigation'
  },
  {
    name: 'let duplicate mutation clicks send multiple commands', file: 'sidebar.js',
    from: 'if (mutationPending) return;\n  mutationPending = true;',
    to: 'if (false) return;\n  mutationPending = true;', files: ['tests/sidebar.test.js'], pattern: 'mutation clicks'
  },
  {
    name: 'leave a stalled window lookup pending forever', file: 'sidebar.js',
    from: 'await withCommandTimeout(chrome.windows.getCurrent(), true)',
    to: 'await chrome.windows.getCurrent()', files: ['tests/adversarial-sidebar.test.js'], pattern: 'stalled window lookup'
  },
  {
    name: 'assign an arbitrary collection to ambiguous restored groups', file: 'background.js',
    from: 'matches.length === 1 && unique', to: 'matches.length >= 1',
    files: ['tests/restart-audit.test.js'], pattern: 'refuses to assign a collection'
  }
];

async function main() {
  const project = path.resolve(__dirname, '..');
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'tab-archive-mutants-'));
  const run = (args) => spawnSync(process.execPath, args, {
    cwd: scratch, encoding: 'utf8', timeout: 30000, maxBuffer: 16 * 1024 * 1024
  });
  try {
    for (const file of ['background.js', 'sidebar.js', 'sidebar.html', 'group-dedup.js']) {
      await fs.copyFile(path.join(project, file), path.join(scratch, file));
    }
    await fs.cp(path.join(project, 'tests'), path.join(scratch, 'tests'), { recursive: true });
    const controls = new Set();
    for (const mutation of mutations) {
      const args = ['--test', '--test-reporter=spec', ...(mutation.pattern ? [`--test-name-pattern=${mutation.pattern}`] : []), ...mutation.files];
      const controlKey = JSON.stringify(args);
      if (!controls.has(controlKey)) {
        const control = run(args);
        assert.equal(control.status, 0, `Control failed for ${mutation.name}:\n${control.stdout}\n${control.stderr}`);
        assert.match(control.stdout, /ℹ pass [1-9]/, 'the control must actually exercise tests');
        controls.add(controlKey);
      }
      const target = path.join(scratch, mutation.file);
      const original = await fs.readFile(target, 'utf8');
      assert.equal(original.split(mutation.from).length, 2, `Mutation anchor must be unique: ${mutation.name}`);
      await fs.writeFile(target, original.replace(mutation.from, mutation.to));
      try {
        const syntax = run(['--check', mutation.file]);
        assert.equal(syntax.status, 0, `Invalid mutant syntax: ${mutation.name}`);
        const result = run(args);
        assert.equal(result.signal, null, `Mutant timed out: ${mutation.name}`);
        assert.notEqual(result.status, 0, `Tests missed deliberate fault: ${mutation.name}`);
        assert.match(result.stdout + result.stderr, /AssertionError|assertion/, `A behavioral assertion must catch ${mutation.name}`);
        process.stdout.write(`DETECTED: ${mutation.name}\n`);
      } finally {
        await fs.writeFile(target, original);
      }
    }
    process.stdout.write(`Mutation checks: ${mutations.length}/${mutations.length} deliberate faults detected; all controls passed.\n`);
  } finally {
    await fs.rm(scratch, { recursive: true, force: true });
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
