import {rc14ActorId} from "./gap-rc14-actors.mjs";
import {applyRc14ManualClaim, knownStock} from "./gap-rc14-claims.mjs";
import {previewGap, getGapAdventureSource} from "./gap-preview.mjs";
import {rc14ArchiveAccess, rc14Archives, rc14ActiveArchives, loadRc14Archive} from "./gap-rc14-archive.mjs";
import {inspectRc14Coverage, rc14CastingDisposition} from "./gap-rc14-coverage.mjs";
import {groupProduction} from "./gap-rc14-production.mjs";
import {rc14ImagePath,rc14ProjectionBinding,readRc14Image} from "./gap-rc14-artwork.mjs";

const ID = "adventurers-tome";
const api = () => game.modules.get(ID).api;
const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const cache = new Map(), openWindows = new Set();
const profileSources = new Map();
const privateMapMaxBytes = 16 * 1024 * 1024;
const privateArt = new Map();
const artworkWindows = new Set();
let artGeneration = 0;
const by = (rows, key) => new Map(rows.map(row => [row[key], row]));
const content = row => JSON.stringify(row, null, 2);
const groups = ["Encounters", "Areas", "Profiles", "GM maps", "Rewards", "Reveal", "Chapter plans", "Quests", "Objectives",
  "Clues", "Handouts", "Journals", "Locations", "Relationships", "Items", "Talents", "Tables", "Rules",
  "Adventure content", "Magic and summons", "Manual rules", "Additional profiles", "Private indexes"];
const archiveGroups = {
  items:"Items", talents:"Talents", quests:"Quests", clues:"Clues", handouts:"Handouts",
  locations:"Locations", rules:"Rules", tables:"Tables", chapters:"Chapter plans"
};
const refId = reference => typeof reference === "string" ? reference : reference?.id ?? reference?.sourceId;

function assertPrivate() {
  if (!rc14ArchiveAccess()) throw Error("Unlock Private Vault to open this adventure.");
}

export function rc14RevealText(candidate, source) {
  if (candidate.defaultGrant !== false || candidate.recipientPolicy !== "explicit-selected-users") return null;
  const {subjectType, subjectId, payloadSource} = candidate;
  let payload = candidate.playerPayload;
  if (subjectType === "handout" || subjectType === "known-information") {
    if (source?.id !== subjectId || payloadSource?.recordId !== subjectId ||
        !["player-revealable", "gm-private"].includes(source.visibility) || source.defaultVisible !== false ||
        !payloadSource.allowlist?.includes("playerPayload.title") || !payloadSource.allowlist?.includes("playerPayload.text")) return null;
    if (subjectType === "handout" && (source.recordKind !== "handout" || source.visibility !== "player-revealable")) return null;
    if (subjectType === "known-information" && !source.entryPath?.startsWith("character-profiles/reveal/")) return null;
    payload = source.playerPayload;
  } else if (subjectType !== "actor-identity") return null;
  const title = payload?.title ?? (subjectType === "actor-identity" ? payload?.name : undefined);
  if (typeof title !== "string" || !title.trim() || typeof payload?.text !== "string" || !payload.text.trim() ||
      (Array.isArray(payload.images) && payload.images.length)) return null;
  return {title, text:payload.text};
}

async function indexedFiles(archive, pattern) {
  const result = [];
  for (const path of archive.paths.filter(path => pattern.test(path))) {
    const data = await archive.json(path);
    for (const row of Array.isArray(data) ? data : Array.isArray(data.records) ? data.records : [data]) {
      if (row?.id) result.push({...row, entryPath: path});
    }
  }
  return result;
}

