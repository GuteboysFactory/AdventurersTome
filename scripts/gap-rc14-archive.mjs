import {earlierRc14ArchiveRevisions} from "./gap-projection-import.mjs";

const ID = "adventurers-tome";
const keyName = "gapRc14ArchivesV1";
const actorNamesKey = "gapRc14GmActorNamesV1";
const blockSize = 2 * 1024 * 1024;
const maximum = 512 * 1024 * 1024;
const getAPI = () => game.modules.get(ID)?.api;
const vault = () => getAPI()?.securePrivateVault;
const encoder = new TextEncoder();
const partName = index => String(index).padStart(3, "0") + ".json";
const owner = () => game.world.id + "|" + game.user.id;
const idPattern = /^[a-f0-9-]{36}$/;
const root = () => {
  if (!/^[a-zA-Z0-9_-]+$/.test(game.world.id)) throw Error("Invalid world ID.");
  return "worlds/" + game.world.id + "/tome-private-adventures";
};
const aad = (id, index) => encoder.encode(JSON.stringify([owner(), id, index]));
const toBase64 = input => {
  let binary = "";
  for (let offset = 0; offset < input.length; offset += 32768) {
    binary += String.fromCharCode(...input.subarray(offset, offset + 32768));
  }
  return btoa(binary);
};
const fromBase64 = text => Uint8Array.from(atob(text), char => char.charCodeAt(0));

export function rc14ArchiveAccess() {
  return game.system.id === "genesys-vtt" && game.user?.isGM && vault()?.unlocked() === true;
}

export function rc14Archives() {
  return rc14ArchiveAccess() ? JSON.parse(vault().get(keyName)).archives ?? [] : [];
}

export function compareAdventureRevisions(left, right) {
  const versionOrder = left.version.localeCompare(right.version, "en", {numeric:true});
  if (versionOrder) return versionOrder;
  if (earlierRc14ArchiveRevisions(left.archiveRevision).includes(right.archiveRevision)) return 1;
  if (earlierRc14ArchiveRevisions(right.archiveRevision).includes(left.archiveRevision)) return -1;
  return 0;
}

export function activeAdventureEntries(registry) {
  const entries = new Map();
  for (const row of registry.archives ?? []) {
    const activeId = Object.hasOwn(registry.activeByPack ?? {}, row.packId) ? registry.activeByPack[row.packId] : undefined;
    if (activeId ? row.id !== activeId : row.pending) continue;
    const current = entries.get(row.packId);
    if (!current || compareAdventureRevisions(row, current) >= 0) entries.set(row.packId, row);
  }
  const lastId = registry.lastActiveId;
  return [...entries.values()].sort((a,b) => Number(a.id === lastId) - Number(b.id === lastId));
}

export function rc14ActiveArchives() {
  return rc14ArchiveAccess() ? activeAdventureEntries(JSON.parse(vault().get(keyName))) : [];
}

export async function activateRc14Archive(entry, signal) {
  const stamp = owner(), secure = vault();
  requireAccess(stamp, true);
  await secure.refresh();
  signal?.throwIfAborted();
  requireAccess(stamp, true);
  if (vault() !== secure) throw Error("Private Vault changed during import.");
  const registry = JSON.parse(secure.get(keyName));
  if (!registry.archives?.some(row => row.id === entry.id)) throw Error("The new adventure archive could not be found.");
  const current = activeAdventureEntries(registry).find(row => row.packId === entry.packId);
  if (current && compareAdventureRevisions(current, entry) > 0) throw Error("A newer version of this adventure is already active.");
  await secure.set(keyName, JSON.stringify({...registry, lastActiveId:entry.id,
    activeByPack:{...registry.activeByPack,[entry.packId]:entry.id},
    archives:registry.archives.map(row => row.id === entry.id ? {...row,pending:false} : row)}));
}

export function rc14GmActorNames() {
  if (!rc14ArchiveAccess()) return {};
  const {indexedArchives, ...names} = JSON.parse(vault().get(actorNamesKey));
  return names;
}

export async function saveRc14GmActorNames(names, signal, archiveId) {
  if (!Object.keys(names).length && !archiveId) return;
  const stamp = owner(), secure = vault();
  requireAccess(stamp, true);
  await secure.refresh();
  signal?.throwIfAborted();
  requireAccess(stamp, true);
  if (vault() !== secure) throw Error("Private Vault changed during import.");
  const previous = JSON.parse(secure.get(actorNamesKey));
  const indexed = previous.indexedArchives ?? [];
  if ((!archiveId || indexed.includes(archiveId)) && Object.entries(names).every(([id, name]) => previous[id] === name)) return;
  await secure.set(actorNamesKey, JSON.stringify({...previous, ...names,
    indexedArchives: archiveId ? [...new Set([...indexed, archiveId])] : indexed}));
  requireAccess(stamp, true);
  Hooks.callAll("adventurersTomeRc14GmActorNamesChanged");
}

