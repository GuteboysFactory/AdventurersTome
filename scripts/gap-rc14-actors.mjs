import {attackPolicy,readRc14AttackActions,reconcileRc14ProfileAttacks} from "./gap-rc14-attacks.mjs";
import {applyRc14MagicToActor, bindRc14Magic, projectRc14Magic, readRc14Magic} from "./gap-rc14-magic.mjs";
import {rc14ProductionGear, rc14ProductionTotals, rc14ProductionWeaponChanges, readRc14Production} from "./gap-rc14-production.mjs";

const ID = "adventurers-tome";
const SID = "genesys-vtt";
const roles = new Set(["minion", "rival", "nemesis"]);
const roleFolders = {minion:"Minions", rival:"Rivals", nemesis:"Nemeses"};
const knownFolders = new Set(["NPC", ...Object.values(roleFolders), ...Object.values(roleFolders).map(role => "Monsters/" + role)]);
const ranges = new Set(["engaged", "short", "medium", "long", "extreme"]);
const characteristics = ["brawn", "agility", "intellect", "cunning", "willpower", "presence"];
const id = value => typeof value === "string" && /^[a-z\d][a-z\d.-]*$/.test(value);
const number = (input, min, max) => Number.isInteger(input) && input >= min && input <= max;
const encode = value => new TextEncoder().encode(JSON.stringify(value));
const defaults = new Set(["icons/svg/mystery-man.svg", "systems/genesys-vtt/assets/items/v1775/actor-human.svg"]);
const isDefault = image => !image || defaults.has(image);
const actorKey = (packId, sourceId) => [packId, sourceId, "actor"];
const formerPhaseClaws = "rotl.play.12d9717d90c34a6e92494effc93ba376";
const neutralAttackNames = new Map([
  ["Skinsaw Claws","Claws"],["Skinsaw Blade","Blade"],["Revenant Grasp","Grasp"],["Demonic Claw","Claw"]
]);
export const rc14OwnerNpcPolicy = "per-genesys-standard-default-v1";

export function rc14ActorId(packId, sourceId, digest) {
  return digest(encode(actorKey(packId, sourceId))).then(sha => sha.slice(0, 16));
}

export async function readRc14ArtworkBindings(archive) {
  const contract = archive.manifest.standardPlayContract;
  const [bindings, media] = await Promise.all([archive.json(contract.bindingIndex), archive.json(contract.mediaBindingIndex)]);
  const bySource = new Map(bindings.records.map(row => [row.sourceActorId, row]));
  const byMedia = new Map(media.records.map(row => [row.id, row]));
  return async sourceId => {
    const binding = bySource.get(sourceId);
    if (!binding || binding.identityConflictQuarantine) return {};
    const profile = await archive.json(binding.path);
    return Object.fromEntries(["portrait","token"].flatMap(purpose => {
      const row = byMedia.get(profile[purpose + "AssetId"]);
      return row?.purpose === purpose && row.visibility === "gm-private" && row.grantOnlyWithProjectionOrReveal
        ? [[purpose, row]] : [];
    }));
  };
}