export async function inspectRc14(archive) {
  const {manifest, json, paths} = archive;
  const release = manifest.rc14ReleaseContract, play = manifest.standardPlayContract;
  const indexPaths = Object.entries(release.privateIndexes);
  const production = manifest.packVersion === "0.9.9-rc14";
  const indexCount = production ? 58 : 51;
  const required = production ? ["standard-play-profile-projection-v2.1", "rc14-stable-claim-ledger-v1"] :
    ["rc14-frozen-private-production-v1", "rc14-stable-claim-ledger-v1", "rc14-manual-route-and-protected-materialization-v1"];
  if (indexPaths.length !== indexCount || new Set(indexPaths.map(([,path]) => path)).size !== indexCount ||
      !release.requirePreflightBeforeWorldWrite || release.legacyRawActorImportAllowed !== false ||
      !Array.isArray(manifest.requiresFeaturesForFullImport) ||
      !required.every(name => manifest.requiresFeaturesForFullImport.includes(name))) throw Error("Unsupported RC14 release manifest.");
  const found = new Set(paths);
  const known = new Map();
  for (const [name, path] of indexPaths) {
    if (!found.has(path)) throw Error("An RC14 private index is missing.");
    known.set(name, await json(path));
  }
  const pick = name => known.get(name).records;
  const [campaign, profiles, maps, assets, reveals, profileFiles, encounters, areas, extras, changes,
    relationships, talentIndex, media, attackBindings, characterIndex] = await Promise.all([
    json(manifest.entry), json(play.bindingIndex), json(release.gmMapJournalIndex), json(manifest.assetInventory),
    json(play.revealIndex), indexedFiles(archive, /^(?:private-profiles|play-profiles)\/.*\.json$/),
    indexedFiles(archive, /^encounters\/.*\.json$/), indexedFiles(archive, /^areas\/.*\.json$/),
    indexedFiles(archive, /^(?:quests|clues|handouts|actors|items|locations|talents|rules|tables|chapters|character-profiles)\/.*\.json$/),
    json(manifest.sourceChangesIndex), json(manifest.relationshipIndex), json(manifest.talentIndex),
    json(play.mediaBindingIndex), json(play.itemBindingIndex), json(manifest.characterProfileContract.index)
  ]);
  if (!found.has(changes.previousSourceChangesIndex) || !changes.preserveWorldState ||
      !changes.preserveFoundryUUIDs || !changes.preserveClaimReceipts || !changes.preserveRevealState) {
    throw Error("RC14 source changes lack state preservation.");
  }
  await json(changes.previousSourceChangesIndex);
  const chapters = campaign.chapters;
  const areaById = by(areas, "id"), assetById = by(assets.assetFiles, "id"), knownProfiles = by(profileFiles, "id");
  const encounterById = by(encounters, "id"), preparations = by(pick("encounter-preparation"), "sourceEncounterId");
  const aliases = by(pick("encounter-aliases"), "aliasEncounterId"), canonical = by(pick("canonical-encounters"), "canonicalEncounterId");
  const profilePreparation = by(pick("profile-preparation"), "profileId");
  const productionCoverage = known.get("production-coverage");
  const indexesByPath = new Map(indexPaths.map(([key,path])=>[path,known.get(key)]));
  const variantsByActor = new Map();
  const extraProfiles = [];
  for (const variant of productionCoverage?.additionalProfiles ?? []) {
    const data = indexesByPath.get(variant.path)?.records?.find(row=>row.id === variant.profileId) ??
      knownProfiles.get(variant.profileId);
    if (!data || !found.has(variant.path) || data.entryPath && data.entryPath !== variant.path || data.visibility !== "gm-private") {
      throw Error("A production variant is missing or is not private.");
    }
    const entry = {id:variant.profileId,name:data.name ?? data.stageSource?.title ?? variant.mode,raw:data,
      sourceActorId:variant.sourceActorId,artworkIds:{portrait:variant.portrait,token:variant.token}};
    extraProfiles.push(entry);
    const list = variantsByActor.get(variant.sourceActorId) ?? [];
    list.push(entry);
    variantsByActor.set(variant.sourceActorId,list);
  }
  const modeByProfile = groupProduction(known.get("production-modes")?.records ?? []);
  const procedureByProfile = groupProduction(known.get("production-procedures")?.records ?? []);
  const profileActions = new Map();
  for (const action of pick("source-actions")) {
    const list = profileActions.get(action.profileId) ?? [];
    list.push(action);
    profileActions.set(action.profileId,list);
  }
  const areaPreparation = by(pick("area-preparation"), "sourceAreaId");
  const rewards = pick("reward-claim-ledger");
  if (new Set(rewards.map(row => row.stableClaimKey)).size !== rewards.length ||
      rewards.some(row => row.stableClaimKey !== row.sourceRewardId || row.autoGrant !== false)) {
    throw Error("RC14 reward claim keys or policies are invalid.");
  }
  for (const map of maps.records) {
    const asset = assetById.get(map.assetId);
    if (!asset || asset.visibility !== "gm-private" || !/^private-media\/gm-maps\//.test(asset.path) ||
        !found.has(asset.path) || map.allowSceneImport !== false || map.allowReveal !== false ||
        map.roomLinks.some(link => !areaById.has(link.areaId))) throw Error("An RC14 GM map or area link is invalid.");
  }
  for (const alias of aliases.values()) {
    if (alias.canonicalEncounterId && !encounterById.has(alias.canonicalEncounterId)) throw Error("An RC14 encounter alias has no destination.");
  }
  const rows = new Map(groups.map(key => [key, []]));
  for (const row of extraProfiles) rows.get("Additional profiles").push({...row,group:"Additional profiles"});
  const surfacedPaths = new Set([manifest.entry, play.bindingIndex, release.gmMapJournalIndex,
    play.revealIndex, manifest.relationshipIndex, manifest.sourceChangesIndex, ...indexPaths.map(([,path]) => path)]);
  function add(group, row) { rows.get(group).push({...row, group}); }
  const names = by(chapters, "id");
  const assignments = new Map();
  for (const row of extras.filter(row => row.recordKind === "actor-talent-assignment")) {
    if (!assignments.has(row.actorId)) assignments.set(row.actorId, []);
    assignments.get(row.actorId).push(row);
  }
  const contentById = by(extras, "id");
  for (const row of encounters) {
    const alias = aliases.get(row.id);
    add("Encounters", {id: row.id, name: row.name, chapter: names.get(row.chapterId)?.title, alias, raw: row,
      extra: preparations.get(row.id), canonical: canonical.get(row.id)});
    surfacedPaths.add(row.entryPath);
  }
  for (const row of areas) add("Areas", {id: row.id, name: row.name, chapter: names.get(row.chapterId)?.title,
    raw: row, extra: areaPreparation.get(row.id)});
  for (const row of profiles.records) {
    const profile = knownProfiles.get(row.profileId), preparation = profilePreparation.get(row.profileId);
    if (!profile || !preparation || !found.has(row.path)) throw Error("An RC14 profile binding has no preparation.");
    const stages = (row.stageProfileIds ?? []).map(id => {
      const stage = knownProfiles.get(id);
      if (stage?.recordKind !== "private-staged-play-profile" || stage.visibility !== "gm-private" ||
          stage.actorId !== row.sourceActorId || stage.baseProfileId !== row.profileId || stage.automatic !== false ||
          stage.retainWorldState !== true) throw Error("An RC14 stage is missing or bound to another profile.");
      return stage;
    });
    const sourceName = contentById.get(row.sourceActorId)?.name;
    add("Profiles", {id: row.profileId, name: sourceName ?? profile.name ?? profile.title ?? "Private NPC",
      chapter: row.profileMode, raw: profile, extra: preparation, sourceActorId: row.sourceActorId, actions:profileActions.get(row.profileId) ?? [],
      stages,modes:modeByProfile.get(profile.id) ?? [],procedures:procedureByProfile.get(profile.id) ?? [],
      variants:(variantsByActor.get(row.sourceActorId) ?? []).filter(variant=>!stages.some(stage=>stage.id===variant.id)),
      talents: (assignments.get(row.sourceActorId) ?? []).map(assignment => ({id:assignment.talentId,
        name:contentById.get(assignment.talentId)?.name ?? contentById.get(assignment.talentId)?.title ?? assignment.talentId,
        rank:assignment.rank}))});
    surfacedPaths.add(profile.entryPath);
    for (const stage of stages) surfacedPaths.add(stage.entryPath);
  }
  for (const row of maps.records) add("GM maps", {id: row.id, name: row.title, raw: row, media: assetById.get(row.assetId)});
  for (const row of rewards) add("Rewards", {id: row.id, name: row.originalClaimPlan?.title ?? areaById.get(row.sourceAreaId)?.name
    ?? "Reward reference", raw: row, areaId: row.sourceAreaId});
  const revealBySubject = new Map();
  for (const row of reveals.records) {
    const projection = rc14RevealText(row, contentById.get(row.subjectId));
    add("Reveal", {id:row.id, name:projection?.title ?? "Reveal reference", raw:row, projection});
    revealBySubject.set(row.subjectId,row.id);
  }
  const chapterPreparations = by(pick("chapter-preparation"), "chapterId");
  for (const row of extras) {
    const root = row.entryPath.split("/")[0];
    add(row.entryPath === "quests/objectives.json" ? "Objectives" : archiveGroups[root] ?? "Adventure content",
      {id:row.id, name:row.name ?? row.title ?? row.playerTitle ?? row.id,
        chapter:names.get(row.chapterId)?.title ?? root, raw:row, extra:root === "chapters" ? chapterPreparations.get(row.id) : undefined});
    surfacedPaths.add(row.entryPath);
  }
  for (const row of relationships.records) add("Relationships", {id:row.id,
    name:[contentById.get(row.fromActorId)?.name, contentById.get(row.toActorId)?.name].filter(Boolean).join(" → ") || row.id, raw:row});
  for (const row of areas) surfacedPaths.add(row.entryPath);
  for (const row of maps.records) surfacedPaths.add(assetById.get(row.assetId).path);
  for (const path of paths.filter(path => /^(?:(?:journals|docs)\/.*|README)\.md$/.test(path))) {
    add(path.startsWith("journals/") ? "Journals" : "Adventure content",
      {id:path, name:path.split("/").at(-1).replace(/\.md$/, "").replaceAll("-", " "), path});
    surfacedPaths.add(path);
  }
  for (const label of ["casting", "manual-magic", "controlled-summon-routes"]) {
    for (const row of pick(label)) add("Magic and summons", {id: row.id, name: row.sourceName ?? row.name ?? row.title ?? row.spellName ?? row.id,
      sourceIndex:label, chapter:label.replaceAll("-", " "), raw:row});
  }
  const productionSpells = known.get("production-spellbook")?.records ?? [];
  const existingMagic = new Set(rows.get("Magic and summons").map(row=>row.id));
  for (const row of productionSpells) if (!existingMagic.has(row.id)) {
    add("Magic and summons", {id:row.id,name:row.recipe.name,sourceIndex:"production-spellbook",chapter:"Genesys spellbook",raw:row});
  }
  const publishedSpellIds = new Set(productionSpells.map(row=>row.id));
  for (const label of ["manual-damage-rules", "creature-manual-procedures", "item-use", "hazards"]) {
    for (const row of pick(label)) add("Manual rules", {id: row.id, name: row.name ?? row.title ?? row.id,
      chapter: label.replaceAll("-", " "), raw: row});
  }
  for (const [label, raw] of known) add("Private indexes", {id: label, name: label.replaceAll("-", " "), raw});
  add("Private indexes", {id: changes.id, name: "Source changes", raw: changes});
  const coverage = inspectRc14Coverage({archive, rows, known, chapters, assets:assets.assetFiles, surfacedPaths,
    locations:extras.filter(({entryPath,recordKind}) => entryPath.startsWith("locations/") && recordKind !== "location-index").length,
    evidence:{talentDefinitions:talentIndex.definitions.length, attackBindings:attackBindings.records.length,
      characterProfiles:characterIndex.profiles.length}});
  const lookups = new Map([...rows].map(([group, entries]) => [group, by(entries, "id")]));
  const profilesByActor = by(rows.get("Profiles"), "sourceActorId");
  const storyByEncounter = new Map();
  for (const group of ["Quests", "Objectives", "Clues", "Handouts"]) for (const row of rows.get(group)) {
    for (const id of row.raw.encounterIds ?? []) {
      const links = storyByEncounter.get(id) ?? [];
      links.push(row);
      storyByEncounter.set(id, links);
    }
  }
  const magicByProfile = new Map();
  for (const row of rows.get("Magic and summons")) {
    const links = magicByProfile.get(row.raw.profileId) ?? [];
    links.push(row);
    magicByProfile.set(row.raw.profileId, links);
  }
  return {archive, chapters, rows, lookups, profilesByActor, storyByEncounter, magicByProfile, revealBySubject, coverage,publishedSpellIds,
    inventory:assets,media:by(media.records,"id"),
    encounterCount:encounters.length, areaCount:areas.length, mapCount:maps.records.length,
    profileCount:profiles.records.length, rewardCount:rewards.length};
}

