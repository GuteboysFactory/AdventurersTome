const classification = (status, reason, records) => records.map(({id}) => ({id, status, reason}));

export function rc14CastingDisposition(card) {
  if (card.disposition === "approved-design-manual-acid-precommit-only") return {
    status:"needs-genesys", reason:"The reviewed recipe requires an Acid check before committing the roll. Keep the written procedure until then."
  };
  if (card.disposition === "approved-design-standard-gm-staging-runtime-pending") return {
    status:"needs-genesys", reason:"The exact design is approved for GM staging. Executable presets require a runtime approval and enforcement of the source cadence."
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
    ["actorAttackItems", "Attack projections", evidence.attackBindings],
    ["characterProfiles", "Tome", evidence.characterProfiles],
    ["rc14ApprovedExactCastingCards", "GM staging", known.get("casting").records.filter(row => row.designApproved).length],
    ["rc14ManualMagicAlternatives", "Tome", known.get("manual-magic").records.filter(row => row.manualUseAllowed === true).length],
    ["rc14ControlledSummonRoutes", "Tome", known.get("controlled-summon-routes").records.length]
  ].map(([category, destination, found]) => ({category, destination, expected:declared[category], found}));
  const checks = entries.map(row => ({...row, matches:row.expected === row.found}));
  const records = {
    casting:known.get("casting").records.map(card => ({id:card.id, profileId:card.profileId, actorSourceId:card.sourceActorId,
      sourceName:card.sourceName, ...rc14CastingDisposition(card)})),
    skillChanges:classification("manual", "Approval is limited to staging on the verified source variant. Live skill ranks are preserved.", known.get("casting-skill-patches").records),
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
  const issues = checks.filter(row => !row.matches).map(row =>
    `${row.category}: the manifest declares ${row.expected}, Tome found ${row.found} in the indicated destination.`);
  if (paths.length !== manifest.fileCount) issues.push("The archive entry count differs from the manifest.");
  if (files.some(file => file.integrity === "package-digest-only")) issues.push("Some files are absent from the checksum register.");
  const indexedAssetsMissing = assets.filter(({path}) => !archiveEntries.has(path)).map(({id, path}) => ({id, path}));
  if (indexedAssetsMissing.length) issues.push("Some asset-index paths are absent from the archive.");
  return {
    packId:manifest.id, version:manifest.packVersion, fileCount:paths.length, expectedFiles:manifest.fileCount,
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
  return {
    ...coverage,
    native:{standardActors:actors.filter(row => row.status === "native").length, itemsAdded:actorReport.items,
      attacks:actorReport.attackInventory?.records.filter(row => ["created","reused"].includes(row.status)).length ?? 0},
    protectedActors:actorReport.protected, retiredProfiles:actorReport.retired,
    records:{...coverage.records, actors, attacks:actorReport.attackInventory?.records ?? []},
    privateVault:{actors:vaultReport.actors, notes:vaultReport.notes},
    issues:[...coverage.issues, ...actorReport.issues.map(row => `${row.name}: ${row.reason}`), ...vaultReport.issues,
      ...(referenceIssue ? [referenceIssue] : [])]
  };
}
