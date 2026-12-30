import {isRc14StandardSpell} from "./gap-rc14-magic.mjs";

const classification = (status, reason, records) => records.map(({id}) => ({id, status, reason}));

const canonical = value => JSON.stringify(value, (key, node) =>
  node && typeof node === "object" && !Array.isArray(node)
    ? Object.fromEntries(Object.keys(node).sort().map(key => [key, node[key]])) : node);

function sourceGroups(model) {
  const {archive, rows, chapters} = model;
  const groups = new Map([...rows].map(([group, entries]) => [group, new Map(entries.map(({id,path,...row}) =>
    [id,path ? archive.checksum(path) : canonical(row)]))]));
  groups.set("Chapters", new Map(chapters.map(row=>[row.id,canonical(row)])));
  const assets = new Map();
  for (const {path,destination} of model.coverage.files) {
    if (path === "checksums.json") continue;
    const category = /\.(?:webp|png|jpe?g)$/i.test(path) ? "Image files" : "Archive files";
    if (!assets.has(category)) assets.set(category,new Map());
    const checksum = archive.checksum(path) ?? archive.sha256;
    assets.get(category).set(path,canonical({destination,checksum}));
  }
  for (const [category, entries] of assets) groups.set(category,entries);
  return groups;
}

export function reconcileAdventureSource(model, prior) {
  const next = sourceGroups(model);
  const previous = prior === model ? next : prior ? sourceGroups(prior) : new Map();
  const categories = [];
  for (const category of new Set([...next.keys(),...previous.keys()])) {
    const incoming = next.get(category) ?? new Map(), installed = previous.get(category) ?? new Map();
    const counts = {created:0,updated:0,unchanged:0,retired:0};
    const records = [];
    for (const [id, source] of incoming) {
      const status = !installed.has(id) ? "created" : installed.get(id) === source ? "unchanged" : "updated";
      counts[status]++;
      records.push({id,status});
    }
    for (const id of installed.keys()) if (!incoming.has(id)) {
      counts.retired++;
      records.push({id,status:"retired",reason:"The prior archive is retained. No world document was removed."});
    }
    categories.push({category,inPackage:incoming.size,...counts,records});
  }
  return {previousSha256:prior?.archive.sha256 ?? null,categories};
}

export function rc14CastingDisposition(card) {
  if (card.recipe?.manualEnergy === "acid" || card.disposition === "approved-design-manual-acid-precommit-only") return {
    status:"needs-genesys", reason:"The reviewed recipe requires an Acid check before committing the roll. Keep the written procedure until then."
  };
  if (isRc14StandardSpell(card)) return {
    status:"native-candidate", reason:"Tome installs the recipe in the Genesys spellbook after validation against the bound Actor."
  };
  if (card.disposition === "approved-design-protected-private-disabled-runtime-pending") return {
    status:"needs-genesys", reason:"The reviewed recipe needs a runtime-approved route that keeps the source recipe private."
  };
  return {status:"manual", reason:"The package holds this spell for the linked manual alternative or controlled summon procedure."};
}

