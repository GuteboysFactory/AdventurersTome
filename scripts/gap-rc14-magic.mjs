const SID = "genesys-vtt";
const rulesKey = "flags.genesys-vtt.rulesProfile";
const bookKey = "flags.genesys-vtt.spells26";
const standardCasting = "approved-design-standard-gm-staging-runtime-pending";

export function isRc14StandardSpell(card) {
  return card.disposition === standardCasting && card.profileMode === "Standard" &&
    card.designApproved === true && card.ownerApproved === true && card.recipe?.input &&
    !card.recipe.manualEnergy && !card.playGuard?.precommitEnergyClassification;
}

export async function readRc14Magic(archive, digest) {
  const indexes = archive.manifest.rc14ReleaseContract.privateIndexes;
  const [casting, patches] = await Promise.all([
    archive.json(indexes.casting), archive.json(indexes["casting-skill-patches"])
  ]);
  const byProfile = new Map();
  for (const card of casting.records.filter(isRc14StandardSpell)) {
    const list = byProfile.get(card.profileId) ?? [];
    const spellId = (await digest(new TextEncoder().encode(JSON.stringify([archive.manifest.id, card.id, "spell"])))).slice(0, 24);
    const {skillId, actionId, effects} = card.recipe.input;
    list.push({card, spell:{id:"gap-" + spellId, name:card.sourceName, skillId, actionId, effects, source:"GAP"}});
    byProfile.set(card.profileId, list);
  }
  return {byProfile, patches:new Map(patches.records.map(row => [row.profileId,row]))};
}

export function bindRc14Magic(magic, profile, sourceActorId) {
  const cards = magic.byProfile.get(profile.id);
  if (!cards?.length) return null;
  if (cards.some(({card}) => card.sourceActorId !== sourceActorId || card.role !== profile.genesysRole)) {
    throw Error("A Standard magic recipe does not match the bound Actor and role.");
  }
  const patch = magic.patches.get(profile.id);
  const skill = patch?.actualStagingSkill;
  if (patch && (patch.sourceActorId !== sourceActorId || patch.role !== profile.genesysRole || patch.profileMode !== "Standard" ||
      patch.ownerApproved !== true || patch.operation !== "stage-exact-skill-rank-only-no-live-reset" ||
      skill?.onlyIfAbsentOrRankZero !== true || skill.preservePositiveLiveRank !== true || skill.preserveAllOtherSkills !== true ||
      !Number.isInteger(skill.rank) || skill.rank < 1 || skill.rank > 5 || !cards.some(({spell}) => spell.skillId === skill.id))) {
    throw Error("An RC14 casting skill update does not match the reviewed skill and profile.");
  }
  return {cards, skill, role:profile.genesysRole, type:profile.documentType};
}

export function projectRc14Magic(binding, document, live, prepare) {
  const {cards, skill, role, type} = binding;
  const actor = live ?? document;
  const flag = (scope,key) => actor.getFlag?.(scope,key) ?? actor.flags?.[scope]?.[key];
  const outcomes = [];
  const record = (card, spell, status, reason) => outcomes.push({
    id:card.id, spellId:spell.id, actorId:document._id, status, ...(reason && {reason})
  });
  if (actor.type !== type || actor.system.role !== role || typeof prepare !== "function") {
    const reason = typeof prepare !== "function" ? "Genesys magic preparation is unavailable." : "The live Actor uses a different type or role.";
    for (const {card,spell} of cards) record(card,spell,"blocked",reason);
    return {changes:{},outcomes};
  }
  const liveProfile = flag(SID,"rulesProfile");
  const rulesProfile = !liveProfile || liveProfile === "core-only" ? "realms-of-terrinoth" : liveProfile;
  const liveSkills = actor.system.skills ?? [];
  const skills = Array.from(liveSkills);
  const spellSkills = new Set(cards.map(({spell}) => spell.skillId));
  const changes = {};
  const rankSources = document.system.skills.filter(row => spellSkills.has(row.id) && row.rank > 0);
  if (skill) rankSources.push(skill);
  for (const source of rankSources) {
    const index = skills.findIndex(row => row.id === source.id);
    if (skills[index]?.rank > 0) continue;
    if (index < 0) skills.push({id:source.id, rank:source.rank, career:source.career});
    else skills[index] = {...skills[index], rank:source.rank};
    changes["system.skills"] = skills;
  }
  if (liveProfile !== rulesProfile) changes[rulesKey] = rulesProfile;
  const spells = flag(SID,"spells26") ?? [];
  if (!Array.isArray(spells)) throw Error("The existing Genesys spellbook is not an array.");
  const next = [...spells];
  const projected = {
    id:document._id, uuid:actor.uuid ?? "Actor." + document._id, name:actor.name, type, isOwner:true,
    system:{...actor.system, skills}, items:actor.items,
    getFlag:(scope,key) => scope === SID && key === "rulesProfile" ? rulesProfile : flag(scope,key)
  };
  for (const {card,spell} of cards) {
    const sameId = next.find(row => row?.id === spell.id);
    const existing = sameId ?? next.find(row => row?.name?.trim().toLowerCase() === spell.name.trim().toLowerCase());
    if (existing && !sameId && (existing.skillId !== spell.skillId || existing.actionId !== spell.actionId ||
        JSON.stringify(existing.effects ?? {}) !== JSON.stringify(spell.effects))) {
      record(card,spell,"blocked","An existing spell uses this name with a different recipe. The GM's spell was preserved.");
      continue;
    }
    try {
      prepare(projected, existing ?? spell);
      if (!existing) next.push(spell);
      record(card,existing ?? spell,existing ? "reused" : "added");
    } catch (error) {
      record(card,spell,"blocked",String(error.message ?? error));
    }
  }
  if (next.length !== spells.length) changes[bookKey] = next;
  return {changes,outcomes};
}

export function applyRc14MagicToActor(document, changes) {
  if (changes["system.skills"]) document.system.skills = changes["system.skills"];
  if (changes[rulesKey] || changes[bookKey]) {
    document.flags[SID] = {...document.flags[SID],
      ...(changes[rulesKey] && {rulesProfile:changes[rulesKey]}),
      ...(changes[bookKey] && {spells26:changes[bookKey]})};
  }
}
