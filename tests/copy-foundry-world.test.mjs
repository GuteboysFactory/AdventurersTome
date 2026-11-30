import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/copy-foundry-world.mjs', import.meta.url));

test('an offline world copy preserves files and accepts only explicitly selected private server data', async t => {
  const root = await mkdtemp(join(tmpdir(), 'tome-copy-test-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const source = join(root, 'source');
  const destination = join(root, 'target');
  const notes = 'Config/realm-guard-private-notes/world.json';
  const expected = {
    'Data/worlds/world/world.json': '{"id":"world","system":"realm-guard","coreVersion":"13.351"}',
    'Data/worlds/world/data/users/CURRENT': 'MANIFEST-000001',
    'Data/assets/session.bin': Buffer.from([0, 127, 255]),
    [notes]: '{"actorId":{"text":"QA private note","revision":1}}'
  };
  for (const [path, bytes] of Object.entries({...expected, 'Config/options.json': '{}',
    'Data/worlds/another-world/world.json':'{"id":"another-world"}'})) {
    const file = join(source, path);
    await mkdir(dirname(file), {recursive: true});
    await writeFile(file, bytes);
  }
  const run = (target, ...paths) => spawnSync(process.execPath, [script, source, target, 'world', ...paths], {encoding: 'utf8'});
  const rejected = join(root, 'rejected');
  assert.notEqual(run(rejected, 'Config/test-private/missing.json').status, 0);
  assert.notEqual(run(rejected, 'Config/../outside.json').status, 0);
  assert.match(run(rejected).stderr, /Private Realm Guard Notes were found/);
  assert.notEqual(run(join(source, 'nested')).status, 0);
  assert.deepEqual(await readdir(root), ['source']);

  const result = run(destination, notes);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Verified 5 files/);
  for (const [path, bytes] of Object.entries(expected)) {
    assert.deepEqual(await readFile(join(destination, path)), Buffer.from(bytes));
    assert.deepEqual(await readFile(join(source, path)), Buffer.from(bytes));
  }
  await assert.rejects(readFile(join(destination, 'Config/options.json')), {code: 'ENOENT'});
  const duplicate = run(destination, notes);
  assert.notEqual(duplicate.status, 0);
  assert.match(duplicate.stderr, /destination already exists/);

  const archive=join(root,'fixture.zip');
  const archived=spawnSync(process.execPath,[script,'--zip',source,archive,'world',notes],{encoding:'utf8'});
  assert.equal(archived.status,0,archived.stderr);
  const listing=process.platform==='win32'?spawnSync('tar.exe',['-tf',archive],{encoding:'utf8'}):
    spawnSync('unzip',['-Z1',archive],{encoding:'utf8'});
  assert.equal(listing.status,0,listing.stderr);
  for (const [path,bytes] of Object.entries(expected)) {
    assert.ok(listing.stdout.split(/\r?\n/).includes(path),path);
    const extracted=process.platform==='win32'?spawnSync('tar.exe',['-xOf',archive,path]):spawnSync('unzip',['-p',archive,path]);
    assert.equal(extracted.status,0,extracted.stderr.toString());
    assert.deepEqual(extracted.stdout,Buffer.from(bytes));
  }
  assert.doesNotMatch(listing.stdout,/another-world|Config\/options\.json/);
});