export function inspectRc14Coverage({archive, rows, known, chapters, assets, locations, evidence, surfacedPaths}) {
  const {manifest, paths, checksumPaths} = archive;
  const declared = manifest.content;
  const signedEntries = new Set(checksumPaths);
  const archiveEntries = new Set(paths);
  const files = paths.map(path => ({
    path,
    integrity:path === "checksums.json" ? "checksum-register" : signedEntries.has(path) ? "registered" : "package-digest-only",
    destination:surfacedPaths.has(path) ? "tome" : "private-archive",
    ...(surfacedPaths.has(path) ? {} : {reason:"Preserved as a package dependency or source evidence. No standalone Tome or Foundry document was created for this file."})
  }));
  const entries = [
    ["chapters", "Tome", chapters.length],
    ["encounters", "Tome", rows.get("Encounters").length],
    ["indexedAreas", "Tome", rows.get("Areas").length],
    ["actors", "Profile bindings", rows.get("Profiles").length],
    ["privatePhaseProfiles", "Tome", rows.get("Profiles").reduce((total, row) => total + row.stages.length, 0)],
    ["gmMapReferenceSheets", "Tome", rows.get("GM maps").length],
    ["gmMapRoomLinks", "Tome", rows.get("GM maps").reduce((total, row) => total + row.raw.roomLinks.length, 0)],
    ["scenes", "Foundry", paths.filter(path => /^scenes\/.*\.json$/i.test(path)).length],
    ["locations", "Tome", locations],
    ["rules", "Tome", rows.get("Rules").length],
    ["items", "Tome", rows.get("Items").length],
    ["tables", "Tome", rows.get("Tables").length],
    ["quests", "Tome", rows.get("Quests").length],
    ["clues", "Tome", rows.get("Clues").length],
    ["handouts", "Tome", rows.get("Handouts").length],
    ["customTalents", "Tome", evidence.talentDefinitions],
    ["actorTalentAssignments", "Tome", known.get("effect-routes").records.length],
    ["rewards", "Tome", rows.get("Rewards").length],
    ["hazards", "Tome", known.get("hazards").records.length],
    ["npcRelationships", "Tome", rows.get("Relationships").length],
    ["allImageAssetsIndexed", "Asset index", assets.length],
    ["revealDefinitions", "Tome", rows.get("Reveal").length],
    ...(known.has("production-coverage")
      ? [["playAttackProjections", "Production profiles", known.get("production-coverage").records.reduce((n,row)=>n+row.attacks.length,0)],
        ["spellbookRecipes", "Production spellbook", known.get("production-spellbook").records.length]]
      : [["actorAttackItems", "Attack projections", evidence.attackBindings]]),
    ["characterProfiles", "Tome", evidence.characterProfiles],
    ["rc14ApprovedExactCastingCards", "GM staging", known.get("casting").records.filter(row => row.designApproved).length],
    ["rc14ManualMagicAlternatives", "Tome", known.get("manual-magic").records.filter(row => row.manualUseAllowed === true).length],
    ["rc14ControlledSummonRoutes", "Tome", known.get("controlled-summon-routes").records.length]
  ].map(([category, destination, found]) => ({category, destination, expected:declared[category], found}));
  const checks = entries.map(row => ({...row, matches:row.expected === row.found}));
  const casting = known.get("casting").records.map(card => ({id:card.id, profileId:card.profileId, actorSourceId:card.sourceActorId,
    sourceName:card.sourceName, ...(card.recipe?.manualEnergy && {manualEnergy:card.recipe.manualEnergy}), ...rc14CastingDisposition(card)}));
  const productionBook = known.get("production-spellbook");
  if (productionBook) {
    const audit = known.get("production-magic-audit").records;
    const byId = new Map(casting.map(row=>[row.id,row]));
    for (const spell of productionBook.records) byId.set(spell.id,{...byId.get(spell.id),id:spell.id,
      profileId:spell.profileId,sourceName:spell.recipe.name,status:"native-candidate"});
    for (const row of audit) if (!byId.has(row.id)) byId.set(row.id,{id:row.id,profileId:row.profileId,sourceName:row.name,
      status:row.route === "engine-limit" ? "needs-genesys" : "manual",reason:row.reason});
    casting.splice(0,casting.length,...byId.values());
  }
  const records = {
    casting,
    skillChanges:known.get("casting-skill-patches").records.map(row => ({id:row.id, profileId:row.profileId,
      skillId:row.actualStagingSkill?.id, reviewedRank:row.actualStagingSkill?.rank,
      status:row.profileMode === "Standard" ? "native-candidate" : "private",
      reason:"An existing positive rank is preserved."})),
    magicAlternatives:known.get("manual-magic").records.map(row => ({id:row.id, profileId:row.profileId,
      status:row.manualUseAllowed ? "manual" : "reference-only",
      reason:row.manualUseAllowed ? "Use the approved GM procedure." : "This alternative is retained as a reference without approval for use."})),
    itemDefinitions:classification("not-imported-as-item", "The source explicitly withholds native Item creation. The definition is available in Tome.", known.get("item-definitions").records),
    equipmentVariants:classification("manual", "Approved as a stock variant for GM awards. The package does not authorize automatic grants or native effects.", known.get("stock-variants").records),
    reveals:rows.get("Reveal").map(row => ({id:row.id, subjectId:row.raw.subjectId,
      status:row.projection ? "targeted-reveal" : "private",
      ...(row.projection ? {} : {reason:"The record has no supported, approved player text for this Reveal route."})})),
    talentAssignments:known.get("effect-routes").records.map(row => ({id:row.assignmentId, profileId:row.profileId,
      definitionId:row.definitionId, status:"manual", reason:row.finalReviewDisposition ?? row.disposition})),
    rewards:classification("manual", "The GM can reconcile or award the reward in Tome. Import does not distribute treasure.", known.get("reward-claim-ledger").records),
    summonRoutes:classification("manual", "Use the reviewed controlled summon procedure. No automatic creation or placement is approved.", known.get("controlled-summon-routes").records)
  };
  if (productionBook) {
    records.attackModes = known.get("production-modes").records.map(({id,profileId,linkedItemId,resourceRef})=>({
      id,profileId,linkedItemId,resourceRef,status:"manual",
      reason:"Use the conditional mode with its existing weapon or resource. No second weapon is granted."
    }));
    records.abilityProcedures = known.get("production-procedures").records.map(({id,profileId,kind})=>({
      id,profileId,kind,status:"private-reference"
    }));
    records.additionalProfiles = known.get("production-coverage").additionalProfiles.map(({profileId,mode})=>({
      id:profileId,mode,status:"private-reference",reason:"The profile is available to the GM separately from the active roster."
    }));
  }
  const issues = checks.filter(row => !row.matches).map(row =>
    `${row.category}: the manifest declares ${row.expected}, Tome found ${row.found} in the indicated destination.`);
  if (paths.length !== manifest.fileCount) issues.push("The archive entry count differs from the manifest.");
  if (files.some(file => file.integrity === "package-digest-only")) issues.push("Some files are absent from the checksum register.");
  const indexedAssetsMissing = assets.filter(({path}) => !archiveEntries.has(path)).map(({id, path}) => ({id, path}));
  if (indexedAssetsMissing.length) issues.push("Some asset-index paths are absent from the archive.");
  return {
    packId:manifest.id, version:manifest.packVersion, sha256:archive.sha256, fileCount:paths.length, expectedFiles:manifest.fileCount,
    registeredFiles:signedEntries.size, manifestCounts:declared, checks, files, records, indexedAssetsMissing, issues,
    mechanicsPending:records.casting.filter(row => row.status === "needs-genesys").length,
    scenes:{status:"not-supplied", reason:"The package contains GM-only reference maps. Foundry scenes and token placement require a separate approved Scene source or external map binding."}
  };
}

