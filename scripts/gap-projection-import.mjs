import {gapTruebloodNote} from "./gap-trueblood.mjs";

const moduleId = "adventurers-tome";
const systemId = "genesys-vtt";
const text = value => typeof value === "string" && value.trim().length > 0;
const privateRecord = row => row?.visibility === "gm-private" && row.defaultVisible === false && row.revealPolicy === "never";
const integer = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const skillId = value => typeof value === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
const encode = value => new TextEncoder().encode(JSON.stringify(value));
const frozenReleases = new Map([
  ["0.9.8-rc14", [63_012_943, "aa80de51afb4c9b0efcc8709b656208846b44139d2e454a3e0312099eb3f431a"]],
  ["0.9.9-rc14", [63_419_636, "750b182d1905adc6475abcb3ad56b0bfeb86d96ba773cadb5d117c2736481eba"]],
  ["0.9.9-rc14-artqa.3", [91_961_692, "b40041c7ddb0ae863b7dba1d84805db38f06309c39620a2ca3d771f089acee00"]],
  ["0.9.9-rc14-artqa.4-img04-ws02-ws03", [161_580_399, "8e7d2c3f66fef7c2a461035e75f8edc895ff5c85feebf270dab80f1e5452b358"]]
]);
const archiveRevisions = ["0.9.9-rc14-artqa.3", "0.9.9-rc14-artqa.4-img04-ws02-ws03"];
export function earlierRc14ArchiveRevisions(revision) {
  const index = archiveRevisions.indexOf(revision);
  return index < 0 ? [] : [...archiveRevisions.slice(0,index).reverse(),undefined];
}
const defaultPortraits = new Set(["icons/svg/mystery-man.svg", "systems/genesys-vtt/assets/items/v1775/actor-human.svg"]);
const characteristicKeys = ["brawn", "agility", "intellect", "cunning", "willpower", "presence"];

function one(rows, match) {
  const found = Array.isArray(rows) ? rows.filter(match) : [];
  if (found.length !== 1) throw Error("RC14 reference record missing or ambiguous.");
  return found[0];
}

export function usesGapProjectionContract(manifest) {
  return Object.hasOwn(manifest, "standardPlayContract") || Object.hasOwn(manifest, "rc14ReleaseContract") ||
    (typeof manifest.contractVersion === "string" && /^2\.[123]\./.test(manifest.contractVersion)) ||
    (Array.isArray(manifest.requiresFeaturesForFullImport) && manifest.requiresFeaturesForFullImport.some(
      name => typeof name === "string" && /^(standard-play-profile-projection|rc1[34]-)/.test(name)));
}