export function standardActorData(profile, {noncombat = false, declassifyBase = false, production = false} = {}) {
  const {name, documentType, genesysRole: role, health, skills, defense, soak, group} = profile;
  const stats = profile.characteristics;
  const allowed = profile.visibility === "player-public" && profile.profileMode === "Standard" ||
    declassifyBase && profile.visibility === "gm-private" && (profile.profileMode === "Protected" || production && profile.profileMode === "Standard");
  if (!allowed || typeof name !== "string" || !name.trim() ||
      !["npc", "monster"].includes(documentType) || !roles.has(role) ||
      !characteristics.every(key => number(stats?.[key], 1, 6)) ||
      !number(health?.woundThreshold, 1, 100) || !number(health.initialWounds, 0, health.woundThreshold) ||
      !number(soak, 0, 100) || !number(defense?.melee, 0, 4) || !number(defense?.ranged, 0, 4) ||
      !number(profile.silhouette, 0, 10) || !number(profile.adversary, 0, 10) || !number(profile.extraActivations, 0, 10) ||
      !Array.isArray(skills) || skills.some(row => !id(row.id) || !number(row.rank, 0, 5) || typeof row.career !== "boolean")) {
    throw Error("Invalid Standard NPC projection.");
  }
  if (role === "nemesis" && (!number(health.strainThreshold, 1, 100) || !number(health.initialStrain, 0, health.strainThreshold))) {
    throw Error("Invalid Nemesis strain profile.");
  }
  if (role === "minion" && (!number(group?.defaultSize, 1, 50) || !number(group?.individualWoundThreshold, 1, 100) ||
      !Array.isArray(group.skillIds) || !group.skillIds.every(id))) throw Error("Invalid minion group.");
  if (!Array.isArray(profile.attacks) || !Array.isArray(profile.equipment) ||
      !production && !declassifyBase && (profile.nativeTalents?.length || profile.spellRecipes?.length)) throw Error("Unsupported Standard NPC Items.");
  const items = (noncombat ? [] : profile.attacks).map(row => {
    if (!id(row.id) || typeof row.name !== "string" || !row.name.trim() || row.itemType !== "weapon" ||
        row.execution !== "genesys-native-attack" || !id(row.skillId) || !ranges.has(row.range) ||
        !number(row.damage, 0, 100) || !number(row.criticalRating, 1, 10) ||
        !["natural", "equipment", "special"].includes(row.attackType) ||
        !["equipped", "stowed", "innate"].includes(row.equipmentState) ||
        !Array.isArray(row.qualities) || row.qualities.some(q => !id(q.id) || !number(q.rank, 0, 100))) {
      throw Error("Invalid Standard weapon projection.");
    }
    const fixed = row.damageModel === "fixed-total" && row.addCharacteristic === false && row.damageCharacteristic === null;
    const added = row.damageModel === "characteristic-plus-base" && row.addCharacteristic === true && characteristics.includes(row.damageCharacteristic);
    if (!fixed && !added) throw Error("Unsupported Standard weapon damage model.");
    const equipped = row.equipmentState !== "stowed";
    const name = declassifyBase ? neutralAttackNames.get(row.name) ?? row.name : row.name;
    return {handle: row.id, name, ...(name !== row.name && {sourceName:row.name}), type: "weapon", flags: {[SID]: {printedEquipment: equipped,
      ...(row.attackType !== "equipment" && {naturalWeapon: true})}}, system: {
      skillId: row.skillId, damage: row.damage, damageCharacteristic: fixed ? "none" : row.damageCharacteristic,
      critical: row.criticalRating, range: row.range, attackMode: row.meleeProfile ? "melee" : "ranged", equipped,
      ...(production && row.rangePolicy?.engagedAllowed === false && {engagedProfile:"heavy"}),
      qualities: row.qualities.map(({id: qualityId, rank}) => ({id:qualityId, rank}))
    }};
  });
  const armorSoak = profile.equipmentBonuses?.referenceDecomposition?.armorSoak;
  for (const row of declassifyBase || production ? [] : profile.equipment) {
    if (row.itemType !== "armor" || row.execution !== "reference-only-included-in-totals" || row.bonusesAlreadyIncluded !== true) {
      throw Error("Unsupported Standard equipment projection.");
    }
    if (!number(armorSoak, 0, 100)) continue;
    items.push({handle: row.id, name: row.name, type: "armor", flags: {[SID]: {printedEquipment: true}},
      system: {soak: armorSoak, defense: 0, equipped: row.equipmentState === "equipped"}});
  }
  return {name, type:documentType, ownership:{default:0}, items, system:{
    role, characteristics:Object.fromEntries(characteristics.map(key => [key, stats[key]])),
    skills:skills.map(({id: skill, rank, career}) => ({id:skill, rank, career})),
    wounds:{value:health.initialWounds, threshold:role === "minion" ? group.defaultSize * group.individualWoundThreshold : health.woundThreshold},
    strain:{value:health.initialStrain ?? 0, threshold:health.strainThreshold ?? 0},
    soak, defense:{melee:defense.melee, ranged:defense.ranged}, silhouette:profile.silhouette,
    adversaryRank:profile.adversary, extraActivations:profile.extraActivations,
    ...(role === "minion" && {minionGroup:{members:group.defaultSize, memberWoundThreshold:group.individualWoundThreshold,
      casualties:0, groupSkillIds:group.skillIds}})
  }};
}

