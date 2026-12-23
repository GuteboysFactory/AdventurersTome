import {groupProduction} from "./gap-rc14-production.mjs";

const SID = "genesys-vtt";
const rulesKey = "flags.genesys-vtt.rulesProfile";
const bookKey = "flags.genesys-vtt.spells26";
const standardCasting = "approved-design-standard-gm-staging-runtime-pending";
const stableSpellId = async (digest, packId, cardId) =>
  "gap-" + (await digest(new TextEncoder().encode(JSON.stringify([packId,cardId,"spell"])))).slice(0,24);

export function isRc14StandardSpell(card) {
  return card.disposition === standardCasting && card.profileMode === "Standard" &&
    card.designApproved === true && card.ownerApproved === true && card.recipe?.input &&
    !card.recipe.manualEnergy && !card.playGuard?.precommitEnergyClassification;
}

export async function readRc14Magic(archive, digest) {
  const indexes = archive.manifest.rc14ReleaseContract.privateIndexes;
  if (archive.manifest.packVersion === "0.9.9-rc14") {
    const [book,audit,casting] = await Promise.all([
      archive.json(indexes["production-spellbook"]),archive.json(indexes["production-magic-audit"]),archive.json(indexes.casting)
    ]);
    if ([book,audit,casting].some(row => row.visibility !== "gm-private" || row.defaultVisible !== false)) throw Error("The production spell indexes must stay private.");
    const allowed = new Map(audit.records.filter(row => row.route === "spellbook").map(row => [row.id,row.profileId]));
    const seen = new Set();
    const rows = [];
    for (const row of book.records) {
      const {id,name,skillId,actionId,implementId,firstEffectId,effects} = row.recipe;
      if (id !== row.id || seen.has(id) || allowed.get(id) !== row.profileId || effects?.acid || row.recipe.manualEnergy ||
          ![name,skillId,actionId].every(value=>typeof value==="string" && value.trim()) ||
          !effects || typeof effects !== "object" || Array.isArray(effects)) throw Error("An RC14 production spell is invalid.");
      seen.add(id);
      const spellId = await stableSpellId(digest,archive.manifest.id,id);
      rows.push({profileId:row.profileId,card:{id},spell:{id:spellId,name,skillId,actionId,implementId,firstEffectId,effects,source:"GAP"}});
    }
    if (seen.size !== allowed.size) throw Error("The RC14 spellbook and routing audit do not match.");
    const acidAudit = new Map(audit.records.filter(row => row.route === "engine-limit").map(row => [row.id,row.profileId]));
    for (const card of casting.records.filter(row=>row.recipe?.manualEnergy === "acid")) {
      const {skillId,actionId,effects} = card.recipe.input ?? {};
      if (seen.has(card.id) || acidAudit.get(card.id) !== card.profileId || card.profileMode !== "Standard" ||
          card.designApproved !== true || card.ownerApproved !== true || actionId !== "attack" ||
          typeof skillId !== "string" || !effects || typeof effects !== "object" || Array.isArray(effects)) {
        throw Error("An RC14 Acid recipe does not match the reviewed production audit.");
      }
      seen.add(card.id);
      acidAudit.delete(card.id);
      const spellId = await stableSpellId(digest,archive.manifest.id,card.id);
      rows.push({profileId:card.profileId,card,spell:{id:spellId,name:card.sourceName,skillId,actionId,
        effects:{...effects,acid:1},source:"GAP"}});
    }
    if (acidAudit.size) throw Error("An RC14 Acid recipe is missing from the casting index.");
    return {byProfile:groupProduction(rows),production:true};
  }
  const [casting, patches] = await Promise.all([
    archive.json(indexes.casting), archive.json(indexes["casting-skill-patches"])
  ]);
  const byProfile = new Map();
  for (const card of casting.records.filter(isRc14StandardSpell)) {
    const list = byProfile.get(card.profileId) ?? [];
    const spellId = await stableSpellId(digest,archive.manifest.id,card.id);
    const {skillId, actionId, effects} = card.recipe.input;
    list.push({card, spell:{id:spellId, name:card.sourceName, skillId, actionId, effects, source:"GAP"}});
    byProfile.set(card.profileId, list);
  }
  return {byProfile, patches:new Map(patches.records.map(row => [row.profileId,row]))};
}