export function rememberRc14(id, model) {
  assertPrivate();
  cache.clear();
  cache.set(id, model);
  profileSources.delete(id);
}

async function findRc14ArtworkSource(actorId, protectedOnly = false) {
  assertPrivate();
  const digest = AdventurersTomeMigrationCore.digest;
  for (const entry of rc14ActiveArchives().reverse()) {
    let task = profileSources.get(entry.id);
    if (!task) {
      task = (async () => {
        const cached = cache.get(entry.id);
        const archive = cached?.archive ?? getGapAdventureSource(await previewGap(await loadRc14Archive(entry.id),
          {systemId:game.system.id, digest})).archive;
        const [bindings, identity, inventory, media] = await Promise.all([
          archive.json(archive.manifest.standardPlayContract.bindingIndex),
          archive.json(archive.manifest.sourceIdentityIndex),
          archive.json(archive.manifest.assetInventory),
          archive.json(archive.manifest.standardPlayContract.mediaBindingIndex)
        ]);
        const lookup = new Map();
        for (const row of bindings.records) {
          if (row.identityConflictQuarantine) continue;
          lookup.set(await rc14ActorId(entry.packId, row.sourceActorId, digest), row);
        }
        assertPrivate();
        return {archive, lookup, identity, inventory, media:by(media.records,"id")};
      })();
      profileSources.set(entry.id, task);
      void task.catch(() => {if (profileSources.get(entry.id) === task) profileSources.delete(entry.id);});
    }
    const {archive, lookup, identity, inventory, media} = await task;
    assertPrivate();
    const binding = lookup.get(actorId);
    if (!binding) continue;
    if (protectedOnly && binding.profileMode !== "Protected" && !binding.path.startsWith("private-profiles/")) continue;
    const sourcePath = identity.records[binding.sourceActorId];
    const source = /^actors\/[a-z\d_-]+\.json$/.test(sourcePath ?? "") ? await archive.json(sourcePath) : null;
    assertPrivate();
    if (source?.id === binding.sourceActorId) {
      const profile = await archive.json(binding.path);
      assertPrivate();
      if (profile.id !== binding.profileId) throw Error("The artwork profile does not match its binding.");
      return {archive,binding,source,sourceActorId:source.id,inventory,media,profile};
    }
  }
  return null;
}

