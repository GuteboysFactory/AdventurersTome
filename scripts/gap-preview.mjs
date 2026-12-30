import {readGapTrueblood, TRUEBLOOD_INDEX} from "./gap-trueblood.mjs";
import {previewGapProjection, usesGapProjectionContract} from "./gap-projection-import.mjs";
import {readGapCharacterProfiles} from "./gap-character-profiles.mjs";

const MAX_ARCHIVE = 512 * 1024 * 1024;
const MAX_ENTRY = 64 * 1024 * 1024;
const MAX_EXPANDED = 1024 * 1024 * 1024;
const MAX_JSON = 1024 * 1024;
const decoder = new TextDecoder("utf-8", {fatal: true});
const reviewedSources = new WeakMap();

function validPath(path) {
  return typeof path === "string" && path.length <= 512 &&
    !/[\\:?#\u0000-\u001f]/.test(path) && path.split("/").every(part => part && part !== "." && part !== "..");
}

async function inflate(payload, expected, signal) {
  if (!globalThis.DecompressionStream) throw Error("This browser cannot open compressed GAP files.");
  const reader = payload.stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const data = new Uint8Array(expected);
  let length = 0;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const {done, value} = await reader.read();
      if (done) break;
      if (length + value.length > expected) throw Error("GAP entry exceeds its declared size.");
      data.set(value, length);
      length += value.length;
    }
  } finally { await reader.cancel().catch(() => {}); }
  if (length !== expected) throw Error("Truncated GAP entry.");
  return data;
}

async function readDirectory(file) {
  const tailOffset = Math.max(0, file.size - (22 + 65535));
  const tail = new DataView(await file.slice(tailOffset).arrayBuffer());
  let end = tail.byteLength - 22;
  while (end >= 0 && (tail.getUint32(end, true) !== 0x06054b50 ||
    end + 22 + tail.getUint16(end + 20, true) !== tail.byteLength)) end--;
  if (end < 0) throw Error("Invalid GAP ZIP directory.");
  const count = tail.getUint16(end + 10, true);
  const directory = tail.getUint32(end + 16, true);
  const directorySize = tail.getUint32(end + 12, true);
  if (!count || count > 4096 || directorySize > 8 * 1024 * 1024 ||
      directory + directorySize !== tailOffset + end ||
      tail.getUint16(end + 4, true) || tail.getUint16(end + 6, true) ||
      tail.getUint16(end + 8, true) !== count) throw Error("Unsupported GAP ZIP directory.");

  const central = new Uint8Array(await file.slice(directory, directory + directorySize).arrayBuffer());
  const view = new DataView(central.buffer);
  const u16 = at => view.getUint16(at, true);
  const u32 = at => view.getUint32(at, true);
  const entries = new Map(), paths = new Set();
  let total = 0, cursor = 0;
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > directorySize || u32(cursor) !== 0x02014b50) throw Error("Truncated GAP ZIP directory.");
    const flags = u16(cursor + 8), method = u16(cursor + 10);
    const compressed = u32(cursor + 20), size = u32(cursor + 24);
    const nameLength = u16(cursor + 28), extra = u16(cursor + 30), comment = u16(cursor + 32);
    const offset = u32(cursor + 42), next = cursor + 46 + nameLength + extra + comment;
    if (next > directorySize || u16(cursor + 34) || flags & 0x2041 || ![0, 8].includes(method) ||
        size > MAX_ENTRY || (total += size) > MAX_EXPANDED) throw Error("Unsupported or oversized GAP ZIP entry.");
    const name = decoder.decode(central.subarray(cursor + 46, cursor + 46 + nameLength));
    const folder = name.endsWith("/");
    const path = folder ? name.slice(0, -1) : name;
    if (!validPath(path) || paths.has(path)) throw Error("Unsafe or duplicate GAP ZIP path.");
    paths.add(path);
    if (!folder) {
      if (offset + 30 + nameLength + compressed > directory || (method === 0 && compressed !== size)) {
        throw Error("Invalid GAP ZIP entry data.");
      }
      entries.set(path, {size, async read(signal) {
        const header = new Uint8Array(await file.slice(offset, offset + 30 + nameLength).arrayBuffer());
        const local = new DataView(header.buffer);
        if (local.getUint32(0, true) !== 0x04034b50 || local.getUint16(6, true) !== flags ||
            local.getUint16(8, true) !== method || local.getUint16(26, true) !== nameLength ||
            decoder.decode(header.subarray(30)) !== name) throw Error("Invalid GAP ZIP entry header.");
        const start = offset + 30 + nameLength + local.getUint16(28, true);
        if (start + compressed > directory) throw Error("Invalid GAP ZIP entry data.");
        signal?.throwIfAborted();
        const payload = file.slice(start, start + compressed);
        return method === 0 ? new Uint8Array(await payload.arrayBuffer()) : inflate(payload, size, signal);
      }});
    }
    cursor = next;
  }
  if (cursor !== directorySize) throw Error("Invalid GAP ZIP directory length.");
  return entries;
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