export async function planRc14Actors(archive, reference, env, protectedProfiles = new Set()) {
  const {manifest, json} = archive, contract = manifest.standardPlayContract;
  const [bindings, preparations, media, attackBindings, sourceIdentity, starting, inventory, attackIndex, magicIndex, production] = await Promise.all([
    json(contract.bindingIndex), json(manifest.rc14ReleaseContract.privateIndexes["profile-preparation"]),
    json(contract.mediaBindingIndex), json(contract.itemBindingIndex), json(manifest.sourceIdentityIndex),
    json(manifest.rc14ReleaseContract.privateIndexes["starting-components"]), json(manifest.assetInventory),readRc14AttackActions(archive),
    readRc14Magic(archive, env.digest), readRc14Production(archive)
  ]);
  const preparationById = new Map(preparations.records.map(row => [row.profileId, row]));
  const mediaById = new Map(media.records.map(row => [row.id, row]));
  const legacyByHandle = new Map(attackBindings.records.map(row => [row.playItemId, row.sourceItemId]));
  const startingById = new Map(starting.records.map(row => [row.profileId, row]));
  const assets = new Map(inventory.assetFiles.map(row => [row.path, row]));
  const actors = [], issues = [], dispositions = [];
  let retired = 0;
  for (const row of bindings.records) {
    const preparation = preparationById.get(row.profileId);
    if (!preparation || preparation.baseBindingId !== row.id || preparation.sourceActorId !== row.sourceActorId ||
        preparation.baseProfilePath !== row.path) throw Error("A RC14 profile binding is inconsistent.");
    if (row.identityConflictQuarantine || preparation.disposition === "retired-reference-no-independent-actor") {
      retired++;
      continue;
    }
    const profile = await json(row.path);
    if (profile.id !== row.profileId || profile.profileMode !== row.profileMode) throw Error("A RC14 profile did not match its binding.");
    const actorId = await rc14ActorId(manifest.id, row.sourceActorId, env.digest);
    const mark = (await env.digest(encode([manifest.id, profile.id, "reference"]))).slice(0, 16);
    const sourceProtected = row.profileMode === "Protected" || Boolean(production && row.path.startsWith("private-profiles/"));
    const noncombat = preparation.disposition === "noncombat-reference-only";
    const coverage = production?.profiles.get(row.profileId);
    const productionMode = row.profileId === reference.profile.id ? "locked" : noncombat ? "noncombat" : row.profileMode;
    if (production && (!coverage || coverage.sourceActorId !== row.sourceActorId || coverage.path !== row.path ||
        coverage.mode !== productionMode || coverage.type !== profile.documentType || coverage.role !== profile.genesysRole)) {
      throw Error("The production coverage does not match the RC14 binding.");
    }
    const saved = env.get("Actor", actorId);
    const priorKey = saved?.getFlag(ID, "gapDocument")?.key;
    const correctLegacy = priorKey === JSON.stringify(actorKey(manifest.id, row.sourceActorId)) ||
      sourceProtected && priorKey === JSON.stringify([manifest.id, actorId, "protected-actor"]);
    if (saved && saved.getFlag(ID, "gapStandardReference") !== mark && !correctLegacy) {
      issues.push({name: profile.name, reason:"The existing Actor uses a different source. It was preserved."});
      continue;
    }
    const wasPlaceholder = saved?.getFlag(ID, "gapProtectedNpc") === true;
    const protectedActor = sourceProtected && protectedProfiles.has(row.profileId) && (!saved || wasPlaceholder);
    if (sourceProtected && protectedProfiles.has(row.profileId) && saved && !wasPlaceholder) {
      issues.push({name:profile.name, reason:"The Actor is already materialized as Standard. Its existing document and sharing history were preserved."});
    }
    const data = protectedActor ? {name:"Protected NPC",type:"npc",ownership:{default:0},items:[],system:{role:"rival"}} :
      row.profileId === reference.profile.id ? reference.actor : standardActorData(profile,{
        noncombat,declassifyBase:sourceProtected,production:Boolean(production)});
    if (production && !protectedActor && row.profileId !== reference.profile.id) {
      data.items.push(...rc14ProductionGear(production,profile,coverage));
    }
    const startingPlan = startingById.get(row.profileId);
    const approvedStart = !production && !protectedActor && startingPlan?.sourceActorId === row.sourceActorId &&
      startingPlan.ownerApproved === true && startingPlan.preserveWorldState === true &&
      startingPlan.equipmentProviders?.length === 0;
    let replacedUnarmed;
    if (approvedStart) {
      const {soak, defense} = startingPlan.new;
      if (!number(soak,0,100) || !number(defense?.melee,0,4) || !number(defense?.ranged,0,4)) throw Error("Invalid approved starting totals.");
      Object.assign(data.system, {soak, defense});
      if (startingPlan.unarmedFallback?.syntheticNativeUnarmedOnly && startingPlan.unarmedFallback.createItem === false) {
        replacedUnarmed = data.items.find(item => item.name === "Unarmed" && item.type === "weapon" && item.system.skillId === "brawl");
        if (replacedUnarmed) {
          data.items = data.items.filter(item => item !== replacedUnarmed);
          replacedUnarmed = {...replacedUnarmed,_id:(await env.digest(encode([actorId,replacedUnarmed.handle]))).slice(0,16)};
        }
      }
    }
    const evaluated = production ? profile.attacks.map(attack => ({
      sourceActionId:attack.id,profileId:row.profileId,sourceActorId:row.sourceActorId,name:attack.name,
      status:protectedActor || noncombat ? "manual" : "native",
      ...(protectedActor || noncombat ? {reason:"The profile is private or noncombat."} : {handle:attack.id})
    })) : reconcileRc14ProfileAttacks(row.sourceActorId,profile,data,saved,
      {privateSource:sourceProtected,protectedActor,noncombat},attackIndex);
    const items = await Promise.all(data.items.map(async ({handle,rangePolicy,sourceName,...item}) => ({
      ...item, _id:(await env.digest(encode([actorId,handle]))).slice(0,16),
      rangePolicy:rangePolicy ?? (item.system.engagedProfile === "heavy" ? {engagedAllowed:false} : undefined),
      flags:{...item.flags,[SID]:{printedEquipment:item.system.equipped !== false,...item.flags?.[SID]},
        ...(handle === formerPhaseClaws && {[ID]:{gapRc14StandardReady:true}})},
      legacySourceId:legacyByHandle.get(handle),handle,rangePolicy,sourceName
    })));
    const publicItems = items.map(({legacySourceId,handle,rangePolicy,sourceName,...item}) => item);
    const byHandle = new Map(items.map(item=>[item.handle,item._id]));
    for (const {handle,...row} of evaluated) dispositions.push({...row,actorId,
      ...(handle && {plannedItemId:byHandle.get(handle)})});
    const document = {...data, _id:actorId, items:publicItems,
      flags:{[ID]:{gapStandardReference:mark,gapRc14NpcPolicy:rc14OwnerNpcPolicy,
        ...(protectedActor && {gapProtectedNpc:true,gapRc14ProtectionSelected:true})}}};
    env.validateActor(document);
    const artwork = {};
    const sourcePath = sourceIdentity.records[row.sourceActorId];
    const source = /^actors\/[a-z\d_-]+\.json$/.test(sourcePath ?? "") ? await json(sourcePath) : null;
    if (!protectedActor && sourceProtected && source?.id === row.sourceActorId) {
      for (const [purpose,path] of [["portrait",source.portrait],["token",source.tokenImage]]) {
        if (assets.get(path)?.visibility !== "player-revealable") continue;
        if (!new RegExp("^assets/" + (purpose === "portrait" ? "portraits" : "tokens") + "/(?:[a-zA-Z0-9_-]+/)*[a-zA-Z0-9._-]+\\.(?:png|jpe?g|webp)$").test(path)) continue;
        artwork[purpose] = {sourcePath:path,sha256:await env.digest(await archive.read(path,8 * 1024 * 1024))};
      }
    }
    if (!sourceProtected) for (const purpose of ["portrait","token"]) {
      const mediaRow = mediaById.get(profile[purpose + "AssetId"]);
      if (mediaRow?.purpose !== purpose || mediaRow.grantOnlyWithProjectionOrReveal !== true ||
          mediaRow.visibility !== "gm-private" || !/^assets\/(?:portraits|tokens)\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9._-]+\.(?:png|jpe?g|webp)$/.test(mediaRow.sourcePath)) {
        throw Error("An approved Standard portrait or token binding is invalid.");
      }
      artwork[purpose] = mediaRow;
    }
    let folderPath = "NPC";
    if (!protectedActor) {
      const prefix = manifest.title + "/";
      const declared = source?.id === row.sourceActorId && source.folderPath?.startsWith(prefix)
        ? source.folderPath.slice(prefix.length) : "";
      const role = roleFolders[data.system.role];
      folderPath = knownFolders.has(declared) ? declared : data.type === "monster" ? "Monsters/" + role : role;
    }
    const gmName = (source?.id === row.sourceActorId && typeof source.name === "string" && source.name.trim()) ||
      (typeof profile.name === "string" ? profile.name.trim() : "");
    const magic = !protectedActor && !noncombat ? bindRc14Magic(magicIndex,profile,row.sourceActorId) : null;
    const productionChange = !protectedActor ? production?.changes.get(row.profileId) : undefined;
    actors.push({profileId:profile.id, sourceActorId:row.sourceActorId, profilePath:row.path, document, artwork, protectedActor, saved, items, folderPath, gmName, magic, productionChange,
      wasPlaceholder, approvedStart, replacedUnarmed});
  }
  const counted = new Set(dispositions.map(row=>row.sourceActionId));
  for (const row of attackIndex.rows) if (!counted.has(row.id)) dispositions.push({sourceActionId:row.id,
    profileId:row.profileId,sourceActorId:row.sourceActorId,name:row.name,status:"held",
    reason:"The bound profile is retired, quarantined or conflicts with an existing Actor identity."});
  return {actors, issues, retired, dispositions, production};
}

