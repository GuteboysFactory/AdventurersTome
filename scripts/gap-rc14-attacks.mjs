const SYSTEM = "genesys-vtt";
const numericStatus = "offline-native-damage-pass-conditional";
const naturalEvidence = new Set(["direct","direct-campaign-stat-or-tactics","campaign-linked-bestiary-action-inventory"]);
const canonical = name => String(name ?? "").normalize("NFKC").toLowerCase().replace(/[^a-z0-9]/g,"");
const skills = new Set(["brawl","melee","melee-light","melee-heavy","ranged","ranged-light","ranged-heavy","gunnery"]);
const ranges = new Set(["engaged","short","medium","long","extreme"]);
const engaged = new Set(["auto","none","one-handed","two-handed","heavy"]);
const characteristics = new Set(["none","brawn","agility","intellect","cunning","willpower","presence"]);
const rangePolicy = Object.freeze({actor:"rotl.actor.adult-blue-dragon",action:"rotl.review.action.1b1da36bda606864cba6e568da23c72c"});
export const attackPolicy = "per-genesys-rc14-standard-attacks-v2";

export async function readRc14AttackActions(archive) {
  const index = await archive.json(archive.manifest.rc14ReleaseContract.privateIndexes["source-actions"]);
  if (archive.manifest.packVersion === "0.9.9-rc14") return {rows:[],grouped:new Map()};
  const rows = index.records.filter(row => row.status === numericStatus);
  if (rows.length !== 331 || new Set(rows.map(row => row.id)).size !== rows.length ||
    !rows.every(row => row.genesysReview02?.decision === "approved" && row.autoImport === false && row.executionApproved === false)) {
    throw Error("The frozen RC14 attack reconciliation input is invalid.");
  }
  const grouped = new Map();
  for (const row of rows) {
    const list = grouped.get(row.profileId) ?? [];
    list.push(row);
    grouped.set(row.profileId,list);
  }
  const breath = index.records.find(row => row.id === rangePolicy.action);
  if (breath?.sourceActorId !== rangePolicy.actor || breath.nativeSystemReviewOnly?.range !== "long") throw Error("Missing RC14 Lightning Breath range route.");
  return {rows,grouped,breath};
}

function nativeSystem(value) {
  const {skillId,attackMode,engagedProfile,damageCharacteristic,damage,critical,range,qualities} = value ?? {};
  if (!skills.has(skillId) || !["melee","ranged"].includes(attackMode) || !engaged.has(engagedProfile) ||
      !characteristics.has(damageCharacteristic) || !ranges.has(range) ||
      !Number.isInteger(damage) || damage < 0 || damage > 100 || !Number.isInteger(critical) || critical < 1 || critical > 10 ||
      !Array.isArray(qualities) || !qualities.every(q => /^[a-z\d][a-z\d-]*$/.test(q.id) && Number.isInteger(q.rank) && q.rank >= 0 && q.rank <= 100)) {
    throw Error("Invalid reviewed RC14 native attack fields.");
  }
  return {skillId,attackMode,engagedProfile,damageCharacteristic,damage,critical,range,
    qualities:qualities.map(({id,rank})=>({id,rank}))};
}

// The owner decision permits only established natural attacks to be added to Standard profiles.
// A numeric pass alone never supplies equipment or determines a private phase.
export function reconcileRc14ProfileAttacks(source, profile, data, saved, {privateSource, protectedActor, noncombat}, index) {
  const dispositions = [];
  const rows = index.grouped.get(profile.id) ?? [];
  const named = (items,row) => items.filter(item => item.type === "weapon" && canonical(item.name) === canonical(row.name));
  for (const row of rows) {
    if (row.sourceActorId !== source) throw Error("RC14 attack source belongs to a different Actor.");
    const outcome = (status,reason,reference={}) => dispositions.push({sourceActionId:row.id,profileId:row.profileId,
      sourceActorId:source,name:row.name,status,reason,...reference});
    const system = nativeSystem(row.nativeSystemReviewOnly);
    if (!protectedActor && row.sourceActionKind === "unarmed" && system.skillId === "brawl" &&
        system.damageCharacteristic === "brawn" && system.damage === 0 && system.critical === 5 &&
        system.range === "engaged" && system.qualities.length === 1 &&
        system.qualities[0].id === "knockdown" && system.qualities[0].rank === 1) {
      outcome("native-unarmed","Provided by Genesys without an embedded Item.");
      continue;
    }
    if (protectedActor) {
      outcome("manual","GM selected a technically private profile.");
      continue;
    }
    if (privateSource) {
      const base = data.items.filter(item => item.type === "weapon" &&
        canonical(item.sourceName ?? item.name) === canonical(row.name));
      if (base.length === 1) outcome("reused","Established attack on the imported base profile.",{handle:base[0].handle});
      else outcome("manual","The conditional variant is not bound to the current loadout.");
      continue;
    }
    if (noncombat) {
      outcome("held","The current source profile is noncombat.");
      continue;
    }
    const baseline = named(data.items,row);
    const world = named(saved?.items?.contents ?? [],row);
    const matches = world.filter(item => item.system.skillId === system.skillId);
    if (baseline.length > 1 || matches.length > 1 || (!baseline.length && world.length && !matches.length)) {
      outcome("held","Ambiguous or conflicting existing weapon identity.");
      continue;
    }
    if (baseline.length) {
      outcome("reused","Equivalent named attack in the current base loadout. Preserve approved base values.",{handle:baseline[0].handle});
      continue;
    }
    if (matches.length) {
      outcome("reused","Equivalent named and skilled weapon already on the Actor. Preserve Item and equipment state.",{itemId:matches[0].id});
      continue;
    }
    if (row.sourceActionKind !== "natural" || !naturalEvidence.has(row.sourceEvidence?.status) || row.sourceConflictReviewId) {
      outcome("manual",row.sourceActionKind === "natural"
        ? "The individual anatomy or source mapping is unresolved."
        : "The current loadout has no matching hand-held weapon.");
      continue;
    }
    data.items.push({handle:row.id,name:row.name,type:"weapon",system:{...system,equipped:true},
      flags:{[SYSTEM]:{naturalWeapon:true,printedEquipment:true}}});
    outcome("native","Established natural attack under the explicit owner policy.",{handle:row.id});
  }
  if (source === rangePolicy.actor && !protectedActor) {
    const breath = named(data.items,index.breath);
    if (breath.length !== 1 || breath[0].system.range !== "long") throw Error("The approved Lightning Breath does not match the baseline.");
    breath[0].system.engagedProfile = "heavy";
    breath[0].rangePolicy = true;
  }
  return dispositions;
}
