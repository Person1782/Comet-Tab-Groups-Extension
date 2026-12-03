// Reassemble an exact historical inference setup, sharing only byte-identical
// browser/model assets with the installed checkout. No network requests occur.
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {gunzipSync} = require('node:zlib');

const repository = path.resolve(__dirname, '../..');
const records = {
  '3.4.2': path.join(__dirname, 'data/confirmation-342/runtime.json.gz'),
  'guarded-e5': path.join(__dirname, 'e5/guarded-runtime.json.gz')
};
const sha = value => createHash('sha256').update(value).digest('hex');

function materialize(version, directory) {
  assert.ok(Object.hasOwn(records, version), 'Unknown historical runtime');
  const snapshot = JSON.parse(gunzipSync(fs.readFileSync(records[version])));
  assert.equal(snapshot.snapshot, version);
  fs.mkdirSync(directory, {recursive: true});
  assert.equal(fs.readdirSync(directory).length, 0, 'The snapshot requires an empty destination directory');
  for (const [name, entry] of Object.entries(snapshot.files)) {
    const source = path.join(repository, name);
    const target = path.join(directory, name);
    fs.mkdirSync(path.dirname(target), {recursive: true});
    let bytes;
    if (entry.utf8 !== undefined) {
      bytes = Buffer.from(entry.utf8, 'utf8');
    } else if (name === 'vendor/e5/model.onnx' && !fs.existsSync(source)) {
      bytes = Buffer.concat(['model-part1.bin', 'model-part2.bin'].map(file =>
        fs.readFileSync(path.join(repository, 'vendor/e5', file))));
    } else {
      bytes = fs.readFileSync(source);
    }
    assert.equal(sha(bytes), entry.sha256, 'Different historical asset: ' + name);
    fs.writeFileSync(target, bytes);
  }
  return directory;
}

async function usingRuntime(version, run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'comet-frozen-runtime-'));
  try {
    materialize(version, directory);
    return await run(directory);
  } finally {
    fs.rmSync(directory, {recursive: true, force: true});
  }
}

module.exports = {materialize, usingRuntime};
if (require.main === module) {
  const [, , version, output] = process.argv;
  if (!version || !output) throw Error('Use 3.4.2|guarded-e5 EMPTY_OUTPUT_DIRECTORY');
  console.log(materialize(version, path.resolve(output)));
}