export async function collectRc14GmActorNames(archive, digest, getActor) {
  const {manifest, json} = archive;
  const [bindings, identity] = await Promise.all([
    json(manifest.standardPlayContract.bindingIndex), json(manifest.sourceIdentityIndex)
  ]);
  const names = await Promise.all(bindings.records.map(async binding => {
    if (binding.identityConflictQuarantine) return null;
    const actorId = await rc14ActorId(manifest.id, binding.sourceActorId, digest);
    if (!getActor(actorId)?.getFlag(ID, "gapStandardReference")) return null;
    const path = identity.records[binding.sourceActorId];
    if (!/^actors\/[a-z\d_-]+\.json$/.test(path ?? "")) return null;
    const source = await json(path);
    return source.id === binding.sourceActorId && typeof source.name === "string" && source.name.trim()
      ? [actorId, source.name.trim()] : null;
  }));
  return Object.fromEntries(names.filter(Boolean));
}

export async function installRc14Actors(plan, env, title) {
  if (!env.canWriteGapReference()) throw Error("The GM or Vault session changed.");
  const check = () => {if (!env.canWriteGapReference()) throw Error("The GM or Vault session changed.");};
  const root = await env.folder("Actor", title, null);
  const folders = new Map([["", root]]);
  for (const path of new Set(plan.actors.map(actor => actor.folderPath))) {
    let parent = root, key = "";
    for (const name of path.split("/")) {
      key = key ? key + "/" + name : name;
      check();
      if (!folders.has(key)) folders.set(key, await env.folder("Actor", name, parent));
      parent = folders.get(key);
    }
  }
  const report = {created:0, reused:0, upgraded:0, moved:0, items:0, protected:0, retired:plan.retired,
    issues:[...plan.issues], tokenArtwork:new Map(), artwork:[]};
  const pending = [], resolvedItems = new Map(), createdItems = new Set();
  const managedArtwork = new Map();
  for (const {saved,artwork,protectedActor} of plan.actors) {
    if (!saved || protectedActor || !env.isRc14ProjectedImage) continue;
    for (const [purpose,path] of [["portrait",saved.img],["token",saved.prototypeToken?.texture?.src]]) {
      if (!artwork[purpose] || !env.isRc14ProjectedImage(path)) continue;
      const key = purpose + ":" + path;
      const references = managedArtwork.get(key) ?? new Map();
      references.set(artwork[purpose].sha256,artwork[purpose]);
      managedArtwork.set(key,references);
    }
  }
  const spellOutcomes = new Map();
  function recordSpells(outcomes, actor) {
    const spells = actor.getFlag(SID,"spells26") ?? [];
    for (const row of outcomes) {
      spellOutcomes.set(row.id, ["blocked","manual-acid"].includes(row.status) || spells.some(spell => spell?.id === row.spellId)
        ? row : {...row,status:"blocked",reason:"The spell identity could not be verified after writing."});
    }
  }
  const localItem = (actor,item) => actor.items.get(item._id) ?? actor.items.find(current =>
    current.type === item.type && (item.legacySourceId && current.getFlag(ID,"gapAttackId") === item.legacySourceId ||
      (current.name === item.name || current.name === item.sourceName) &&
      (item.type === "armor" || current.system?.skillId === item.system.skillId)));
  async function flush() {
    if (!pending.length) return;
    check();
    const batch = pending.splice(0);
    if (env.createManyActors) {
      try { await env.createManyActors(batch.map(row => row.document)); }
      catch { check(); }
    }
    for (const row of batch) {
      try {
        check();
        const candidate = env.get("Actor", row.document._id) ?? await env.create("Actor", row.document);
        if (candidate?.getFlag(ID, "gapStandardReference") !== row.document.flags[ID].gapStandardReference) throw Error("Actor was not saved to its expected identity.");
        report.items += row.document.items.length;
        for (const item of row.document.items) if (candidate.items.get(item._id)) {
          resolvedItems.set(item._id,item._id); createdItems.add(item._id);
        }
        if (row.magic) recordSpells(row.magic,candidate);
        for (const [purpose,binding] of Object.entries(row.artwork)) {
          report.artwork.push({sourceActorId:row.sourceActorId,purpose,sourcePath:binding.sourcePath,
            sha256:binding.sha256,status:"created"});
        }
        report.created++;
        if (row.protectedActor) report.protected++;
      } catch (error) {
        check();
        report.issues.push({name:row.document.name, reason:error.message});
      }
    }
  }
  const placeholderFolder = folders.get("NPC");
  for (const [index,entry] of plan.actors.entries()) {
    check();
    const {document, artwork, saved} = entry;
    const folder = folders.get(entry.folderPath);
    env.progress?.("Installing NPCs " + (index + 1) + " / " + plan.actors.length);
    try {
      const current = {portrait:saved?.img, token:saved?.prototypeToken?.texture?.src};
      const selected = {portrait:isDefault(current.portrait), token:isDefault(current.token)};
      const previous = saved && !entry.protectedActor && env.previousRc14Artwork ?
        await env.previousRc14Artwork(entry.sourceActorId) : {};
      const repair = new Set();
      const matched = new Set();
      if (saved && !entry.protectedActor && artwork.token && env.renderLegacyRc14Artwork &&
          (["portrait","token"].some(purpose=>!selected[purpose] && env.isRc14ProjectedImage(current[purpose])))) {
        const old = await env.renderLegacyRc14Artwork({token:artwork.token}, {token:true});
        for (const purpose of ["portrait","token"]) {
          if (artwork[purpose] && !selected[purpose] && env.isRc14ProjectedImage(current[purpose])) {
            selected[purpose] = await env.matchesRc14ProjectedImage(current[purpose],old.token);
          }
        }
        if (artwork.portrait && !selected.portrait && current.portrait === current.token) {
          const projected = await env.prepareGapReferenceImages({token:artwork.token}, {token:true});
          selected.portrait = await env.matchesRc14ProjectedImage(current.portrait,projected.token);
        }
      }
      if (saved && !entry.protectedActor && env.previousRc14Artwork) {
        const comparison = Object.fromEntries(Object.keys(artwork).map(purpose => [purpose,
          Boolean(!selected[purpose] && previous[purpose] && previous[purpose].sha256 !== artwork[purpose].sha256 &&
            env.isRc14ProjectedImage(current[purpose]))]));
        if (Object.values(comparison).some(Boolean)) {
          const previousImages = await env.renderPreviousRc14Artwork(previous, comparison, true);
          for (const purpose of Object.keys(previousImages)) {
            selected[purpose] ||= await env.matchesRc14ProjectedImage(current[purpose], previousImages[purpose]);
          }
          if (comparison.token && !selected.token) {
            const previousToken = await env.renderPreviousRc14Artwork(previous, {token:true}, false);
            selected.token = await env.matchesRc14ProjectedImage(current.token, previousToken.token);
          }
          const confirm = Object.fromEntries(Object.keys(comparison).map(purpose=>[purpose,comparison[purpose]&&!selected[purpose]]));
          const incoming = await env.prepareGapReferenceImages(artwork,confirm);
          for (const [purpose,expected] of Object.entries(incoming)) {
            if (await env.matchesRc14ProjectedImage(current[purpose],expected)) matched.add(purpose);
          }
        }
      }
      if (saved && env.matchesRc14ProjectedImage) for (const [purpose, binding] of Object.entries(artwork)) {
        const shared = managedArtwork.get(purpose + ":" + current[purpose]);
        if (selected[purpose] || !shared || shared.size < 2) continue;
        const projected = await env.prepareGapReferenceImages({[purpose]:binding},{[purpose]:true});
        if (await env.matchesRc14ProjectedImage(current[purpose],projected[purpose])) {
          matched.add(purpose);
          continue;
        }
        for (const [sha, donor] of shared) {
          if (sha === binding.sha256) continue;
          const other = await env.prepareGapReferenceImages({[purpose]:donor},{[purpose]:true});
          if (!await env.matchesRc14ProjectedImage(current[purpose],other[purpose])) continue;
          selected[purpose] = true;
          repair.add(purpose);
          break;
        }
      }
      const config = await env.prepareGapReferenceImages(artwork, selected);
      if (saved && env.matchesRc14ProjectedImage) for (const purpose of Object.keys(config)) {
        if (env.isRc14ProjectedImage(current[purpose]) && await env.matchesRc14ProjectedImage(current[purpose],config[purpose])) {
          matched.add(purpose);
          delete config[purpose];
        }
      }
      if (saved && env.persistRc14ProjectedImage) for (const [purpose,image] of Object.entries(config)) {
        config[purpose] = await env.persistRc14ProjectedImage(purpose,image);
      }
      const recordArtwork = () => {
        for (const [purpose,binding] of Object.entries(artwork)) {
          const sourceChanged = previous[purpose] && previous[purpose].sha256 !== binding.sha256;
          report.artwork.push({sourceActorId:entry.sourceActorId,purpose,sourcePath:binding.sourcePath,sha256:binding.sha256,
            status:config[purpose] ? "updated" :
              matched.has(purpose) || !sourceChanged && env.isRc14ProjectedImage?.(current[purpose]) ? "retained" :
                sourceChanged ? "conflict" : "local",
            ...(repair.has(purpose) && {reason:"Shared import image matched the approved projection for a different source Actor."})});
        }
      };
      check();
      if (saved) {
        const upgrade = entry.wasPlaceholder && !entry.protectedActor;
        const move = saved.folder?.id !== folder &&
          (!saved.folder || saved.folder.id === root || upgrade && saved.folder.id === placeholderFolder);
        const changes = {...(config.portrait && {img:config.portrait}),
          ...(config.token && {"prototypeToken.texture.src":config.token}),
          ...(move && {folder})};
        if (!entry.protectedActor && saved.name === "Protected NPC") changes.name = document.name;
        if (!entry.protectedActor && saved.prototypeToken?.name === "Protected NPC") {
          changes["prototypeToken.name"] = changes.name ?? saved.name;
        }
        const stored = saved.getFlag(ID,"gapRc14NpcPolicy");
        if (upgrade) {
          const {wounds,strain,minionGroup,...mechanics} = document.system;
          Object.assign(changes,{
            ...Object.fromEntries(Object.entries(mechanics).map(([field,value]) => ["system."+field,value])),
            "system.wounds.threshold":wounds.threshold,
            "system.strain.threshold":strain.threshold,
            ...(minionGroup && {"system.minionGroup":{...minionGroup,casualties:saved.system.minionGroup?.casualties??0}}),
            ["flags."+ID+".gapProtectedNpc"]:false,
            ["flags."+ID+".gapRc14ProtectionSelected"]:false
          });
        }
        if ((upgrade || entry.approvedStart) && stored !== rc14OwnerNpcPolicy) {
          Object.assign(changes,{
            "system.soak":document.system.soak,
            "system.defense.melee":document.system.defense.melee,
            "system.defense.ranged":document.system.defense.ranged
          });
        }
        if (!upgrade && entry.productionChange) Object.assign(changes,rc14ProductionTotals(entry.productionChange,document,saved.system));
        if (stored !== rc14OwnerNpcPolicy) changes["flags."+ID+".gapRc14NpcPolicy"] = rc14OwnerNpcPolicy;
        if (saved.getFlag(ID,"gapStandardReference") !== document.flags[ID].gapStandardReference) {
          changes["flags."+ID+".gapStandardReference"] = document.flags[ID].gapStandardReference;
        }
        if (entry.protectedActor && !saved.getFlag(ID,"gapRc14ProtectionSelected")) changes["flags."+ID+".gapRc14ProtectionSelected"] = true;
        if (Object.keys(changes).length) await saved.update(changes);
        recordArtwork();
        if (config.token && current.token !== saved.prototypeToken?.texture?.src) {
          report.tokenArtwork.set(saved.id,{before:current.token,after:saved.prototypeToken.texture.src});
        }
        if (move) report.moved++;
        if (upgrade) {
          if (saved.getFlag(ID,"gapProtectedNpc") === true) throw Error("The existing Actor could not be upgraded.");
          report.upgraded++;
        }
        const missing = [];
        for (const item of entry.items) {
          const current = localItem(saved,item);
          if (!current) {missing.push(item); continue;}
          if (item.rangePolicy && current.system.engagedProfile !== "heavy") {
            check();
            await current.update({"system.engagedProfile":"heavy"});
          }
          if (plan.production) {
            const patch = rc14ProductionWeaponChanges(item,current);
            if (Object.keys(patch).length) {
              check();
              await current.update(patch,{genesysEquipment:true});
            }
          }
          if (item.sourceName) {
            const changes = {};
            if (current.name === item.sourceName) changes.name = item.name;
            // Only the old phase Item was stowed by Tome's QA.32 phase switch.
            if (item.handle === formerPhaseClaws &&
                current.id === item._id && !current.getFlag(ID,"gapRc14StandardReady")) {
              changes["flags."+ID+".gapRc14StandardReady"] = true;
              changes["system.equipped"] = true;
              changes["flags."+SID+".printedEquipment"] = true;
            }
            if (Object.keys(changes).length) {
              check();
              if (!await current.update(changes,{genesysEquipment:true})) throw Error("The Standard weapon could not be updated.");
            }
          }
          resolvedItems.set(item._id,current.id);
        }
        if (missing.length) {
          check();
          const created = await saved.createEmbeddedDocuments("Item", missing.map(({legacySourceId,handle,rangePolicy,sourceName,...item}) => item), {keepId:true});
          for (const item of created) {resolvedItems.set(item.id,item.id); createdItems.add(item.id);}
          report.items += missing.length;
        }
        const old = entry.replacedUnarmed;
        const existing = old && saved.items.get(old._id);
        if (existing && existing.name === old.name && existing.type === old.type &&
            ["skillId","damage","damageCharacteristic","critical","range","attackMode","equipped"]
              .every(key => existing.system[key] === old.system[key]) &&
            JSON.stringify(existing.system.qualities) === JSON.stringify(old.system.qualities) &&
            !existing.effects.size) {
          check();
          await saved.deleteEmbeddedDocuments("Item",[existing.id]);
        }
        if (entry.magic) {
          const magic = projectRc14Magic(entry.magic,document,saved,env.prepareMagic,env.nativeAcid);
          if (Object.keys(magic.changes).length) {
            check();
            await saved.update(magic.changes);
          }
          recordSpells(magic.outcomes,saved);
        }
        report.reused++;
        if (entry.protectedActor) report.protected++;
      } else {
        const fresh = {...document, folder, ...(config.portrait && {img:config.portrait}),
          ...(config.token && {prototypeToken:{texture:{src:config.token}}})};
        const magic = entry.magic ? projectRc14Magic(entry.magic,fresh,null,env.prepareMagic,env.nativeAcid) : null;
        if (magic) {
          applyRc14MagicToActor(fresh,magic.changes);
          env.validateActor(fresh);
        }
        check();
        pending.push({document:fresh, protectedActor:entry.protectedActor, magic:magic?.outcomes,
          sourceActorId:entry.sourceActorId,artwork});
        if (pending.length >= 8) await flush();
      }
    } catch (error) {
      check();
      report.issues.push({name:document.name, reason:error.message});
    }
  }
  await flush();
  report.magic = plan.actors.flatMap(({document,magic}) => (magic?.cards ?? []).map(({card,spell}) =>
    spellOutcomes.get(card.id) ?? {id:card.id, spellId:spell.id, actorId:document._id, status:"blocked",
      reason:"The Actor write did not complete."}));
  report.attackInventory = {policy:attackPolicy,records:plan.dispositions.map(({plannedItemId,...row})=>{
    if (!plannedItemId) return row;
    const itemId = resolvedItems.get(plannedItemId);
    if (!itemId) return {...row,status:"held",reason:"The planned Item identity could not be verified after writing."};
    return {...row,itemId,status:createdItems.has(itemId) ? "created" : "reused"};
  })};
  return report;
}
