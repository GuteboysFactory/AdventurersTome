export async function readRc14Production(archive) {
  if (archive.manifest.packVersion !== "0.9.9-rc14") return null;
  const indexes = archive.manifest.rc14ReleaseContract.privateIndexes;
  const [coverage, equipment, procedures, modes, changes] = await Promise.all(
    ["production-coverage","production-equipment","production-procedures","production-modes","production-changes"].map(key => archive.json(indexes[key])));
  if (![coverage,equipment,procedures,modes,changes].every(row => row.visibility === "gm-private" && row.defaultVisible === false)) {
    throw Error("The RC14 production indexes must stay private.");
  }
  const profiles = new Map(coverage.records.map(row => [row.profileId,row]));
  if (profiles.size !== coverage.records.length) throw Error("Duplicate RC14 production profile.");
  const definitions = new Map(equipment.definitions.map(row => [row.id,row]));
  const assignments = groupProduction(equipment.assignments);
  return {profiles,definitions,assignments, changes:new Map(changes.records.map(row=>[row.profileId,row])),
    procedures:groupProduction(procedures.records), modes:groupProduction(modes.records)};
}

export function rc14ProductionTotals(previous, document, live) {
  if (!previous || !Array.isArray(previous.old) || !Array.isArray(previous.current)) return {};
  const [oldSoak,oldDefense] = previous.old;
  const [soak,defense] = previous.current;
  if (soak !== document.system.soak || defense?.melee !== document.system.defense.melee ||
      defense?.ranged !== document.system.defense.ranged) return {};
  const changes = {};
  if (live.soak === oldSoak && soak !== oldSoak) changes["system.soak"] = soak;
  for (const kind of ["melee","ranged"]) if (live.defense?.[kind] === oldDefense?.[kind] && defense[kind] !== oldDefense?.[kind]) {
    changes["system.defense."+kind] = defense[kind];
  }
  return changes;
}

// These are the changed native fields on the same weapon handles in the two pinned releases.
const legacyWeaponFields = new Map([
  ["rotl.play.12d9717d90c34a6e92494effc93ba376",{skillId:"melee-light"}],
  ["rotl.play.8407ae0232c74d8fb045830cb1e8faad",{skillId:"melee-light"}],
  ["rotl.play.343ede0967fd4dcc9d09b5e80e37734f",{skillId:"melee-light"}],
  ["rotl.play.6d9a7a487da7404a8c046534ae46ada8",{skillId:"melee-light"}],
  ["rotl.play.2c119b1271734eeb9969f7adfbc74dd2",{damage:11,damageCharacteristic:"none",critical:3,qualities:[]}]
]);

export function rc14ProductionWeaponChanges(item, live) {
  const baseline = legacyWeaponFields.get(item.handle);
  if (!baseline || live.id !== item._id || live.type !== "weapon") return {};
  const same = (left,right) => JSON.stringify(left) === JSON.stringify(right);
  // Damage and its characteristic are one rule. Keep the whole live recipe if any corrected field was edited.
  if (!Object.keys(baseline).every(key=>same(live.system[key],baseline[key]) || same(live.system[key],item.system[key]))) return {};
  return Object.fromEntries(Object.keys(baseline).filter(key=>!same(live.system[key],item.system[key]))
    .map(key=>["system."+key,item.system[key]]));
}

export function groupProduction(rows) {
  const grouped = new Map();
  for (const row of rows) {
    const list = grouped.get(row.profileId) ?? [];
    list.push(row);
    grouped.set(row.profileId,list);
  }
  return grouped;
}

export function rc14ProductionGear(index, profile, coverage) {
  const equipment = new Map(profile.equipment.map(row => [row.id,row]));
  const definitions = (index.assignments.get(profile.id) ?? []).map(row => index.definitions.get(row.definitionReviewId));
  return coverage.gear.map(row => {
    const source = equipment.get(row.id);
    const item = row.native;
    const catalogId = item?.flags?.["genesys-vtt"]?.contentId;
    const {soak,defense,equipped} = item?.system ?? {};
    if (source?.itemType !== "armor" || item?.type !== "armor" || typeof source.name !== "string" ||
        typeof equipped !== "boolean" || equipped !== (source.equipmentState === "equipped") ||
        !definitions.some(definition => definition?.type === "armor" && definition.catalogId === catalogId) ||
        ![soak,defense].every(value => Number.isInteger(value) && value >= 0 && value <= 4) ||
        coverage.bonusModel?.printedTotalsIncludeEquipment !== true || coverage.bonusModel.applyOnTop !== false) {
      throw Error("An RC14 equipment projection does not match the reviewed starting gear.");
    }
    return {handle:row.id,name:source.name,type:"armor",system:{soak,defense,equipped},
      flags:{"genesys-vtt":{contentId:catalogId,printedEquipment:equipped}}};
  });
}