export function bindRc14Magic(magic, profile, sourceActorId) {
  const cards = magic.byProfile.get(profile.id);
  if (magic.production) {
    const source = new Map(profile.spellRecipes.map(row=>[row.id,row]));
    const regular = (cards ?? []).filter(({card})=>!card.recipe?.manualEnergy);
    if (source.size !== regular.length || regular.some(({card,spell})=>{
      const row = source.get(card.id);
      return !row || ["name","skillId","actionId","implementId","firstEffectId"].some(key=>row[key] !== spell[key]) ||
        JSON.stringify(row.effects) !== JSON.stringify(spell.effects);
    })) throw Error("The RC14 production spellbook does not match the bound profile.");
    if (cards?.some(({card})=>card.recipe?.manualEnergy === "acid" &&
        (card.sourceActorId !== sourceActorId || card.role !== profile.genesysRole ||
          !profile.skills.some(row=>row.id === card.recipe.input.skillId && row.rank > 0)))) {
      throw Error("An RC14 Acid recipe does not match the bound Actor, role and trained skill.");
    }
    return cards?.length ? {cards,role:profile.genesysRole,type:profile.documentType,production:true} : null;
  }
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

export function projectRc14Magic(binding, document, live, prepare, nativeAcid = false) {
  const {skill, role, type, production} = binding;
  const actor = live ?? document;
  const flag = (scope,key) => actor.getFlag?.(scope,key) ?? actor.flags?.[scope]?.[key];
  const outcomes = [];
  const record = (card, spell, status, reason) => outcomes.push({
    id:card.id, spellId:spell.id, actorId:document._id, status, ...(reason && {reason})
  });
  const cards = binding.cards.filter(({card,spell})=>{
    if (card.recipe?.manualEnergy !== "acid" || nativeAcid) return true;
    record(card,spell,"manual-acid","The installed Genesys runtime does not support Acid spell damage.");
    return false;
  });
  if (!cards.length) return {changes:{},outcomes};
  // Previous upgrades populated the mechanics on an NPC shell. Foundry keeps its original document type.
  const legacyNpc = production && live?.type === "npc" && type === "monster" && flag("adventurers-tome","gapProtectedNpc") === false;
  if ((!legacyNpc && actor.type !== type) || actor.system.role !== role || typeof prepare !== "function") {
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
    id:document._id, uuid:actor.uuid ?? "Actor." + document._id, name:actor.name, type:actor.type, isOwner:true,
    system:{...actor.system, skills}, items:actor.items,
    getFlag:(scope,key) => scope === SID && key === "rulesProfile" ? rulesProfile : flag(scope,key)
  };
  for (const {card,spell} of cards) {
    const sameId = next.find(row => row?.id === spell.id || row?.id === card.id);
    const existing = sameId ?? next.find(row => row?.name?.trim().toLowerCase() === spell.name.trim().toLowerCase());
    if (existing && !sameId && (existing.skillId !== spell.skillId || existing.actionId !== spell.actionId ||
        JSON.stringify(existing.effects ?? {}) !== JSON.stringify(spell.effects))) {
      record(card,spell,"blocked","An existing spell uses this name with a different recipe. The GM's spell was preserved.");
      continue;
    }
    try {
      const prepared = prepare(projected, existing ?? spell);
      if (card.recipe?.manualEnergy === "acid" && prepared?.attackProfile?.damageType !== "acid") {
        throw Error("Genesys did not prepare this spell with Acid damage.");
      }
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