export async function previewGapProjection(manifest, file, json, digest) {
  const preview = {id: manifest.id, title: manifest.title, version: manifest.packVersion,
    projected: true, projectionContract: manifest.contractVersion, referenceReady: false};
  if (manifest.contractVersion !== "2.3.0-rc14" || manifest.rc14ReleaseContract?.version !== "1.0-rc14" ||
      manifest.standardPlayContract?.version !== "2.1.0-rc12" || typeof digest !== "function") return {preview};
  const revisions = archiveRevisions.filter(revision=>revision.startsWith(manifest.packVersion + "-"));
  const release = [manifest.packVersion, ...revisions].find(version =>
    frozenReleases.get(version)?.[0] === file.size && frozenReleases.has(manifest.packVersion));
  if (!release || await digest(new Uint8Array(await file.arrayBuffer())) !== frozenReleases.get(release)[1]) {
    preview.archiveMismatch = true;
    return {preview};
  }
  if (release !== manifest.packVersion) preview.archiveRevision = release;
  preview.archiveSha256 = frozenReleases.get(release)[1];
  const contract = manifest.standardPlayContract;
  const [bindings, preparations, encounters, reveals] = await Promise.all([
    json(contract.bindingIndex), json(manifest.rc14ReleaseContract.privateIndexes["profile-preparation"]),
    json(contract.encounterPlanIndex), json(contract.revealIndex)
  ]);
  if (![bindings, preparations, encounters, reveals].every(privateRecord)) throw Error("RC14 indexes must stay private.");
  const binding = one(bindings.records, row => row.sourceActorId === contract.referenceActorId);
  const preparation = one(preparations.records, row => row.profileId === binding.profileId);
  const encounter = one(encounters.records, row => row.encounterId === contract.referenceEncounterId);
  const reveal = one(reveals.records, row => row.id === contract.referenceRevealId);
  const profile = await json(binding.path);
  if (![binding, preparation, encounter, reveal].every(privateRecord) ||
      binding.allowLegacyRawActorImport !== false || binding.profileMode !== "Standard" ||
      preparation.baseBindingId !== binding.id || preparation.sourceActorId !== binding.sourceActorId ||
      preparation.baseProfilePath !== binding.path || preparation.designStatus !== "locked-gm-approved" ||
      preparation.allowNativeMaterialization !== true || preparation.autoImport !== false ||
      encounter.gmPreparationV22?.approvalStatus !== "approved-Gute-reference-only" || encounter.noSourceSpawn !== true ||
      encounter.participants?.length !== 1 || encounter.participants[0].profileId !== profile.id ||
      profile.id !== binding.profileId || reveal.subjectId !== binding.sourceActorId || reveal.profileId !== binding.profileId ||
      reveal.recipientPolicy !== "explicit-selected-users" || reveal.defaultGrant !== false ||
      reveal.doNotRenameGlobalActorForTargetedReveal !== true) throw Error("RC14 reference preflight failed.");
  const actor = referenceActorData(profile);
  const media = await json(contract.mediaBindingIndex);
  if (!privateRecord(media)) throw Error("The RC14 artwork index must stay private.");
  const artwork = Object.fromEntries(["portrait", "token"].map(purpose => {
    const entry = one(media.records, row => row.id === profile[purpose + "AssetId"]);
    if (!privateRecord(entry) || entry.purpose !== purpose || entry.grantOnlyWithProjectionOrReveal !== true ||
        !/^assets\/(?:portraits|tokens)\/[a-zA-Z0-9._-]+\.(?:png|jpe?g|webp)$/.test(entry.sourcePath)) throw Error("Unexpected reference artwork.");
    return [purpose, entry];
  }));
  preview.referenceReady = true;
  preview.profileCount = bindings.records.length;
  preview.encounterCount = encounters.records.length;
  preview.protectionChoices = (await Promise.all(bindings.records.filter(row => (row.profileMode === "Protected" ||
    manifest.packVersion === "0.9.9-rc14" && row.path.startsWith("private-profiles/")) &&
    !row.identityConflictQuarantine && preparations.records.some(p => p.profileId === row.profileId &&
      p.disposition !== "retired-reference-no-independent-actor")).map(async row => {
    const data = await json(row.path);
    if (data.id !== row.profileId || !privateRecord(data) || !text(data.name)) throw Error("Invalid protected profile option.");
    const actorId = (await digest(encode([manifest.id,row.sourceActorId,"actor"]))).slice(0,16);
    return {id:row.profileId, actorId, name:data.name};
  }))).sort((a,b) => a.name.localeCompare(b.name));
  return {preview, reference: {binding, profile, encounter, reveal, actor, artwork},
    manifest};
}

function referenceActorData(profile) {
  const {name, documentType, genesysRole, characteristics, skills, health, soak, defense, silhouette, adversary,
    extraActivations, attacks, equipment, equipmentBonuses} = profile;
  const components = equipmentBonuses?.referenceDecomposition;
  if (profile.profileMode !== "Standard" || profile.visibility !== "player-public" || !text(name) ||
      documentType !== "npc" || genesysRole !== "nemesis" ||
      !characteristicKeys.every(key => integer(characteristics?.[key], 1, 6)) ||
      !Array.isArray(skills) || !skills.every(row => skillId(row.id) && integer(row.rank, 0, 5) && typeof row.career === "boolean") ||
      !integer(health?.woundThreshold, 1, 100) || !integer(health?.strainThreshold, 1, 100) ||
      !integer(health.initialWounds, 0, health.woundThreshold) || !integer(health.initialStrain, 0, health.strainThreshold) ||
      !integer(soak, 0, 100) || !integer(defense?.melee, 0, 4) || !integer(defense?.ranged, 0, 4) ||
      !integer(silhouette, 0, 10) || !integer(adversary, 0, 10) || !integer(extraActivations, 0, 10) ||
      !Array.isArray(attacks) || attacks.length !== 2 || equipment?.length !== 1 ||
      profile.nativeTalents?.length !== 0 || profile.spellRecipes?.length !== 0 ||
      profile.initialConditions?.length !== 0 || profile.initialCriticalInjuries?.length !== 0 ||
      equipmentBonuses.totalsAuthoritative !== true || !integer(components?.armorSoak, 0, 100) ||
      equipment[0].itemType !== "armor" || equipment[0].equipmentState !== "equipped" ||
      equipment[0].bonusesAlreadyIncluded !== true || !text(equipment[0].id) || !text(equipment[0].name) ||
      components.baseSoak + components.armorSoak !== soak) throw Error("Unsupported RC14 reference stat or equipment data.");
  const items = attacks.map(row => {
    if (!text(row.id) || !text(row.name) || row.itemType !== "weapon" || row.attackType !== "equipment" ||
        row.equipmentState !== "equipped" || row.range !== "engaged" || row.damageModel !== "fixed-total" ||
        row.addCharacteristic !== false || row.damageCharacteristic !== null || !skillId(row.skillId) ||
        !skills.some(skill => skill.id === row.skillId) || !integer(row.damage, 0, 100) ||
        !integer(row.criticalRating, 1, 10) || !Array.isArray(row.qualities) ||
        !row.qualities.every(quality => skillId(quality.id) && integer(quality.rank, 0, 100))) {
      throw Error("Unsupported RC14 reference attack.");
    }
    return {handle: row.id, name: row.name, type: "weapon", system: {
      skillId: row.skillId, damage: row.damage, damageCharacteristic: "none", critical: row.criticalRating,
      range: row.range, attackMode: "melee", equipped: true, qualities: row.qualities.map(({id, rank}) => ({id, rank}))
    }};
  });
  const armor = equipment[0];
  items.push({handle: armor.id, name: armor.name, type: "armor",
    system: {soak: components.armorSoak, defense: 0, equipped: true}});
  return {name, type: documentType, ownership: {default: 0}, items, system: {
    role: genesysRole, characteristics: Object.fromEntries(characteristicKeys.map(key => [key, characteristics[key]])),
    skills: skills.map(({id, rank, career}) => ({id, rank, career})),
    wounds: {value: health.initialWounds, threshold: health.woundThreshold},
    strain: {value: health.initialStrain, threshold: health.strainThreshold},
    soak, defense: {melee: defense.melee, ranged: defense.ranged}, silhouette, adversaryRank: adversary, extraActivations
  }};
}

