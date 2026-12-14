const MAX_ARCHIVE = 64 * 1024 * 1024;
const MAX_ENTRY = 24 * 1024 * 1024;
const MAX_EXPANDED = 128 * 1024 * 1024;
const MAX_JSON = 1024 * 1024;
const decoder = new TextDecoder("utf-8", {fatal: true});
const reviewedSources = new WeakMap();

function validPath(path) {
  return typeof path === "string" && path.length <= 512 &&
    !/[\\:?#\u0000-\u001f]/.test(path) && path.split("/").every(part => part && part !== "." && part !== "..");
}

async function inflate(raw, expected) {
  if (!globalThis.DecompressionStream) throw Error("This browser cannot open compressed GAP files.");
  const reader = new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const data = new Uint8Array(expected);
  let length = 0;
  try {
    for (;;) {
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

function readDirectory(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = at => view.getUint16(at, true);
  const u32 = at => view.getUint32(at, true);
  let end = bytes.length - 22;
  const minEnd = Math.max(0, end - 65535);
  while (end >= minEnd && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--;
  if (end < minEnd) throw Error("Invalid GAP ZIP directory.");
  const count = u16(end + 10);
  const directory = u32(end + 16);
  if (!count || count > 2048 || directory + u32(end + 12) !== end ||
      u16(end + 4) || u16(end + 6) || u16(end + 8) !== count) throw Error("Unsupported GAP ZIP directory.");

  const entries = new Map();
  let total = 0;
  let cursor = directory;
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > end || u32(cursor) !== 0x02014b50) throw Error("Truncated GAP ZIP directory.");
    const flags = u16(cursor + 8), method = u16(cursor + 10);
    const compressed = u32(cursor + 20), size = u32(cursor + 24);
    const nameLength = u16(cursor + 28), extra = u16(cursor + 30), comment = u16(cursor + 32);
    const offset = u32(cursor + 42), next = cursor + 46 + nameLength + extra + comment;
    if (next > end || u16(cursor + 34) || flags & 0x2041 || ![0, 8].includes(method) ||
        size > MAX_ENTRY || (total += size) > MAX_EXPANDED) throw Error("Unsupported or oversized GAP ZIP entry.");
    const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
    const folder = name.endsWith("/");
    const path = folder ? name.slice(0, -1) : name;
    if (!validPath(path) || entries.has(path)) throw Error("Unsafe or duplicate GAP ZIP path.");
    if (!folder) {
      if (offset + 30 > directory || u32(offset) !== 0x04034b50 ||
          u16(offset + 6) !== flags || u16(offset + 8) !== method) throw Error("Invalid GAP ZIP entry header.");
      const start = offset + 30 + u16(offset + 26) + u16(offset + 28);
      if (start + compressed > directory || u16(offset + 26) !== nameLength ||
          decoder.decode(bytes.subarray(offset + 30, offset + 30 + nameLength)) !== name ||
          (method === 0 && compressed !== size)) throw Error("Invalid GAP ZIP entry data.");
      entries.set(path, {size, read: () => {
        const data = bytes.subarray(start, start + compressed);
        return method === 0 ? data : inflate(data, size);
      }});
    }
    cursor = next;
  }
  if (cursor !== end) throw Error("Invalid GAP ZIP directory length.");
  return entries;
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

export async function previewGap(file, {systemId, digest, signal} = {}) {
  if (systemId !== "genesys-vtt") throw Error("GAP preview is available in Genesys VTT worlds.");
  if (!file || file.size < 22 || file.size > MAX_ARCHIVE) throw Error("Choose a GAP or ZIP file of up to 64 MiB.");
  const entries = readDirectory(new Uint8Array(await file.arrayBuffer()));
  const roots = [...entries.keys()].filter(path => /^(?:[^/]+\/)?manifest\.json$/.test(path));
  if (roots.length !== 1) throw Error("Expected one GAP manifest at the archive root or inside one top-level folder.");
  const prefix = roots[0].slice(0, -"manifest.json".length);
  const files = new Map([...entries].filter(([path]) => path.startsWith(prefix)).map(([path, entry]) => [path.slice(prefix.length), entry]));
  const checksums = new Map();

  async function read(path, limit, verify = true) {
    signal?.throwIfAborted();
    const entry = files.get(path);
    if (!entry || entry.size > limit) throw Error("Missing or oversized GAP entry: " + path);
    const bytes = await entry.read();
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
  if (checksumFile?.algorithm !== "sha256" || !Array.isArray(checksumFile.files)) throw Error("Invalid GAP checksums.");
  for (const row of checksumFile.files) {
    if (!validPath(row?.path) || checksums.has(row.path) || !/^[a-f0-9]{64}$/.test(row.sha256) ||
        !Number.isSafeInteger(row.bytes) || row.bytes !== files.get(row.path)?.size) {
      throw Error("GAP checksum entry is invalid or references a missing file.");
    }
    checksums.set(row.path, row);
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
  for (const id of [...encounters.keys()].sort()) orderedEncounters.add(id);

  const preview = {
    id: manifest.id, title: text(manifest.title), version: text(manifest.packVersion),
    chapters: adventure.chapters.map(row => ({id: text(row.id), title: text(row.title), status: text(row.status), included: chapters.has(row.id)})),
    warnings,
    encounters: [...orderedEncounters].map((id, order) => {
      const encounter = encounters.get(id);
      const chapter = chapterForEncounter.get(id);
      const scene = scenes.get(encounter.sceneId);
      if (encounter.sceneId && !scene) warnings.push(encounter.name + ": linked scene is missing.");
      return {
        id: encounter.id, name: encounter.name, order, chapterId: text(chapter?.id), chapterTitle: text(chapter?.title), status: text(encounter.status),
        scene: scene?.name, map: scene?.asset, needsCalibration: scene?.grid?.calibration === "required",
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
  reviewedSources.set(preview, {scenes, actors, encounters, read});
  return preview;
}

export function getGapEncounterSource(preview, encounterId) {
  const state = reviewedSources.get(preview);
  const encounter = state?.encounters.get(encounterId);
  if (!encounter) return null;
  const scene = state.scenes.get(encounter.sceneId);
  return {encounter, scene, actors: state.actors, async readMap() {
    const path = scene?.asset;
    return {path, bytes: await state.read(path, MAX_ENTRY)};
  }};
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}

export async function createGapEncounterBrief(preview, encounterId, env) {
  if (!env.canWrite()) throw Error("Only a GM in a Genesys VTT world can import a GAP encounter brief.");
  const encounter = preview?.encounters.find(row => row.id === encounterId);
  if (!encounter || !preview.id) throw Error("Preview the GAP encounter again before importing.");
  const key = JSON.stringify([preview.id, encounter.id]);
  const _id = (await env.digest(new TextEncoder().encode(key))).slice(0, 16);
  if (!env.canWrite()) throw Error("GM access changed.");
  const marker = {key, campaignTitle: preview.title, chapterId: encounter.chapterId, chapterTitle: encounter.chapterTitle, order: encounter.order};
  const existing = env.get(_id);
  if (existing) {
    if (existing.getFlag("adventurers-tome", "gapEncounter")?.key !== key) throw Error("The encounter's destination ID is already in use.");
    if (!existing.getFlag("adventurers-tome", "gapEncounter")?.campaignTitle) await existing.setFlag?.("adventurers-tome", "gapEncounter", marker);
    return {id: existing.id, reused: true};
  }

  const section = (title, items) => items.length
    ? "<h2>" + title + "</h2><ul>" + items.map(item => "<li>" + escapeHtml(item) + "</li>").join("") + "</ul>" : "";
  const content = [
    "<p>" + escapeHtml(preview.title) + "</p>",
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
    if (journal?.getFlag("adventurers-tome", "gapEncounter")?.key === key) return {id: journal.id, reused: true};
    throw error;
  }
}

export async function importGapAdventure(preview, env) {
  if (!env.canWrite()) throw Error("Only a GM in Genesys VTT can import an adventure.");
  if (!preview?.id || !Array.isArray(preview.chapters) || !Array.isArray(preview.encounters)) {
    throw Error("Preview the adventure before importing.");
  }
  const _id = (await env.digest(new TextEncoder().encode(JSON.stringify(["gap-adventure", preview.id])))).slice(0, 16);
  if (!env.canWrite()) throw Error("GM access changed.");
  const marker = {id: preview.id, title: preview.title, chapters: preview.chapters};
  const existing = env.get(_id);
  if (existing) {
    if (existing.getFlag("adventurers-tome", "gapAdventure")?.id !== preview.id) throw Error("The adventure's destination ID is already in use.");
    await existing.setFlag("adventurers-tome", "gapAdventure", marker);
  } else {
    await env.create({_id, name: preview.title, ownership: {default: 0},
      flags: {"adventurers-tome": {gapAdventure: marker, access: {visibility: "gm", discovered: false}}}});
  }
  let created = 0, reused = 0, firstId;
  for (const encounter of preview.encounters) {
    const result = await createGapEncounterBrief(preview, encounter.id, env);
    firstId ??= result.id;
    if (result.reused) reused++;
    else created++;
    env.progress?.(created + reused, preview.encounters.length);
  }
  return {created, reused, firstId};
}