async function sourceArtwork({archive, source, sourceActorId, inventory, media, profile, artworkIds}, purpose) {
  assertPrivate();
  const full = purpose === "full" && inventory.assetFiles.filter(row=>row.role==="full-artwork" &&
    row.path.startsWith("private-media/full-art/") && !/-reference(?:-|\.)/.test(row.path) &&
    row.visibility==="gm-private" && row.defaultVisible===false && row.revealPolicy==="never" &&
    row.assetAccess==="authorized-only-no-raw-client-url" && row.storageIntent==="tome-private-vault" &&
    row.linkedActorIds?.length===1 && row.linkedActorIds[0]===sourceActorId);
  const role = purpose === "full" ? "portrait" : purpose;
  const binding = media.get(artworkIds?.[role] ?? profile?.[role + "AssetId"]);
  const bound = rc14ProjectionBinding(binding,role);
  const linked = inventory.assetFiles.filter(row=>row.role === role && row.linkedActorIds?.includes(sourceActorId));
  const file = full?.length === 1 ? full[0].path : bound ? binding.sourcePath :
    source?.[role === "token" ? "tokenImage" : "portrait"] ?? (linked.length === 1 ? linked[0].path : null);
  const actualRole = full?.length === 1 ? "full" : role;
  if (!rc14ImagePath(file,actualRole) || !archive.paths.includes(file)) return null;
  const image = await readRc14Image(archive,file,actualRole,bound && actualRole !== "full" ? binding.sha256 : undefined);
  assertPrivate();
  return image;
}

export async function loadRc14GmProfile(actorId) {
  const entry = await findRc14ArtworkSource(actorId, true);
  if (!entry) return null;
  const profile = await entry.archive.json(entry.binding.path);
  if (profile.id !== entry.binding.profileId || profile.visibility !== "gm-private") throw Error("The protected profile did not match its source.");
  assertPrivate();
  return {profile, image:await sourceArtwork(entry, "portrait")};
}

export async function rc14GmArtworkUrl(actorId, purpose = "portrait") {
  assertPrivate();
  return privateArtworkUrl(actorId,purpose,()=>findRc14ArtworkSource(actorId));
}

export async function rc14VariantArtworkUrl(model,row,purpose) {
  assertPrivate();
  if (model.lookups.get("Additional profiles").get(row.id) !== row) return null;
  return privateArtworkUrl(model.archive.sha256 + ":" + row.id,purpose,()=>({
    archive:model.archive,inventory:model.inventory,media:model.media,sourceActorId:row.sourceActorId,artworkIds:row.artworkIds
  }));
}

async function privateArtworkUrl(identity,purpose,resolveSource) {
  const key = identity + ":" + purpose;
  let task = privateArt.get(key);
  if (!task) {
    const generation = artGeneration;
    task = (async () => {
      const source = await resolveSource();
      const image = source && await sourceArtwork(source, purpose);
      if (!image || generation !== artGeneration || !rc14ArchiveAccess()) return null;
      return URL.createObjectURL(image);
    })();
    privateArt.set(key, task);
    void task.catch(() => { if (privateArt.get(key) === task) privateArt.delete(key); });
  }
  return task;
}

export async function openRc14FullArtwork(actorId, title) {
  return showRc14FullArtwork(await rc14GmArtworkUrl(actorId,"full"),title);
}