export async function installGapReference(reference, packId, env) {
  if (!reference || !env.canWrite() || !env.canWriteGapReference?.()) {
    throw Error("The RC14 reference test requires the active GM, an unlocked Private Vault and Genesys NPC support.");
  }
  const {binding, profile, encounter, reveal} = reference;
  const handle = (await env.digest(encode([packId, binding.sourceActorId, "actor"]))).slice(0, 16);
  const phaseKey = (await env.digest(encode([packId, profile.id, "reference"]))).slice(0, 16);
  const items = await Promise.all(reference.actor.items.map(async ({handle: itemHandle, ...data}) => ({
    ...data, _id: (await env.digest(encode([handle, itemHandle]))).slice(0, 16),
    flags: {[systemId]: {printedEquipment: true}}
  })));
  const data = {...reference.actor, _id: handle, items,
    flags: {[moduleId]: {gapStandardReference: phaseKey}}};
  env.validateActor(data);
  const prior = env.get("Actor", handle);
  if (prior && prior.getFlag(moduleId, "gapStandardReference") !== phaseKey) {
    throw Error("An earlier Actor occupies the reference UUID. Use a fresh test world. Existing Actors are preserved.");
  }
  if (!env.canWrite() || !env.canWriteGapReference()) throw Error("GM access changed.");
  const portraitDefault = !prior?.img || defaultPortraits.has(prior.img);
  const tokenDefault = !prior?.prototypeToken?.texture?.src || defaultPortraits.has(prior.prototypeToken.texture.src);
  const artwork = await env.prepareGapReferenceImages?.(reference.artwork, {portrait: portraitDefault, token: tokenDefault}) ?? {};
  if (!env.canWrite() || !env.canWriteGapReference()) throw Error("GM access changed.");
  const artworkData = {...(artwork.portrait && {img: artwork.portrait}),
    ...(artwork.token && {"prototypeToken.texture.src": artwork.token})};
  const actor = prior ?? await env.create("Actor", {...data, ...(artwork.portrait && {img: artwork.portrait}),
    ...(artwork.token && {prototypeToken: {texture: {src: artwork.token}}})});
  if (prior && Object.keys(artworkData).length) await prior.update(artworkData);
  if (!actor || actor.getFlag(moduleId, "gapStandardReference") !== phaseKey) throw Error("Could not save the reference Actor.");
  const notes = [
    gapTruebloodNote(packId, binding, "reference", JSON.stringify({sourceActorId: binding.sourceActorId,
      profileId: profile.id, actorUuid: actor.uuid}), "RC14 reference identity"),
    gapTruebloodNote(packId, encounter, "reference", [
      ...encounter.gmPreparationV22.objectives, ...encounter.gmPreparationV22.sourceGuidance
    ].join("\n\n"), "RC14 practice encounter"),
    gapTruebloodNote(packId, reveal, "reference", [reveal.playerPayload.name, reveal.playerPayload.text].join("\n\n"),
      "RC14 introduction · GM review")
  ];
  if (!env.canWrite() || !env.canWriteGapReference()) throw Error("GM access changed. Reopen the reference import to resume.");
  await env.writeTrueblood([{document: actor, notes}]);
  return {id: actor.id, reused: Boolean(prior)};
}
