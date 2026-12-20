const prefix = "extensions/trueblood-legacy/";
export const TRUEBLOOD_INDEX = prefix + "index.json";
const id = value => typeof value === "string" && /^[\w.:-]{1,250}$/.test(value);
const privateOnly = row => row?.visibility === "gm-private" && row.defaultVisible === false &&
  row.revealPolicy === "never" && row.rawActorProjectionAllowed === false;
const label = value => typeof value === "string" && Boolean(value.trim());

export async function readGapTrueblood(read, actors, chapters, encounters) {
  const index = await read(TRUEBLOOD_INDEX);
  if (!privateOnly(index) || index.contractVersion !== "1.0-rc11" || !Array.isArray(index.actorIds) ||
      !Array.isArray(index.storyBeatIds) || index.actorIds.some(key => !actors.has(key)) ||
      new Set(index.actorIds).size !== index.actorIds.length) throw Error("Unsupported private Trueblood extension.");
  const load = async key => {
    const path = index[key];
    if (typeof path !== "string" || !path.startsWith(prefix) || !path.endsWith(".json")) throw Error("Invalid private Trueblood reference.");
    const row = await read(path);
    if (!privateOnly(row) || !id(row.id)) throw Error("Invalid private Trueblood record.");
    return row;
  };
  const [story, progression, artifact, attack, binding, catalog] = await Promise.all(
    ["storyBeatIndex", "progression", "futureArtifact", "futureAttack", "ownerBinding", "referenceCatalog"].map(load));
  if (!Array.isArray(story.records) || story.records.length !== index.storyBeatIds.length) throw Error("Invalid Trueblood story index.");
  const expected = new Set(index.storyBeatIds);
  for (const row of story.records) {
    if (!privateOnly(row) || !expected.delete(row.id) || !chapters.has(row.chapterId) || !label(row.title) ||
        !label(row.gmText) || !Array.isArray(row.anchorIds) || row.anchorIds.some(key =>
          encounters.get(key)?.chapterId !== row.chapterId) ||
        !Array.isArray(row.actorIds) || row.actorIds.some(key => !actors.has(key)) ||
        row.stateGate?.automatic !== false || row.importPolicy?.referenceOnly !== true) throw Error("Invalid private Trueblood story beat.");
  }
  if (expected.size || new Set([progression.id, artifact.id, attack.id, binding.id, catalog.id]).size !== 5 ||
      !index.actorIds.includes(attack.ownerActorId) || progression.actorId !== attack.ownerActorId ||
      attack.itemDefinitionRef !== artifact.id || binding.identity?.proposedOwnerSourceId !== attack.ownerActorId ||
      binding.identity?.proposedItemSourceId !== artifact.id || binding.identity?.proposedAttackSourceId !== attack.id) {
    throw Error("Invalid Trueblood identity linkage.");
  }
  return {actorIds: new Set(index.actorIds), story: story.records, progression, artifact, attack, binding, catalog};
}

export function gapTruebloodNote(packId, row, kind, body, title, source = {}) {
  return {id: JSON.stringify(["gap-trueblood", packId, row.id]), title, body, type: "prep",
    gapTrueblood: {packId, kind, sourceId: row.id, sourceTitle: title, sourceBody: body, ...source}};
}

export function mergeGapTruebloodNotes(current, incoming) {
  const pending = new Map(incoming.map(note => [note.id, note]));
  const kept = current.map(note => {
    const next = pending.get(note.id);
    if (!next) return note;
    if (!note.gapTrueblood || note.gapTrueblood.packId !== next.gapTrueblood.packId) throw Error("Private GAP note identity conflict.");
    pending.delete(note.id);
    const replaceBody = note.body === note.gapTrueblood.sourceBody && note.body !== next.body;
    return {...note, gapTrueblood: next.gapTrueblood,
      title: note.title === note.gapTrueblood.sourceTitle ? next.title : note.title,
      ...(replaceBody ? {body: next.body, richText: ""} : {}),
      ...(next.attachments ? {attachments: [...(note.attachments ?? []).filter(ref =>
        ref.id !== note.gapTrueblood.artworkId), ...next.attachments]} : {})};
  });
  return [...kept, ...pending.values()];
}

export function attackDrafts(vault, actor) {
  if (!vault?.allowed()) return [];
  return vault.notes(actor).flatMap(note => {
    try {
      const row = JSON.parse(note.gapAttack);
      return row.structured === true && row.visibility === "gm-private" && row.reviewRequired === true ?
        [{id: note.id, title: note.title, approved: note.gapAttackApproval === note.gapAttack}] : [];
    } catch { return []; }
  });
}