async function showRc14FullArtwork(src,title) {
  if (!src || !rc14ArchiveAccess()) return false;
  const width = Math.min(720,window.innerWidth - 32);
  const height = Math.min(780,window.innerHeight - 48);
  const viewer = new foundry.applications.api.DialogV2({window:{title, resizable:true},
    position:{width,height,left:(window.innerWidth - width)/2,top:(window.innerHeight - height)/2},
    content:'<figure data-rc14-full-artwork style="margin:0;text-align:center"></figure>',
    buttons:[{action:"close",label:"Close"}]});
  artworkWindows.add(viewer);
  viewer.addEventListener("close",()=>artworkWindows.delete(viewer),{once:true});
  await viewer.render({force:true});
  if (!rc14ArchiveAccess()) {
    await viewer.close({animate:false});
    return false;
  }
  const image = document.createElement("img");
  image.src = src;
  image.alt = title;
  image.draggable = false;
  image.style.cssText = "max-width:100%;object-fit:contain;display:inline-block";
  image.style.maxHeight = Math.max(80,height - 120) + "px";
  viewer.element?.querySelector("[data-rc14-full-artwork]")?.append(image);
  return true;
}

function clear() {
  cache.clear();
  clearArtwork();
  for (const dialog of openWindows) {
    dialog.element?.replaceChildren();
    void dialog.close();
  }
}
function clearArtwork() {
  artGeneration++;
  profileSources.clear();
  for (const task of privateArt.values()) void task.then(url=>{if(url)URL.revokeObjectURL(url);}).catch(()=>{});
  privateArt.clear();
  for (const viewer of artworkWindows) void viewer.close({animate:false});
}
globalThis.Hooks?.on("adventurersTomeRc14ArtworkChanged",clearArtwork);
globalThis.Hooks?.on("adventurersTomeVaultLockChanged", () => {if (!rc14ArchiveAccess()) clear();});
globalThis.Hooks?.on("updateUser", user => {if (user?.id === game.user?.id && !rc14ArchiveAccess()) clear();});
globalThis.Hooks?.on("closeGame", clear);

const campaignStateKey = "gapRc14WorldStateV1";
let mutations = Promise.resolve();
const readWorldState = () => JSON.parse(api().securePrivateVault.get(campaignStateKey));
function saveWorldState(transform) {
  const user = game.user.id, world = game.world.id;
  const job = mutations.catch(() => {}).then(async () => {
    assertPrivate();
    if (game.user.id !== user || game.world.id !== world || game.users.activeGM?.id !== user) throw Error("The GM session changed.");
    await api().securePrivateVault.refresh();
    assertPrivate();
    if (game.user.id !== user || game.world.id !== world || game.users.activeGM?.id !== user) throw Error("The GM session changed.");
    await api().securePrivateVault.set(campaignStateKey, JSON.stringify(transform(readWorldState())));
  });
  mutations = job;
  return job;
}

async function recordReward(row) {
  const plan = row.raw, variants = knownStock(plan), key = plan.stableClaimKey;
  if (!variants.length) throw Error("Unknown stock. Review the source and resolve the outstanding quantities manually.");
  const previous = readWorldState().claims?.[key];
  const Dialog = foundry.applications.api.DialogV2;
  const content = previous
    ? '<p>Record an award already made by the GM. This dialog does not grant items.</p><label>Stock <select name="variant">' +
      variants.map(item => '<option value="' + esc(item.key) + '">' + esc(item.key) + '</option>').join("") +
      '</select></label><label>Quantity <input type="number" min="1" name="quantity" required></label>' +
      '<label>Recipient <input name="recipient" required></label><label>External receipt or session reference <input name="reference" required></label>'
    : "<p>Enter all earlier awards across all recipients. Check prior sessions and any known partial receipts before confirming.</p>" +
      variants.map((item,index) => '<label>' + esc(item.key) + ' <input type="number" min="0" name="prior' + index + '" required></label>').join("");
  const form = await Dialog.input({modal:true, rejectClose:false, window:{title:previous ? "Record manual award" : "Reconcile prior awards"}, content});
  if (!form) return;
  const choice = previous ? {variant: form.variant, quantity: Number(form.quantity), recipient: form.recipient?.trim(), reference:form.reference?.trim()}
    : {reconcile:true, prior:Object.fromEntries(variants.map((item,index) => [item.key, form["prior" + index] === "" ? NaN : form["prior" + index]]))};
  await saveWorldState(state => ({...state, claims:{...state.claims,
    [key]:applyRc14ManualClaim(plan, state.claims?.[key], choice)}}));
}

async function sendReveal(row, recipient) {
  const payload = row.projection;
  if (!payload || !api().privateWhisper?.send) {
    throw Error("This Reveal needs a supported recipient and payload.");
  }
  if (!recipient) throw Error("Choose a player to receive the introduction.");
  const stamp = game.user.id;
  const authorize = () => {
    assertPrivate();
    if (game.user.id !== stamp || game.users.activeGM?.id !== stamp || game.users.get(recipient)?.isGM !== false) {
      throw Error("The GM or recipient changed.");
    }
  };
  authorize();
  const prior = readWorldState().reveals?.[row.id]?.[recipient];
  if (prior) throw Error("This recipient already received this introduction.");
  const message = await api().privateWhisper.send({version:1, kind:"text", ...payload}, [recipient], {guard:authorize});
  await saveWorldState(state => ({...state,reveals:{...state.reveals,
    [row.id]:{...state.reveals?.[row.id],[recipient]:message.id}}}));
  ui.notifications.info("The selected player received the introduction in an encrypted Tome whisper.");
}

