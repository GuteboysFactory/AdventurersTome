const characteristics = ["brawn", "agility", "intellect", "cunning", "willpower", "presence"];
const attackSkills = new Set(["melee", "melee-light", "melee-heavy", "brawl", "ranged", "ranged-light", "ranged-heavy", "gunnery"]);
const ranges = ["engaged", "short", "medium", "long", "extreme"];
const equippedStates = new Set(["equipped", "stowed"]);
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
const canonicalId = value => typeof value === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
const slug = value => String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
function json(text) {
  try { return typeof text === "string" ? JSON.parse(text) : null; }
  catch { return null; }
}

export function fixedProtectedAttack(definition) {
  const m = definition?.attackMechanics;
  if (definition?.visibility !== "gm-private" || definition.importPolicy?.gmReviewBeforeBinding !== true ||
      m?.damageModel !== "fixed-total" || m.damageCharacteristic !== "none" ||
      !attackSkills.has(m.skillId) || m.includesBrawn !== /^(melee|brawl)/.test(m.skillId) ||
      !ranges.includes(slug(m.range)) || !integer(m.damage, 0, 100) || !integer(m.criticalRating, 0, 10) ||
      !equippedStates.has(definition.initialEquipmentState) ||
      typeof definition.name !== "string" || !definition.name.trim() ||
      !Array.isArray(m.weaponQualities) || m.weaponQualities.length > 30) return null;
  const qualities = m.weaponQualities.map(quality => ({id: quality?.id, rank: quality?.rank}));
  if (qualities.some(q => !canonicalId(q.id) || !integer(q.rank, 0, 100)) ||
      new Set(qualities.map(q => q.id)).size !== qualities.length) return null;
  qualities.sort((a, b) => a.id.localeCompare(b.id));
  return {profile: {name: definition.name, visibility: "gm-private", damageMode: "fixed",
    damage: m.damage, critical: m.criticalRating, skillId: m.skillId, range: slug(m.range), qualities},
    startEquipment: definition.initialEquipmentState};
}

export function protectedStatSource(row, progression) {
  if (!["rival", "nemesis"].includes(row.genesysRole) || !integer(row.silhouette, 0, 10) ||
      !characteristics.every(key => integer(row.characteristics?.[key], 1, 6))) return null;
  const skills = {};
  for (const [label, rank] of Object.entries(row.skills ?? {})) {
    const key = slug(label);
    if (!attackSkills.has(key)) continue;
    if (!integer(rank, 0, 5) || Object.hasOwn(skills, key)) return null;
    skills[key] = rank;
  }
  for (const key of attackSkills) skills[key] ??= 0;
  return {phase: "starting-profile", progressionSource: progression?.actorId === row.id ? progression : null,
    profile: {role: row.genesysRole, characteristics: Object.fromEntries(characteristics.map(key => [key, row.characteristics[key]])),
      skills: Object.fromEntries([...attackSkills].sort().map(key => [key, skills[key]])), silhouette: row.silhouette}};
}

export function protectedCombatReview(notes, actorUuid) {
  const statNotes = notes.filter(note => note.gapTrueblood?.stats && note.gapTrueblood?.actorUuid === actorUuid);
  if (statNotes.length !== 1) return null;
  const stat = statNotes[0];
  if (stat.gapTrueblood.stats.phase !== "starting-profile") return null;
  const statsBasis = JSON.stringify(stat.gapTrueblood.stats);
  const review = stat.gapTruebloodStatsReview;
  const revision = review?.basis === statsBasis && typeof review.revision === "string" ? review.revision : null;
  const byId = new Map(), duplicates = new Set();
  for (const note of notes) {
    const row = json(note.gapAttack);
    if (row?.visibility !== "gm-private" || row.reviewRequired !== true || !row.protectedFixed ||
        !stat.gapTrueblood.stats.attacks?.includes(row.sourceId)) continue;
    if (byId.has(row.sourceId)) duplicates.add(row.sourceId);
    const approved = note.gapAttackV2Review;
    const valid = revision && approved?.statsRevision === revision && approved.basis === note.gapAttack &&
      typeof approved.revision === "string" && equippedStates.has(approved.equipment);
    byId.set(row.sourceId, {id: note.id, attackId: row.sourceId, title: note.title, basis: note.gapAttack, ...row.protectedFixed,
      approved: Boolean(valid), revision: valid ? approved.revision : null,
      equipment: valid ? approved.equipment : row.protectedFixed.startEquipment});
  }
  for (const key of duplicates) byId.delete(key);
  return {id: stat.id, statsBasis, revision, profile: stat.gapTrueblood.stats.profile, attacks: [...byId.values()]};
}

export function updateProtectedCombatReview(notes, actorUuid, change) {
  const current = protectedCombatReview(notes, actorUuid);
  if (!current || current.statsBasis !== change.statsBasis || current.revision !== change.statsRevision) {
    throw Error("The private stats changed. Reopen Adventures and review the current profile.");
  }
  if (change.kind === "stats") return notes.map(note => note.id === current.id ? {...note,
    gapTruebloodStatsReview: change.revoke ? null : {basis: current.statsBasis, revision: change.revision}} : note);
  const attack = current.attacks.find(row => row.id === change.id);
  if (!current.revision || !attack || attack.basis !== change.attackBasis || attack.revision !== change.attackRevision ||
      (!change.revoke && !equippedStates.has(change.equipment))) throw Error("Review the current stats, attack and equipment first.");
  return notes.map(note => note.id === attack.id ? {...note, gapAttackV2Review: change.revoke ? null :
    {basis: attack.basis, statsRevision: current.revision, equipment: change.equipment, revision: change.revision}} : note);
}

export function protectedAttackGrant(notes, request, context) {
  const review = protectedCombatReview(notes, request.actorUuid);
  const attack = review?.attacks.find(row => row.attackId === request.attackId);
  if (!attack?.approved || attack.equipment !== "equipped" || !ranges.includes(attack.profile.range) ||
      ranges.indexOf(request.range) > ranges.indexOf(attack.profile.range)) return null;
  return {payload: {ready: true, profile: {...attack.profile, name: "Private attack"},
    attackerProfile: {...review.profile, actorUuid: context.actor.uuid, sourceActorUuid: request.actorUuid,
      revision: review.revision, approved: true}}, revision: attack.revision};
}
