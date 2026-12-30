export const GAP_CHARACTER_PROFILE_CAPABILITY = "private-character-profile-projection-v2.0";

const indexPath = "character-profiles/index.json";
const profilePath = /^character-profiles\/profiles\/[\w.-]+\.json$/;
const revealPath = /^character-profiles\/reveal\/[\w.-]+\.json$/;
const identifier = value => typeof value === "string" && /^[\w.:-]{1,250}$/.test(value);
const content = value => typeof value === "string" && Boolean(value.trim());
const privateRecord = row => row.visibility === "gm-private" && row.defaultVisible === false &&
  row.revealPolicy === "never" && row.rawActorProjectionAllowed === false;

export async function readGapCharacterProfiles(contract, paths, read, actors) {
  const result = {profiles: [], issues: []};
  if (!contract) return result;
  if (contract.requiredCapability !== GAP_CHARACTER_PROFILE_CAPABILITY ||
      contract.contractVersion !== "2.0-rc10" || contract.index !== indexPath) {
    result.issues.push("Unsupported GAP character profile contract. The source remains in the GAP file.");
    return result;
  }
  const index = await read(indexPath);
  if (!Array.isArray(index?.profiles) || index.contractVersion !== contract.contractVersion ||
      index.visibility !== "gm-private" || index.defaultVisible !== false) {
    throw Error("Invalid private GAP character profile index.");
  }

  const candidates = new Map();
  for (const path of paths) {
    if (!revealPath.test(path)) continue;
    const candidate = await read(path);
    if (!identifier(candidate?.id) || candidates.has(candidate.id)) throw Error("Invalid GAP introduction ID.");
    candidates.set(candidate.id, candidate);
  }

  const actorIds = new Set(), recordIds = new Set();
  for (const entry of index.profiles) {
    if (!profilePath.test(entry?.path) || !identifier(entry?.profileId) || !actors.has(entry.actorId) ||
        actorIds.has(entry.actorId)) throw Error("Invalid GAP character profile association.");
    const profile = await read(entry.path);
    if (profile?.id !== entry.profileId || profile.actorId !== entry.actorId || !Array.isArray(profile.records) ||
        !Array.isArray(profile.knownInformationRefs) || recordIds.has(profile.id)) {
      throw Error("Invalid GAP character profile record.");
    }
    actorIds.add(profile.actorId);
    recordIds.add(profile.id);
    if (!privateRecord(profile)) result.issues.push("Unexpected profile visibility. The profile was kept private.");
    const fields = [];
    for (const field of profile.records) {
      if (!identifier(field?.id) || recordIds.has(field.id) || !identifier(field.fieldKey) ||
          !content(field.label) || !content(field.text)) throw Error("Invalid GAP character profile field.");
      recordIds.add(field.id);
      if (!privateRecord(field)) result.issues.push("Unexpected profile field visibility. The field was kept private.");
      fields.push(field);
    }
    if (!fields.some(field => field.id === profile.biographyFieldId && field.fieldKey === "biography")) {
      throw Error("GAP character profile has no matching Biography field.");
    }
    const introductions = [];
    for (const id of profile.knownInformationRefs) {
      const row = candidates.get(id);
      if (!row || row.actorId !== profile.actorId || row.profileId !== profile.id || recordIds.has(id)) {
        throw Error("Invalid GAP character introduction association.");
      }
      recordIds.add(id);
      candidates.delete(id);
      const payload = row.playerPayload;
      if (row.recordKind !== "character-known-information" || row.visibility !== "player-revealable" ||
          row.defaultVisible !== false || row.revealPolicy !== "gm-controlled" || !row.requiresGMApproval ||
          row.recipientScope !== "explicit-recipients" || row.rawActorProjectionAllowed !== false ||
          !content(payload?.title) || !content(payload?.text) || !Array.isArray(payload.images) || payload.images.length ||
          Object.keys(payload).some(key => !["title", "text", "images"].includes(key))) {
        result.issues.push("A GAP introduction has unsupported visibility or content and remains in the source file.");
        continue;
      }
      introductions.push(row);
    }
    result.profiles.push({profile, fields, introductions});
  }
  if (candidates.size) result.issues.push("Unlinked GAP introductions remain in the source file.");
  result.issues = [...new Set(result.issues)];
  return result;
}

export function gapCharacterProfileNotes(packId, {profile, fields, introductions}) {
  const makeNote = (row, fieldKey, title, body, kind) => ({
    id: JSON.stringify(["gap-character-profile", packId, row.id]), title, body, type: "reminder", status: "open",
    gapCharacterProfile: {
      packId, profileId: profile.id, sourceId: row.id, actorId: profile.actorId,
      kind, fieldKey, profileKind: String(profile.profileKind ?? ""), language: String(profile.language ?? ""),
      reviewStatus: String(profile.reviewStatus ?? ""), sourceRefs: JSON.stringify(row.sourceRefs ?? profile.sourceRefs ?? []),
      provenance: JSON.stringify(row.provenance ?? null), contentOrigin: String(row.contentOrigin ?? ""), sourceTitle: title, sourceBody: body
    }
  });
  return [
    ...fields.map(row => makeNote(row, row.fieldKey, row.label, row.text, "private")),
    ...introductions.map(row => makeNote(row, "knownInformation", row.playerPayload.title, row.playerPayload.text, "candidate"))
  ];
}

export function mergeGapCharacterProfileNotes(packId, notes, incoming, {retainRetired = false, report = () => {}} = {}) {
  const pending = new Map(incoming.map(note => [note.id, note]));
  const updated = [];
  for (const note of notes) {
    const next = pending.get(note.id);
    const previous = note.gapCharacterProfile;
    if (previous?.packId !== packId) {
      if (next) throw Error("GAP character profile note identity conflict.");
      updated.push(note);
      continue;
    }
    if (next) {
      pending.delete(note.id);
      const local = note.title !== previous.sourceTitle || note.body !== previous.sourceBody;
      const changed = next.title !== previous.sourceTitle || next.body !== previous.sourceBody;
      report(note.id, local ? changed ? "conflict" : "local" : changed ? "updated" : "unchanged");
      const replaceBody = note.body === previous.sourceBody && note.body !== next.body;
      updated.push({...note, gapCharacterProfile: {...next.gapCharacterProfile,
        ...(note.title !== previous.sourceTitle && {sourceTitle:previous.sourceTitle}),
        ...(note.body !== previous.sourceBody && {sourceBody:previous.sourceBody})},
        title: note.title === previous.sourceTitle ? next.title : note.title,
        ...(replaceBody ? {body: next.body, richText: ""} : {})});
    } else if (retainRetired || note.title !== previous.sourceTitle || note.body !== previous.sourceBody) {
      report(note.id,"retired");
      updated.push({...note, gapCharacterProfile: {...previous, retired: true}});
    }
  }
  for (const id of pending.keys()) report(id,"created");
  return [...updated, ...pending.values()];
}

export function viewGapCharacterProfile(vault, actor) {
  if (!vault?.allowed()) return [];
  return vault.notes(actor).flatMap(note => {
    const row = note.gapCharacterProfile;
    if (!row || row.retired || !["private", "candidate"].includes(row.kind)) return [];
    return [{
      fieldKey: row.fieldKey, title: note.title, text: note.body, isBiography: row.fieldKey === "biography",
      isCandidate: row.kind === "candidate"
    }];
  }).sort((a, b) => Number(b.fieldKey === "biography") - Number(a.fieldKey === "biography"));
}
