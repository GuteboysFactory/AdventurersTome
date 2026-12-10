import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { constants, createReadStream } from 'node:fs';
import { chmod, copyFile, link, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { removeTomeGmNotes } from './world-backup-gm-notes.mjs';

const args = process.argv.slice(2);
const zipMode = args[0] === '--zip';
const copyArgs = zipMode ? args.slice(1) : args;
const dataOnly = copyArgs[0] === '--without-gm-notes';
const foundryAppArg = dataOnly ? copyArgs[1] : null;
const [sourceArg, destinationArg, worldId, ...privateFiles] = dataOnly ? copyArgs.slice(2) : copyArgs;
if (!sourceArg || !destinationArg || !/^[a-z0-9][a-z0-9_-]*$/i.test(worldId ?? '')) {
  throw Error('Usage: node copy-foundry-world.mjs [--zip [--without-gm-notes FOUNDRY_APP]] SOURCE NEW_DESTINATION WORLD_ID [Config/path/to/private-file.json ...]');
}
if (dataOnly && (!zipMode || !foundryAppArg || privateFiles.length)) throw Error('The data-only mode creates a ZIP without private server files.');
if (zipMode && !/\.zip$/i.test(destinationArg)) throw Error('The ZIP destination must end in .zip.');

const source = await realpath(sourceArg);
const foundryApp = dataOnly ? await realpath(foundryAppArg) : null;
const requestedDestination = resolve(destinationArg);
const destination = join(await realpath(dirname(requestedDestination)), basename(requestedDestination));
const inside = (root, path) => {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
};
if (inside(source, destination) || inside(destination, source)) throw Error('Use separate Foundry user data directories.');
const missing = error => {
  if (error.code !== 'ENOENT') throw error;
  return null;
};
if (await lstat(destination).catch(missing)) throw Error('The destination already exists. Choose a new directory.');

async function plainPath(root, parts) {
  let path = root;
  for (const part of parts) {
    path = join(path, part);
    if ((await lstat(path)).isSymbolicLink()) throw Error('Symbolic links and junctions are unsupported.');
  }
  return path;
}

const manifestPath = await plainPath(source, ['Data', 'worlds', worldId, 'world.json']);
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
if (manifest.id !== worldId) throw Error('The source world manifest ID does not match its folder.');
const privatePaths = [];
for (const file of privateFiles) {
  const parts = file.split(/[\\/]/);
  if (parts[0] !== 'Config' || parts.length < 2 || parts.slice(1).some(part => !/^[a-z0-9_-][a-z0-9_.-]*$/i.test(part) || part.endsWith('.'))) {
    throw Error('Private files must be explicit file paths below Config.');
  }
  const path = await plainPath(source, parts);
  if (!(await lstat(path)).isFile()) throw Error('Each private path must point to a regular file.');
  privatePaths.push({path, parts});
}

if (manifest.system === 'realm-guard' && !dataOnly) {
  const notes = ['Config', 'realm-guard-private-notes', worldId + '.json'];
  const notePath = await plainPath(source, notes).catch(missing);
  if (notePath && !privatePaths.some(({path}) => relative(path, notePath) === '')) {
    throw Error(`Private Realm Guard Notes were found. Supply ${notes.join('/')} explicitly to include them.`);
  }
}

async function hash(path) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  return digest.digest('hex');
}

const files = [];
async function copyChecked(from, to) {
  const before = await hash(from);
  await copyFile(from, to, constants.COPYFILE_EXCL);
  if (await hash(to) !== before) throw Error('A file changed during copying or failed integrity verification.');
  files.push({from, before});
}

const sourceWorld = dirname(manifestPath);
async function copyData(from, to) {
  const stat = await lstat(from);
  if (stat.isDirectory() && !stat.isSymbolicLink()) {
    await mkdir(to, {mode: 0o700});
    const entries=zipMode&&from===join(source,'Data','worlds')?[worldId]:await readdir(from);
    for (const entry of entries) {
      if (dataOnly && from === sourceWorld && entry === 'tome-private-vault') continue;
      await copyData(join(from, entry), join(to, entry));
    }
  } else if (stat.isFile() && !stat.isSymbolicLink()) {
    await copyChecked(from, to);
  } else {
    throw Error('The source contains a symbolic link, junction or other unsupported file.');
  }
}

async function writeZip(staging) {
  const zip = join(staging, 'world-backup.zip');
  const folders = privatePaths.length ? ['Data', 'Config'] : ['Data'];
  const windows = process.platform === 'win32';
  const result = spawnSync(windows ? 'tar.exe' : 'zip',
    windows ? ['-a', '-cf', zip, ...folders] : ['-q', '-r', zip, ...folders],
    {cwd: staging, stdio: 'inherit', windowsHide: true});
  if (result.error) throw Error('Could not run the ZIP archiver. Install Windows tar or the zip command.', {cause: result.error});
  if (result.status !== 0 || !(await lstat(zip)).size) throw Error('The ZIP archiver did not finish.');
  if (!windows) await chmod(zip, 0o600);
  try { await link(zip, destination); }
  catch (error) {
    if (!['EPERM','ENOTSUP','EOPNOTSUPP','ENOSYS'].includes(error.code)) throw error;
    await copyFile(zip,destination,constants.COPYFILE_EXCL);
  }
}

const staging = await mkdtemp(join(dirname(destination), '.tome-world-copy-'));
try {
  await copyData(join(source, 'Data'), join(staging, 'Data'));
  for (const {path, parts} of privatePaths) {
    const target = join(staging, ...parts);
    await mkdir(dirname(target), {recursive: true, mode: 0o700});
    await copyChecked(path, target);
    if (process.platform !== 'win32') await chmod(target, 0o600);
  }
  for (const {from, before} of files) {
    if (await hash(from) !== before) throw Error('The source changed. Stop Foundry and retry.');
  }
  if (dataOnly) await removeTomeGmNotes(join(staging, 'Data', 'worlds', worldId), foundryApp);
  if (await lstat(destination).catch(missing)) throw Error('The destination appeared during the copy.');
  if (zipMode) {
    await writeZip(staging);
    await rm(staging, {recursive: true, force: true});
  } else {
    await rename(staging, destination);
  }
} catch (error) {
  await rm(staging, {recursive: true, force: true});
  throw error;
}
console.log(`Verified ${files.length} files for ${worldId}, including ${privatePaths.length} private server file(s).`);