export function completeRc14Coverage(coverage, actorReport, vaultReport, actorPlan, getActor, referenceIssue) {
  const actors = actorPlan.actors.map(({sourceActorId, profileId, document, artwork}) => {
    const actor = getActor(document._id);
    const installed = actor?.getFlag("adventurers-tome", "gapStandardReference") ===
      document.flags["adventurers-tome"].gapStandardReference;
    return {sourceActorId, profileId, actorId:installed ? document._id : null,
      status:!installed ? "not-imported" : actor.getFlag("adventurers-tome", "gapProtectedNpc") === true ? "protected" : "native",
      portrait:installed && artwork.portrait ? actor.img || null : null,
      token:installed && artwork.token ? actor.prototypeToken?.texture?.src || null : null};
  });
  const spellResults = new Map((actorReport.magic ?? []).map(row => [row.id,row]));
  const byProfile = new Map(actors.map(row => [row.profileId,row]));
  const casting = coverage.records.casting?.map(row => {
    const acid = coverage.version === "0.9.9-rc14" && row.manualEnergy === "acid";
    if (row.status !== "native-candidate" && !acid) return row;
    if (byProfile.get(row.profileId)?.status === "protected") return {...row,status:"private",
      reason:"The GM kept this Actor protected. The recipe remains in the private archive."};
    const outcome = spellResults.get(row.id);
    if (outcome?.status === "manual-acid") return {...row,...outcome,status:"needs-genesys"};
    if (outcome && outcome.status !== "blocked") return {...row, ...outcome, status:"native", reason:undefined};
    return {...row,...outcome,status:"not-imported",reason:outcome?.reason ?? "No installed Actor matches this spell."};
  }) ?? [];
  const skillChanges = coverage.records.skillChanges?.map(row => {
    if (row.status !== "native-candidate") return row;
    const actorId = byProfile.get(row.profileId)?.actorId;
    const rank = actorId ? getActor(actorId)?.system?.skills?.find(skill => skill.id === row.skillId)?.rank : undefined;
    return {...row, rank, status:rank > 0 ? "native" : "not-imported",
      reason:rank > 0 ? row.reason : "The reviewed skill rank is absent from the installed Actor."};
  }) ?? [];
  const categories = [
    {label:"Actor artwork",records:actorReport.artwork ?? []},
    {label:"Private NPC notes",records:vaultReport.reconciliation ?? []}
  ].map(({label,records})=>({label,
    local:records.filter(row=>row.status==="local").length,
    conflicts:records.filter(row=>row.status==="conflict").length,
    updated:records.filter(row=>row.status==="updated").length,
    created:records.filter(row=>row.status==="created").length,
    retired:records.filter(row=>row.status==="retired").length}));
  return {
    ...coverage,
    native:{standardActors:actors.filter(row => row.status === "native").length, itemsAdded:actorReport.items,
      attacks:actorReport.attackInventory?.records.filter(row => ["created","reused"].includes(row.status)).length ?? 0,
      spells:casting.filter(row => row.status === "native").length},
    spellsNotImported:casting.filter(row => row.status === "not-imported").length,
    mechanicsPending:casting.filter(row => row.status === "needs-genesys").length,
    protectedActors:actorReport.protected, retiredProfiles:actorReport.retired,
    records:{...coverage.records, actors, casting, skillChanges, attacks:actorReport.attackInventory?.records ?? [],
      artwork:actorReport.artwork,characterNotes:vaultReport.reconciliation},
    privateVault:{actors:vaultReport.actors, notes:vaultReport.notes}, localReview:categories,
    issues:[...coverage.issues, ...actorReport.issues.map(row => `${row.name}: ${row.reason}`), ...vaultReport.issues,
      ...(referenceIssue ? [referenceIssue] : [])]
  };
}