let nameBackfill;
function backfillNames() {
  if (nameBackfill || !rc14ArchiveAccess() || game.users.activeGM?.id !== game.user.id) return;
  const indexed = JSON.parse(vault().get(actorNamesKey)).indexedArchives ?? [];
  const archives = rc14ActiveArchives()
    .filter(row => !indexed.includes(row.id));
  if (!archives.length) return;
  const stamp = owner();
  nameBackfill = (async () => {
    const {previewGap, getGapAdventureSource} = await import("./gap-preview.mjs");
    const {collectRc14GmActorNames} = await import("./gap-rc14-actors.mjs");
    const digest = globalThis.AdventurersTomeMigrationCore.digest;
    for (const {id} of archives) {
      requireAccess(stamp, true);
      const file = await loadRc14Archive(id);
      const preview = await previewGap(file, {systemId:game.system.id, digest});
      const archive = getGapAdventureSource(preview)?.archive;
      if (!archive) continue;
      const names = await collectRc14GmActorNames(archive, digest, actorId=>game.actors.get(actorId));
      requireAccess(stamp, true);
      await saveRc14GmActorNames(names, undefined, id);
    }
  })().catch(error => {
    if (rc14ArchiveAccess()) console.warn("Adventurer's Tome | Could not restore GM NPC names.", error);
  }).finally(() => { nameBackfill = undefined; });
}

globalThis.Hooks?.once("ready", backfillNames);
globalThis.Hooks?.on("adventurersTomeVaultLockChanged", backfillNames);

function requireAccess(stamp, active = false) {
  if (!rc14ArchiveAccess() || owner() !== stamp || active && game.users.activeGM?.id !== game.user.id) {
    throw Error("Open Private Vault as the active GM to import this adventure.");
  }
}

async function ensureDirectory(picker, path) {
  try {
    const result = await picker.browse("data", path);
    if (!result.error) return;
  } catch { /* Create if missing. */ }
  const created = await picker.createDirectory("data", path);
  if (created?.error) throw Error("The private adventure directory is unavailable.");
}

export async function saveRc14Archive(file, metadata, signal, progress) {
  const stamp = owner();
  requireAccess(stamp, true);
  if (!crypto.subtle || !crypto.randomUUID) throw Error("Private adventure storage requires HTTPS or localhost.");
  const secure = vault();
  const matches = row => row.packId === metadata.packId && row.version === metadata.version &&
    row.archiveRevision === metadata.archiveRevision;
  const previous = rc14Archives().find(matches);
  if (previous) return {entry: previous, reused: true};
  if (!file?.size || file.size > maximum) throw Error("Invalid private adventure archive.");
  const id = crypto.randomUUID(), rawKey = crypto.getRandomValues(new Uint8Array(32));
  const key = await crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, ["encrypt"]);
  const encodedKey = toBase64(rawKey);
  rawKey.fill(0);
  const blocks = Math.ceil(file.size / blockSize), directory = root() + "/" + id;
  const picker = foundry.applications.apps.FilePicker.implementation;
  await ensureDirectory(picker, root());
  await ensureDirectory(picker, directory);
  for (let index = 0; index < blocks; index++) {
    signal?.throwIfAborted();
    requireAccess(stamp, true);
    progress?.("Saving private adventure " + (index + 1) + " / " + blocks);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const input = await file.slice(index * blockSize, (index + 1) * blockSize).arrayBuffer();
    const encrypted = await crypto.subtle.encrypt({name: "AES-GCM", iv, additionalData: aad(id, index)}, key, input);
    requireAccess(stamp, true);
    const data = JSON.stringify({iv: toBase64(iv), bytes: toBase64(new Uint8Array(encrypted))});
    const result = await picker.upload("data", directory, new File([data], partName(index), {type: "application/json"}), {}, {notify:false});
    if (result?.error || result?.path !== directory + "/" + partName(index)) throw Error("A private adventure part could not be saved.");
  }
  signal?.throwIfAborted();
  requireAccess(stamp, true);
  if (vault() !== secure) throw Error("Private Vault changed during import.");
  await secure.refresh();
  requireAccess(stamp, true);
  const registry = JSON.parse(secure.get(keyName));
  const archives = registry.archives ?? [];
  const concurrent = archives.find(matches);
  if (concurrent) return {entry: concurrent, reused: true};
  const entry = {...metadata, id, key: encodedKey, blocks, size: file.size, pending:true};
  await secure.set(keyName, JSON.stringify({...registry,archives:[...archives,entry]}));
  return {entry, reused: false};
}

export async function loadRc14Archive(id, signal) {
  const stamp = owner();
  requireAccess(stamp);
  const record = rc14Archives().find(row => row.id === id);
  if (!idPattern.test(id) || !record || !Number.isInteger(record.size) || record.size < 1 || record.size > maximum ||
      record.blocks !== Math.ceil(record.size / blockSize)) throw Error("The private adventure is unavailable.");
  const rawKey = fromBase64(record.key);
  if (rawKey.length !== 32) throw Error("The private adventure key is invalid.");
  const key = await crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, ["decrypt"]);
  rawKey.fill(0);
  const directory = root() + "/" + id, parts = [];
  for (let index = 0; index < record.blocks; index++) {
    signal?.throwIfAborted();
    requireAccess(stamp);
    const path = directory + "/" + partName(index);
    const url = foundry.utils.getRoute?.(path) ?? path;
    const response = await fetch(url, {signal, credentials:"same-origin", cache:"no-store"});
    if (!response.ok || Number(response.headers.get("content-length")) > 2_800_000) throw Error("A private adventure part is unavailable.");
    const json = await response.text();
    if (json.length > 2_800_000) throw Error("A private adventure part is invalid.");
    const {iv, bytes} = JSON.parse(json);
    const part = await crypto.subtle.decrypt({name:"AES-GCM", iv:fromBase64(iv), additionalData:aad(id,index)}, key, fromBase64(bytes));
    if (part.byteLength !== Math.min(blockSize, record.size - index * blockSize)) throw Error("A private adventure part is incomplete.");
    parts.push(part);
  }
  requireAccess(stamp);
  return new Blob(parts);
}