export async function openRc14Workspace(id) {
  assertPrivate();
  const entry = rc14Archives().find(row => row.id === id);
  if (!entry) throw Error("Import the RC14 adventure first.");
  const controller = new AbortController();
  const Dialog = foundry.applications.api.DialogV2;
  const dialog = new Dialog({window:{title:entry.title, resizable:true}, position:{width:920},
    content:'<section data-rc14-workspace><p role="status">Opening the private adventure…</p></section>',
    buttons:[{action:"close",label:"Close"}]});
  openWindows.add(dialog);
  let mapURL;
  dialog.addEventListener("close", () => {
    controller.abort(); openWindows.delete(dialog); if (mapURL) URL.revokeObjectURL(mapURL);
  }, {once:true});
  await dialog.render({force:true});
  const host = dialog.element.querySelector("[data-rc14-workspace]");
  try {
    let model = cache.get(id);
    if (!model) {
      const blob = await loadRc14Archive(id, controller.signal);
      const preview = await previewGap(blob, {systemId:game.system.id, digest:AdventurersTomeMigrationCore.digest, signal:controller.signal});
      const source = getGapAdventureSource(preview);
      if (!source?.archive) throw Error("The saved adventure no longer matches RC14.");
      model = await inspectRc14(source.archive);
      rememberRc14(id, model);
    }
    assertPrivate();
    controller.signal.throwIfAborted();
    host.innerHTML = '<div class="at-rc14-tools"><label>Browse <select data-rc14-group></select></label> ' +
      '<label>Search <input type="search" data-rc14-search></label></div><p data-rc14-count></p>' +
      '<div data-rc14-results style="max-height:24vh;overflow:auto"></div>' +
      '<button data-rc14-more type="button">Show more</button><article data-rc14-detail style="max-height:44vh;overflow:auto"></article>';
    const category = host.querySelector("[data-rc14-group]"), search = host.querySelector("[data-rc14-search]");
    const results = host.querySelector("[data-rc14-results]"), detail = host.querySelector("[data-rc14-detail]");
    const count = host.querySelector("[data-rc14-count]"), more = host.querySelector("[data-rc14-more]");
    for (const group of groups) category.add(new Option(group, group));
    let limit = 30, selected;
    const button = (label, action) => {
      const element = document.createElement("button");
      element.type = "button"; element.textContent = label;
      element.addEventListener("click", async () => {
        try { assertPrivate(); await action(); }
        catch (error) { if (!controller.signal.aborted) ui.notifications.warn(error.message); }
      });
      return element;
    };
    function link(group, id, label) {
      const found = model.lookups.get(group).get(id);
      return found ? button(label ?? found.name, () => renderDetail(found))
        : document.createTextNode((label ?? id) + " (source reference unavailable)");
    }
    function append(tag, text) {
      const element = document.createElement(tag); element.textContent = text; detail.append(element); return element;
    }
    async function resolveActor(sourceActorId) {
      const actorId = await rc14ActorId(model.archive.manifest.id, sourceActorId, AdventurersTomeMigrationCore.digest);
      assertPrivate();
      const actor = game.actors.get(actorId);
      return actor?.getFlag(ID, "gapStandardReference") ? actor : null;
    }
    function linkRecords(group, ids) {
      for (const id of new Set((ids ?? []).map(refId).filter(Boolean))) detail.append(link(group, id));
    }
    async function renderDetail(row) {
      assertPrivate(); selected = row; detail.replaceChildren();
      if (mapURL) {URL.revokeObjectURL(mapURL); mapURL = undefined;}
      append("h3", row.name);
      if (row.alias) {
        append("p", "Use the canonical encounter. This entry does not start anything independently.");
        if (row.alias.canonicalEncounterId) detail.append(link("Encounters", row.alias.canonicalEncounterId, "Open canonical encounter"));
        if (row.alias.procedure) append("pre", content(row.alias.procedure));
        return;
      }
      if (row.media) {
        const bytes = await model.archive.read(row.media.path, privateMapMaxBytes);
        assertPrivate(); if (controller.signal.aborted || selected !== row) return;
        const suffix = row.media.path.split(".").at(-1);
        const mime = {webp:"image/webp", png:"image/png", jpg:"image/jpeg", jpeg:"image/jpeg"}[suffix];
        if (!mime) throw Error("Unsupported private map image.");
        mapURL = URL.createObjectURL(new Blob([bytes], {type:mime}));
        const image = document.createElement("img"); image.src = mapURL; image.alt = row.name; detail.append(image);
        const rooms = document.createElement("div");
        for (const room of row.raw.roomLinks) rooms.append(link("Areas", room.areaId, room.label + " · " + room.title));
        detail.append(rooms);
        return;
      }
      if (row.group === "Manual rules") append("p", "Follow the GM procedure during play.");
      if (row.group === "Magic and summons") {
        const card = row.raw;
        if (row.sourceIndex === "production-spellbook" || model.publishedSpellIds.has(row.id)) {
          append("p","Imported into the Genesys spellbook for eligible Standard Actors. See the import receipt for its installed status.");
        } else if (model.archive.manifest.packVersion === "0.9.9-rc14" && card.recipe?.manualEnergy === "acid" &&
            game.genesysMagic?.actionCatalog?.attack?.effects?.some(effect=>effect.id === "acid")) {
          append("p","This recipe uses native Genesys Acid damage on Standard Actors. See the import receipt for its installed status.");
        } else if (row.sourceIndex === "casting") append("p", rc14CastingDisposition(card).reason);
        if (row.sourceIndex === "manual-magic") append("p", card.manualUseAllowed ? "Use the reviewed GM procedure." : "Retained for reference without approval for use.");
        if (card.activeAlternativeId) detail.append(link("Magic and summons", card.activeAlternativeId, "Open reviewed alternative"));
        if (card.profileId) detail.append(link("Profiles", card.profileId, "Open caster profile"));
        if (card.designApproved === true && card.disposition === "approved-design-standard-gm-staging-runtime-pending" &&
            card.recipe?.input && typeof game.genesysMagic?.prepare === "function") {
          const output = append("p", "");
          output.setAttribute("role", "status");
          detail.append(button("Check recipe against current Genesys Actor", async () => {
            const actor = await resolveActor(card.sourceActorId);
            if (controller.signal.aborted || selected !== row) return;
            if (!actor || actor.getFlag(ID, "gapProtectedNpc") || actor.system.role !== card.role) {
              output.textContent = "The bound Standard Actor and approved role must match the recipe.";
              return;
            }
            try {
              const prepared = game.genesysMagic.prepare(actor, card.recipe.input);
              output.textContent = "Current Genesys preview · Difficulty " + prepared.totalDifficulty +
                " · Strain cost " + prepared.magicCostStrain + ". Use the source cadence and target instructions for GM staging.";
            } catch (error) {
              output.textContent = "Genesys could not prepare this recipe on the current Actor. " + error.message;
            }
          }));
        }
      }
      if (row.group === "Reveal" && row.projection) {
        const label = append("label", "Choose a player to receive the approved text");
        const recipient = document.createElement("select");
        recipient.name = "rc14-reveal-recipient";
        recipient.add(new Option("Select a player", ""));
        for (const user of game.users.contents.filter(user => !user.isGM)) recipient.add(new Option(user.name, user.id));
        label.append(recipient);
        detail.append(button(row.raw.subjectType === "actor-identity" ? "Send encrypted introduction" : "Send approved text",
          () => sendReveal(row, recipient.value)));
      } else if (row.group === "Reveal") {
        append("p", "This record has no supported, approved text to send to players.");
      }
      if (row.group === "Rewards") {
        append("p", "Manual reward. Check earlier withdrawals and the combined stock cap before awarding anything.");
        if (row.areaId) detail.append(link("Areas", row.areaId, "Open source area"));
        const ledger = readWorldState().claims?.[row.raw.stableClaimKey];
        if (knownStock(row.raw).length) detail.append(button(ledger ? "Record manual award" : "Reconcile prior awards", async () => {
          await recordReward(row);
          if (selected === row) await renderDetail(row);
        }));
        if (ledger) append("pre", content(ledger));
      }
      if (row.group === "Profiles" && row.sourceActorId) {
        const actor = await resolveActor(row.sourceActorId);
        if (selected !== row || controller.signal.aborted) return;
        if (actor) {
          detail.append(button("Open Genesys sheet", () => actor.sheet.render(true)));
          detail.append(button("Full artwork", async () => {
            if (!await openRc14FullArtwork(actor.id, row.name)) throw Error("No original portrait is available in this GAP archive.");
          }));
          const src = await rc14GmArtworkUrl(actor.id);
          if (selected !== row || controller.signal.aborted || !rc14ArchiveAccess()) return;
          if (src) {
            const image = document.createElement("img");
            image.src = src;
            image.alt = row.name;
            image.draggable = false;
            image.style.cssText = "display:block;max-width:160px;max-height:200px;object-fit:contain";
            detail.append(image);
          }
        }
        const magic = model.magicByProfile.get(row.id);
        if (magic?.length) {
          append("h4", "Magic and special casting");
          if (actor && !actor.getFlag(ID, "gapProtectedNpc") && typeof game.genesysMagicComposer?.book === "function") {
            detail.append(button("Open Genesys spellbook", () => game.genesysMagicComposer.book(actor)));
          }
          for (const spell of magic) detail.append(link("Magic and summons", spell.id, spell.name));
        }
        if (row.stages.length) {
          const label = append("label","GM stage reference ");
          const choices = document.createElement("select");
          choices.add(new Option("Base profile",""));
          for (const stage of row.stages) choices.add(new Option(stage.stageSource.title,stage.id));
          choices.value = readWorldState().phaseReferences?.[row.id] ?? "";
          label.append(choices);
          detail.append(button("Select stage reference",async () => {
            const stageId = choices.value;
            if (stageId && !row.stages.some(stage=>stage.id===stageId)) throw Error("Stage binding no longer available.");
            await saveWorldState(state=>({...state,phaseReferences:{...state.phaseReferences,[row.id]:stageId}}));
            if (selected === row && !controller.signal.aborted) await renderDetail(row);
          }));
          const current = row.stages.find(stage=>stage.id===choices.value);
          if (current) {
            append("p","Selected GM reference. The existing Actor and its equipment are preserved.");
            append("pre",content(current.stageSource));
          }
        }
        if (row.talents.length) {
          append("h4", "Private talents and abilities");
          for (const talent of row.talents) detail.append(link("Talents", talent.id, talent.name + " · Rank " + talent.rank));
        }
        if (row.actions.length) {
          const sourceActions = append("details","");
          const label = document.createElement("summary");
          label.textContent = "GM source actions and manual rules";
          sourceActions.append(label);
          for (const action of row.actions) {
            const reference = document.createElement("p");
            const mechanic = action.nativeSystemReviewOnly;
            reference.textContent = action.name + " · " + (mechanic
              ? [mechanic.skillId,"Damage "+mechanic.damage,mechanic.damageCharacteristic,"Critical "+mechanic.critical,mechanic.range,
                ...mechanic.qualities.map(({id,rank})=>id+" "+rank)].join(" · ")
              : action.status);
            sourceActions.append(reference);
          }
        }
        for (const [label, entries] of [
          ["GM procedures", row.procedures], ["Conditional weapon modes and their required resource", row.modes],
          ["Other conditional profiles", row.variants]
        ]) {
          if (!entries.length) continue;
          const section = append("details","");
          const heading = document.createElement("summary");
          heading.textContent = label;
          section.append(heading);
          for (const entry of entries) {
            const reference = document.createElement("details");
            const title = document.createElement("summary");
            title.textContent = entry.name;
            const text = document.createElement("pre");
            text.textContent = content(entry.raw ?? entry);
            reference.append(title,text);
            section.append(reference);
          }
        }
      }
      if (row.group === "Additional profiles" && row.sourceActorId) {
        const pictures = await Promise.all(["portrait","token","full"].map(purpose=>rc14VariantArtworkUrl(model,row,purpose)));
        if (selected !== row || controller.signal.aborted || !rc14ArchiveAccess()) return;
        for (const [index,purpose] of ["Portrait","Token"].entries()) {
          if (!pictures[index]) continue;
          const image = append("img","");
          image.src = pictures[index];
          image.alt = row.name + " " + purpose;
          image.style.cssText = "max-width:160px;max-height:200px;object-fit:contain";
        }
        if (pictures[2]) detail.append(button("Full artwork",()=>showRc14FullArtwork(pictures[2],row.name)));
      }
      if (row.group === "Encounters") {
        for (const participant of row.extra?.plannedRoster ?? row.raw.participants ?? []) {
          const sourceId = participant.sourceActorId ?? participant.actorId;
          const profile = participant.profileId ? model.lookups.get("Profiles").get(participant.profileId) : model.profilesByActor.get(sourceId);
          const label = (participant.count ?? participant.quantity ?? 1) + " × " + (profile?.name ?? sourceId);
          const entry = append("p", "");
          entry.append(link("Profiles", profile?.id ?? sourceId, label));
          if (profile?.sourceActorId === sourceId) entry.append(button("Open Genesys sheet", async () => {
            const actor = await resolveActor(sourceId);
            if (!actor) throw Error("No installed Actor matches this roster entry.");
            if (selected === row && !controller.signal.aborted) actor.sheet.render(true);
          }));
        }
        for (const map of row.extra?.mapPlan?.gmJournalMapIds ?? []) {
          detail.append(link("GM maps", map.mapId ?? map, "Open GM map"));
        }
        for (const story of model.storyByEncounter.get(row.id) ?? []) detail.append(link(story.group, story.id));
        linkRecords("Rewards", row.extra?.rewardIds);
      }
      if (["Quests", "Objectives", "Clues", "Handouts", "Areas", "Locations"].includes(row.group)) {
        linkRecords("Encounters", row.raw.encounterIds);
        linkRecords("Objectives", row.raw.objectiveIds);
        linkRecords("Clues", row.raw.clueIds);
        linkRecords("Handouts", row.raw.handoutIds);
        linkRecords("Locations", row.raw.locationIds);
        if (row.raw.questId) detail.append(link("Quests", row.raw.questId));
      }
      if (row.group === "Handouts" && model.revealBySubject.has(row.id)) {
        detail.append(link("Reveal", model.revealBySubject.get(row.id), "Reveal to a player"));
      }
      if (row.group === "Chapter plans") {
        for (const [label, group, ids] of [
          ["Encounters", "Encounters", row.raw.encounterIds], ["Areas", "Areas", row.raw.areaIds],
          ["Quests", "Quests", row.raw.questIds], ["Clues", "Clues", row.raw.clueIds],
          ["Handouts", "Handouts", row.raw.handoutIds], ["Maps", "GM maps", row.raw.gmMapReferenceIds]
        ]) {
          if (!ids?.length) continue;
          const section = append("details", "");
          const heading = document.createElement("summary");
          heading.textContent = label + " · " + ids.length;
          section.append(heading);
          for (const id of ids.map(refId).filter(Boolean)) section.append(link(group, id));
        }
      }
      if (row.path) {
        const bytes = await model.archive.read(row.path, 1024 * 1024);
        assertPrivate(); if (controller.signal.aborted || selected !== row) return;
        append("pre", new TextDecoder().decode(bytes));
      } else {
        const readable = row.raw?.gmRunCard ?? row.raw?.gmPreparationV22;
        if (readable) append("pre", content(readable));
        append("pre", content(row.extra ? {source: row.raw, preparation: row.extra} : row.raw));
      }
    }
    function list() {
      const term = search.value.toLowerCase().trim();
      const filtered = model.rows.get(category.value).filter(row => {
        const names = [row.name, row.chapter, row.id];
        if (row.sourceActorId) names.push(row.sourceActorId.split(".").at(-1).replaceAll("-"," "));
        if (row.group === "Profiles") names.push(row.raw.name);
        if (row.group === "Encounters") for (const participant of row.extra?.plannedRoster ?? row.raw.participants ?? []) {
          names.push(model.profilesByActor.get(participant.sourceActorId ?? participant.actorId)?.name);
        }
        return names.some(value => String(value ?? "").toLowerCase().includes(term));
      });
      count.textContent = filtered.length + " records";
      results.replaceChildren(...filtered.slice(0, limit).map(row => button(
        row.chapter ? row.name + " · " + row.chapter : row.name, () => renderDetail(row))));
      more.hidden = limit >= filtered.length;
    }
    const reset = () => {limit = 30; list();};
    category.onchange = reset; search.oninput = reset;
    more.onclick = () => {limit += 30; list();};
    const artworkHook = Hooks.on("adventurersTomeRc14ArtworkChanged", active => {
      if (!rc14ArchiveAccess()) return;
      const current = active?.packId === entry.packId && cache.get(active.id);
      if (current) {
        model = current;
        reset();
      }
      if (!selected || !current && selected.group !== "Profiles") return;
      const refreshed = model.lookups.get(selected.group)?.get(selected.id);
      if (refreshed) void renderDetail(refreshed).catch(error=>ui.notifications.error(error.message));
      else {
        selected = undefined;
        if (mapURL) {URL.revokeObjectURL(mapURL); mapURL = undefined;}
        detail.replaceChildren();
      }
    });
    controller.signal.addEventListener("abort",()=>Hooks.off("adventurersTomeRc14ArtworkChanged",artworkHook),{once:true});
    list();
  } catch (error) {
    if (!controller.signal.aborted) host.textContent = error.message;
  }
  return dialog;
}