export async function previewGap(file, {systemId, digest, signal} = {}) {
  if (systemId !== "genesys-vtt") throw Error("GAP preview is available in Genesys VTT worlds.");
  if (!file || file.size < 22 || file.size > MAX_ARCHIVE) throw Error("Choose a GAP or ZIP file of up to 512 MiB.");
  const entries = await readDirectory(file);
  const roots = [...entries.keys()].filter(path => /^(?:[^/]+\/)?manifest\.json$/.test(path));
  if (roots.length !== 1) throw Error("Expected one GAP manifest at the archive root or inside one top-level folder.");
  const prefix = roots[0].slice(0, -"manifest.json".length);
  const files = new Map([...entries].filter(([path]) => path.startsWith(prefix)).map(([path, entry]) => [path.slice(prefix.length), entry]));
  const checksums = new Map();

  async function read(path, limit, verify = true) {
    signal?.throwIfAborted();
    const entry = files.get(path);
    if (!entry || entry.size > limit) throw Error("Missing or oversized GAP entry: " + path);
    const bytes = await entry.read(signal);
    const checksum = checksums.get(path);
    if (verify && (!checksum || checksum.bytes !== bytes.length || await digest(bytes) !== checksum.sha256)) {
      throw Error("GAP entry failed its SHA-256 check: " + path);
    }
    return bytes;
  }

  const json = async (path, verify = true) => JSON.parse(decoder.decode(await read(path, MAX_JSON, verify)));
  const manifest = await json("manifest.json", false);
  if (manifest?.format !== "genesys-adventure-pack" || manifest.formatVersion !== "1.0" ||
      !["genesys", "genesys-vtt"].includes(manifest.system?.id) || !text(manifest.id) || !text(manifest.title) ||
      !validPath(manifest.entry)) throw Error("This archive is not a supported Genesys Adventure Pack v1.0.");

  const checksumFile = await json("checksums.json", false);
  if (checksumFile?.algorithm !== "sha256" || !checksumFile.files ||
      typeof checksumFile.files !== "object") throw Error("Invalid GAP checksums.");
  const checksumRows = Array.isArray(checksumFile.files) ? checksumFile.files :
    Object.entries(checksumFile.files).map(([path, sha256]) => ({path, sha256, bytes: files.get(path)?.size}));
  for (const row of checksumRows) {
    if (!validPath(row?.path) || checksums.has(row.path) || !/^[a-f0-9]{64}$/.test(row.sha256)) {
      throw Error("Invalid GAP checksum entry.");
    }
    const entry = files.get(row.path);
    if (!entry) throw Error("GAP package is missing " + row.path + ". Choose the complete .gap file.");
    if (!Number.isSafeInteger(row.bytes) || row.bytes !== entry.size) throw Error("Invalid GAP entry size: " + row.path);
    checksums.set(row.path, row);
  }

  if (usesGapProjectionContract(manifest)) {
    const readProjectionJson = async path => JSON.parse(decoder.decode(await read(path, 16 * MAX_JSON)));
    const {preview, reference, manifest: frozenManifest} = await previewGapProjection(manifest, file, readProjectionJson, digest);
    preview.fullArchiveReady = Boolean(frozenManifest);
    signal?.throwIfAborted();
    reviewedSources.set(preview, {projectionRequired: true, reference, ...(frozenManifest && {
      archive: {file, manifest: frozenManifest, json: readProjectionJson, read, paths: [...files.keys()],
        checksumPaths: [...checksums.keys()], checksum: path => checksums.get(path)?.sha256,
        sha256:preview.archiveSha256}
    })});
    return preview;
  }

  async function records(type) {
    const byId = new Map();
    for (const path of files.keys()) {
      if (!path.startsWith(type + "/") || !path.endsWith(".json")) continue;
      const data = await json(path);
      for (const row of Array.isArray(data) ? data : [data]) {
        if (!text(row?.id) || !text(row.name || row.title) || byId.has(row.id)) throw Error("Invalid or duplicate GAP record: " + path);
        byId.set(row.id, row);
      }
    }
    return byId;
  }

  const adventure = await json(manifest.entry);
  if (adventure?.id !== manifest.id || !Array.isArray(adventure.chapters)) throw Error("GAP adventure does not match its manifest.");
  const [chapters, scenes, actors, encounters] = await Promise.all(["chapters", "scenes", "actors", "encounters"].map(records));
  const definitions = await records("talents/definitions");
  const attacks = await records("items/actor-attacks");
  const talentIndexPath = text(manifest.talentIndex) || "talents/index.json";
  const talentIndex = files.has(talentIndexPath) ? await json(talentIndexPath) : null;
  const assignments = new Map();
  function assignTalent(actorId, reference) {
    if (!text(actorId) || !text(reference.talentId)) return;
    if (!assignments.has(actorId)) assignments.set(actorId, []);
    assignments.get(actorId).push(reference);
  }
  for (const definition of definitions.values()) {
    for (const actorId of definition.assignedActorIds ?? []) assignTalent(actorId, {talentId: definition.id});
  }
  for (const row of talentIndex?.actorTalentAssignments ?? []) assignTalent(row.actorId, row);
  const assignmentPath = text(manifest.npcTalentContract?.index);
  if (assignmentPath) {
    const index = await json(assignmentPath);
    if (!Array.isArray(index?.records)) throw Error("Invalid GAP NPC talent assignments.");
    for (const row of index.records) assignTalent(row.actorId, row);
  }
  const talents = {definitions, assignments};
  const warnings = [];
  const checkedMaps = new Set();
  for (const scene of scenes.values()) {
    if (!scene.asset) continue;
    if (!validPath(scene.asset) || !scene.asset.startsWith("assets/maps/") || !/\.(?:png|jpe?g|webp)$/i.test(scene.asset)) {
      throw Error("Unsupported GAP map path.");
    }
    if (!checkedMaps.has(scene.asset)) await read(scene.asset, MAX_ENTRY);
    checkedMaps.add(scene.asset);
  }

  const orderedEncounters = new Set();
  const chapterForEncounter = new Map();
  for (const chapter of adventure.chapters) {
    const ids = chapters.get(chapter.id)?.encounterIds;
    for (const id of Array.isArray(ids) ? ids : []) {
      if (!encounters.has(id)) {
        warnings.push(text(chapter.title) + ": linked encounter is missing.");
        continue;
      }
      orderedEncounters.add(id);
      if (!chapterForEncounter.has(id)) chapterForEncounter.set(id, chapter);
    }
  }
  const chaptersById = new Map(adventure.chapters.map(chapter => [chapter.id, chapter]));
  for (const id of [...encounters.keys()].sort()) {
    orderedEncounters.add(id);
    const chapter = chaptersById.get(encounters.get(id).chapterId);
    if (chapter && !chapterForEncounter.has(id)) chapterForEncounter.set(id, chapter);
  }

  const characterProfiles = await readGapCharacterProfiles(manifest.characterProfileContract, files.keys(), json, actors);
  warnings.push(...characterProfiles.issues);
  const trueblood = files.has(TRUEBLOOD_INDEX) ? await readGapTrueblood(json, actors, chapters, encounters) : null;
  if (trueblood) warnings.push("Trueblood story, draft attacks and future artifact use protected GM storage. Artifact activation requires Genesys owner binding.");
  const campaignInfo = {campaignTitle: text(manifest.title)};
  const presentation = adventure.campaignPresentation;
  if (["public", "player-public"].includes(presentation?.visibility) &&
      presentation.defaultVisible === true && presentation.requiresGMApproval !== true && presentation.grantToPlayers !== false &&
      (presentation.revealPolicy == null || ["public", "always"].includes(presentation.revealPolicy))) {
    for (const key of ["campaignSubtitle", "welcomeTitle", "welcomeText"]) {
      const value = text(presentation[key]);
      if (value) campaignInfo[key] = value;
    }
  }
  const preview = {
    id: manifest.id, title: text(manifest.title), version: text(manifest.packVersion), campaignInfo,
    maps: [...scenes.values()].map(row => ({id: row.id, name: row.name ?? row.title, type: text(row.sceneType)})),
    chapters: adventure.chapters.map(row => ({id: text(row.id), title: text(row.title), status: text(row.status), included: chapters.has(row.id)})),
    warnings,
    encounters: [...orderedEncounters].map((id, order) => {
      const encounter = encounters.get(id);
      const chapter = chapterForEncounter.get(id);
      const scene = scenes.get(encounter.sceneId);
      if (encounter.sceneId && !scene) warnings.push(encounter.name + ": linked scene is missing.");
      return {
        id: encounter.id, name: encounter.name, order, chapterId: text(chapter?.id), chapterTitle: text(chapter?.title), status: text(encounter.status),
        sceneId: scene?.id, scene: scene?.name, map: scene?.asset, needsCalibration: scene?.grid?.calibration === "required",
        participants: (Array.isArray(encounter.participants) ? encounter.participants : []).map(row => {
          const actor = actors.get(row.actorId);
          if (!actor) warnings.push(encounter.name + ": missing participant " + text(row.actorId));
          const quantity = Number.isSafeInteger(row.quantity) && row.quantity > 0 ? row.quantity : null;
          if (!quantity) warnings.push(encounter.name + ": a participant has no valid quantity.");
          return {name: actor?.name || text(row.actorId), quantity, grouping: text(row.grouping), optional: row.optional === true};
        }),
        checks: (Array.isArray(encounter.checks) ? encounter.checks : []).map(row => ({
          skill: text(row.skill), difficulty: text(row.difficulty), purpose: text(row.purpose)
        })),
        objectives: (Array.isArray(encounter.objectives) ? encounter.objectives : []).map(text).filter(Boolean),
        gmGuidance: (Array.isArray(encounter.gmGuidance) ? encounter.gmGuidance : []).map(text).filter(Boolean),
        sources: (Array.isArray(encounter.sourceRefs) ? encounter.sourceRefs : []).map(row => ({
          source: text(row.source), section: text(row.section),
          pdfPage: Number.isSafeInteger(row.pdfPage) ? row.pdfPage : null,
          printedPage: Number.isSafeInteger(row.printedPage) ? row.printedPage : null
        }))
      };
    })
  };
  reviewedSources.set(preview, {scenes, actors, encounters, talents, attacks, characterProfiles, trueblood, read, async readResources() {
    const resources = [];
    for (const path of files.keys()) {
      if (path.startsWith("items/actor-attacks/")) continue;
      const group = /^(items|journals|quests|clues|handouts|rules|tables)\//.exec(path)?.[1];
      if (!group) continue;
      if (group === "journals" && /\.md$/i.test(path)) {
        const content = decoder.decode(await read(path, MAX_JSON));
        const title = /^#\s+(.+)$/m.exec(content)?.[1] ?? path;
        const matchingChapters = adventure.chapters.filter(chapter => title.includes(chapter.title));
        resources.push({group, id: path, title, content, chapterId: matchingChapters.length === 1 ? matchingChapters[0].id : "",
          ...(trueblood && /^#### Optional Trueblood encounter\b/m.test(content) ? {protectedGuide: true} : {})});
      } else if (path.endsWith(".json")) {
        const data = await json(path);
        const rows = Array.isArray(data) ? data : Array.isArray(data?.records) ? data.records : [data];
        for (const row of rows) {
          if (!text(row?.id)) throw Error("Missing GAP resource ID: " + path);
          if (group === "items" && (row.attackMechanics || (row.embeddedOnly && row.ownerActorId))) continue;
          resources.push({...row, group});
        }
      }
    }
    return resources;
  }});
  return preview;
}

export function getGapAdventureSource(preview) {
  return reviewedSources.get(preview);
}

export function requireLegacyGapImport(preview) {
  if (preview?.projected === true || reviewedSources.get(preview)?.projectionRequired) {
    throw Error("This GAP requires the Standard/Protected projection contract. Full installation is blocked before any world writes.");
  }
}

export function getGapEncounterSource(preview, encounterId) {
  requireLegacyGapImport(preview);
  const state = reviewedSources.get(preview);
  const encounter = state?.encounters.get(encounterId);
  if (!encounter) return null;
  const scene = state.scenes.get(encounter.sceneId);
  return {encounter, scene, actors: state.actors, talents: state.talents, attacks: state.attacks};
}

export function escapeGapHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}

export async function createGapEncounterBrief(preview, encounterId, env) {
  requireLegacyGapImport(preview);
  if (!env.canWrite()) throw Error("Only a GM in a Genesys VTT world can import a GAP encounter brief.");
  const encounter = preview?.encounters.find(row => row.id === encounterId);
  if (!encounter || !preview.id) throw Error("Preview the GAP encounter again before importing.");
  const key = JSON.stringify([preview.id, encounter.id]);
  const _id = (await env.digest(new TextEncoder().encode(key))).slice(0, 16);
  if (!env.canWrite()) throw Error("GM access changed.");
  const marker = {key, campaignTitle: preview.title, chapterId: encounter.chapterId, chapterTitle: encounter.chapterTitle, order: encounter.order,
    ...(encounter.sceneId ? {mapSourceId: encounter.sceneId} : {})};
  const existing = env.get(_id);
  if (existing) {
    const previous = existing.getFlag("adventurers-tome", "gapEncounter");
    if (previous?.key !== key) throw Error("The encounter's destination ID is already in use.");
    if (Object.entries(marker).some(([field, value]) => previous[field] !== value)) {
      await existing.setFlag?.("adventurers-tome", "gapEncounter", {...previous, ...marker});
    }
    await env.organize?.(existing);
    return {id: existing.id, reused: true};
  }

  const section = (title, items) => items.length
    ? "<h2>" + title + "</h2><ul>" + items.map(item => "<li>" + escapeGapHtml(item) + "</li>").join("") + "</ul>" : "";
  const content = [
    "<p>" + escapeGapHtml(preview.title) + "</p>",
    section("Scene", [encounter.scene, encounter.map, encounter.needsCalibration ? "The map grid needs calibration." : null].filter(Boolean)),
    section("Participants", encounter.participants.map(row =>
      [row.quantity == null ? row.name : row.quantity + " × " + row.name, row.grouping, row.optional ? "Optional" : null].filter(Boolean).join(" · "))),
    section("Checks", encounter.checks.map(row => [row.skill, row.difficulty, row.purpose].filter(Boolean).join(" · "))),
    section("Objectives", encounter.objectives),
    section("GM guidance", encounter.gmGuidance),
    section("Sources", encounter.sources.map(row => [
      row.source, row.section, row.pdfPage ? "PDF p. " + row.pdfPage : null, row.printedPage ? "Printed p. " + row.printedPage : null
    ].filter(Boolean).join(" · ")))
  ].join("");
  const data = {
    _id, name: encounter.name, ownership: {default: 0},
    flags: {"adventurers-tome": {gapEncounter: marker, access: {visibility: "gm", discovered: false}}},
    pages: [{name: "GM encounter brief", type: "text", text: {content, format: 1}}]
  };
  try {
    const journal = await env.create(data);
    return {id: journal.id, reused: false};
  } catch (error) {
    const journal = env.get(_id);
    if (journal?.getFlag("adventurers-tome", "gapEncounter")?.key === key) {
      await env.organize?.(journal);
      return {id: journal.id, reused: true};
    }
    throw error;
  }
}

export async function registerGapAdventure(preview, env) {
  requireLegacyGapImport(preview);
  if (!env.canWrite()) throw Error("Only a GM in Genesys VTT can import an adventure.");
  if (!preview?.id || !Array.isArray(preview.chapters) || !Array.isArray(preview.encounters)) {
    throw Error("Preview the adventure before importing.");
  }
  const _id = (await env.digest(new TextEncoder().encode(JSON.stringify(["gap-adventure", preview.id])))).slice(0, 16);
  const maps = await Promise.all((preview.maps ?? []).map(async row => ({
    ...row, targetId: (await env.digest(new TextEncoder().encode(JSON.stringify([preview.id, row.id, "scene"])))).slice(0, 16)
  })));
  if (!env.canWrite()) throw Error("GM access changed.");
  const marker = {id: preview.id, title: preview.title, chapters: preview.chapters, maps};
  const existing = env.get(_id);
  if (existing) {
    if (existing.getFlag("adventurers-tome", "gapAdventure")?.id !== preview.id) throw Error("The adventure's destination ID is already in use.");
    await existing.setFlag("adventurers-tome", "gapAdventure", marker);
    await env.organize?.(existing);
  } else {
    await env.create({_id, name: preview.title, ownership: {default: 0},
      flags: {"adventurers-tome": {gapAdventure: marker, access: {visibility: "gm", discovered: false}}}});
  }
  return _id;
}

export async function importGapAdventure(preview, env) {
  const adventureId = await registerGapAdventure(preview, env);
  let created = 0, reused = 0, firstId;
  for (const encounter of preview.encounters) {
    const result = await createGapEncounterBrief(preview, encounter.id, env);
    firstId ??= result.id;
    await env.linkEncounter?.(encounter, result.id);
    if (result.reused) reused++;
    else created++;
    env.progress?.(created + reused, preview.encounters.length);
  }
  return {created, reused, firstId, adventureId};
}
