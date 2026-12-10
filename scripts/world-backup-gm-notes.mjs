import { createRequire } from 'node:module';
import { lstat, readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';

const namespaces = ['adventurers-tome', 'adventurers-tome-testai'];
const privateSettings = new Set([
  'gmPrivateVault', 'gmContextualPrivateVaultV2', 'gmWorkspace', 'gmRevealQueue',
  'privateVaultEncryptedV1', 'privateVaultAccountV1', 'privateVaultAccessModeV1',
  'migrationPrivateStateV1', 'gmImportHistory', 'gmLastImportUndo',
  'revealQueue', 'importHistory', 'lastImportUndo', 'sourceFactCorrectionUndo'
]);

function stripNotes(record) {
  const namespace = namespaces.find(id => record.key?.startsWith?.(id + '.'));
  if (namespace && privateSettings.has(record.key.slice(namespace.length + 1))) return false;
  for (const id of namespaces) {
    const flags = record.flags?.[id];
    if (flags?.type === 'private-vault-inbox' || flags?.vaultInboxV1) return false;
    if (!flags?.access || typeof flags.access !== 'object') continue;
    delete flags.access.notes;
    delete flags.access.gmNotes;
  }
  // Synthetic actors and embedded records can also hold legacy Tome flags.
  for (const key of ['tokens', 'delta', 'actorData', 'pages', 'items']) {
    const value = record[key];
    if (Array.isArray(value)) record[key] = value.filter(stripNotes);
    else if (value && typeof value === 'object' && !stripNotes(value)) delete record[key];
  }
  return true;
}

async function rebuildDatabase(ClassicLevel, path) {
  const old = path + '.tome-original';
  await rename(path, old);
  const source = new ClassicLevel(old, {keyEncoding:'buffer', valueEncoding:'buffer', createIfMissing:false});
  const target = new ClassicLevel(path, {keyEncoding:'buffer', valueEncoding:'buffer', errorIfExists:true});
  try {
    await source.open();
    await target.open();
    let batch = target.batch();
    for await (const [key, bytes] of source.iterator()) {
      const record = JSON.parse(bytes.toString('utf8'));
      if (record && typeof record === 'object' && !stripNotes(record)) continue;
      batch.put(key, Buffer.from(JSON.stringify(record)));
      if (batch.length >= 256) {
        await batch.write();
        batch = target.batch();
      }
    }
    await batch.write();
  } finally {
    await Promise.all([source.close(), target.close()]);
  }
  // A fresh database keeps old values out of the archived LevelDB logs and tables.
  await rm(old, {recursive:true, force:true});
}

const optional = error => {
  if (error.code !== 'ENOENT') throw error;
  return null;
};

async function rebuildCollections(ClassicLevel, root) {
  for (const entry of (await readdir(root, {withFileTypes:true}).catch(optional)) ?? []) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      if (await lstat(join(path, 'CURRENT')).catch(optional)) await rebuildDatabase(ClassicLevel, path);
      else await rebuildCollections(ClassicLevel, path);
    } else if (entry.name.endsWith('.db')) {
      throw Error('Open the source world in Foundry to migrate its legacy databases before preparing a data-only ZIP.');
    }
  }
}

export async function removeTomeGmNotes(world, foundryApp) {
  const {ClassicLevel} = createRequire(join(foundryApp, 'package.json'))('classic-level');
  const data = join(world, 'data');
  await lstat(join(data, 'settings', 'CURRENT'));
  await rebuildCollections(ClassicLevel, data);
  await rebuildCollections(ClassicLevel, join(world, 'packs'));
}
