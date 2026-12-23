import {rc14ActorId} from "./gap-rc14-actors.mjs";
import {rc14ApprovedPhase,rc14PhaseAttack} from "./gap-rc14-attacks.mjs";
import {applyRc14ManualClaim, knownStock} from "./gap-rc14-claims.mjs";
import {previewGap, getGapAdventureSource} from "./gap-preview.mjs";
import {rc14ArchiveAccess, rc14Archives, loadRc14Archive} from "./gap-rc14-archive.mjs";

const ID = "adventurers-tome";
const api = () => game.modules.get(ID).api;
const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const cache = new Map(), openWindows = new Set();
const profileSources = new Map();
const by = (rows, key) => new Map(rows.map(row => [row[key], row]));
const content = row => JSON.stringify(row, null, 2);
const groups = ["Encounters", "Areas", "Profiles", "GM maps", "Rewards", "Reveal", "Chapter plans", "Items", "Talents", "Adventure content", "Magic and summons", "Manual rules", "Private indexes"];

function assertPrivate() {
  if (!rc14ArchiveAccess()) throw Error("Unlock Private Vault to open this adventure.");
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
  if (indexPaths.length !== 51 || new Set(indexPaths.map(([,path]) => path)).size !== 51 ||
      !release.requirePreflightBeforeWorldWrite || release.legacyRawActorImportAllowed !== false ||
      !Array.isArray(manifest.requiresFeaturesForFullImport) ||
      !["rc14-frozen-private-production-v1", "rc14-stable-claim-ledger-v1", "rc14-manual-route-and-protected-materialization-v1"]
        .every(name => manifest.requiresFeaturesForFullImport.includes(name))) throw Error("Unsupported RC14 release manifest.");
  const found = new Set(paths);
  const known = new Map();
  for (const [name, path] of indexPaths) {
    if (!found.has(path)) throw Error("An RC14 private index is missing.");
    known.set(name, await json(path));
  }
  const pick = name => known.get(name).records;
  const [campaign, profiles, maps, assets, reveals, profileFiles, encounters, areas, extras, changes] = await Promise.all([
    json(manifest.entry), json(play.bindingIndex), json(release.gmMapJournalIndex), json(manifest.assetInventory),
    json(play.revealIndex), indexedFiles(archive, /^(?:private-profiles|play-profiles)\/.*\.json$/),
    indexedFiles(archive, /^encounters\/.*\.json$/), indexedFiles(archive, /^areas\/.*\.json$/),
    indexedFiles(archive, /^(?:quests|clues|handouts|actors|items|locations|talents|rules|character-profiles)\/.*\.json$/),
    json(manifest.sourceChangesIndex)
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
    add("Profiles", {id: row.profileId, name: profile.name ?? profile.title ?? "Private NPC",
      chapter: row.profileMode, raw: profile, extra: preparation, sourceActorId: row.sourceActorId, actions:profileActions.get(row.profileId) ?? [],
      stages,
      talents: (assignments.get(row.sourceActorId) ?? []).map(assignment => ({id:assignment.talentId,
        name:contentById.get(assignment.talentId)?.name ?? contentById.get(assignment.talentId)?.title ?? assignment.talentId,
        rank:assignment.rank}))});
  }
  for (const row of maps.records) add("GM maps", {id: row.id, name: row.title, raw: row, media: assetById.get(row.assetId)});
  for (const row of rewards) add("Rewards", {id: row.id, name: row.originalClaimPlan?.title ?? areaById.get(row.sourceAreaId)?.name
    ?? "Reward reference", raw: row, areaId: row.sourceAreaId});
  for (const row of reveals.records) add("Reveal", {id: row.id, name: row.playerPayload?.name ?? row.playerPayload?.title ?? "Reveal candidate", raw: row});
  for (const row of pick("chapter-preparation")) add("Chapter plans", {id: row.id, name: names.get(row.chapterId)?.title ?? row.chapterId, raw: row});
  for (const row of extras) add(row.entryPath.startsWith("items/") ? "Items" : row.entryPath.startsWith("talents/") ? "Talents" : "Adventure content",
    {id: row.id, name: row.name ?? row.title ?? row.playerTitle ?? row.recordKind ?? row.id,
    chapter: names.get(row.chapterId)?.title ?? row.entryPath.split("/")[0], raw: row});
  for (const path of paths.filter(path => /^(?:journals|docs)\/.*\.md$/.test(path))) {
    add("Adventure content", {id: path, name: path.split("/").at(-1), chapter: path.split("/")[0], path});
  }
  for (const label of ["casting", "manual-magic", "controlled-summon-routes"]) {
    for (const row of pick(label)) add("Magic and summons", {id: row.id, name: row.name ?? row.title ?? row.spellName ?? row.id,
      chapter: label.replaceAll("-", " "), raw: row});
  }
  for (const label of ["manual-damage-rules", "creature-manual-procedures", "item-use", "hazards"]) {
    for (const row of pick(label)) add("Manual rules", {id: row.id, name: row.name ?? row.title ?? row.id,
      chapter: label.replaceAll("-", " "), raw: row});
  }
  for (const [label, raw] of known) add("Private indexes", {id: label, name: label.replaceAll("-", " "), raw});
  add("Private indexes", {id: changes.id, name: "Source changes", raw: changes});
  return {archive, chapters, rows, encounterCount: encounters.length, areaCount: areas.length, mapCount: maps.records.length,
    profileCount: profiles.records.length, rewardCount: rewards.length};
}

export function rememberRc14(id, model) {
  assertPrivate();
  cache.clear();
  cache.set(id, model);
  profileSources.delete(id);
}

export async function loadRc14GmProfile(actorId) {
  assertPrivate();
  const digest = AdventurersTomeMigrationCore.digest;
  for (const entry of rc14Archives().slice().reverse()) {
    let task = profileSources.get(entry.id);
    if (!task) {
      task = (async () => {
        const cached = cache.get(entry.id);
        const archive = cached?.archive ?? getGapAdventureSource(await previewGap(await loadRc14Archive(entry.id),
          {systemId:game.system.id, digest})).archive;
        const bindings = (await archive.json(archive.manifest.standardPlayContract.bindingIndex)).records;
        const lookup = new Map();
        for (const row of bindings) {
          if (row.profileMode !== "Protected" || row.identityConflictQuarantine) continue;
          lookup.set(await rc14ActorId(entry.packId, row.sourceActorId, digest), row);
        }
        assertPrivate();
        return {archive, lookup};
      })();
      profileSources.set(entry.id, task);
      void task.catch(() => {if (profileSources.get(entry.id) === task) profileSources.delete(entry.id);});
    }
    const {archive, lookup} = await task;
    assertPrivate();
    const binding = lookup.get(actorId);
    if (!binding) continue;
    const [profile, identity] = await Promise.all([archive.json(binding.path), archive.json(archive.manifest.sourceIdentityIndex)]);
    if (profile.id !== binding.profileId || profile.visibility !== "gm-private") throw Error("The protected profile did not match its source.");
    const sourcePath = identity.records[binding.sourceActorId];
    const source = /^actors\/[a-z\d_-]+\.json$/.test(sourcePath ?? "") ? await archive.json(sourcePath) : null;
    const portrait = source?.id === binding.sourceActorId ? source.portrait : null;
    const imageType = /^assets\/portraits\/(?:[a-zA-Z\d_-]+\/)*[a-zA-Z\d._-]+\.(webp|png|jpe?g)$/.exec(portrait ?? "")?.[1];
    const image = imageType && archive.paths.includes(portrait)
      ? new Blob([await archive.read(portrait, 8 * 1024 * 1024)], {type:"image/" + (imageType === "jpg" ? "jpeg" : imageType)})
      : null;
    assertPrivate();
    return {profile, image};
  }
  return null;
}

export async function prepareRc14ProjectionImages(archive, bindings, selected, digest, canWrite) {
  if (!archive || !bindings) return {};
  const images = {};
  for (const [purpose, row] of Object.entries(bindings)) {
    if (!selected[purpose]) continue;
    assertPrivate();
    if (!canWrite()) throw Error("The GM session changed.");
    const bytes = await archive.read(row.sourcePath, 8 * 1024 * 1024);
    if (await digest(bytes) !== row.sha256) throw Error("An approved projection image changed.");
    const bitmap = await createImageBitmap(new Blob([bytes]));
    try {
      const ratio = Math.min(1, 384 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(ratio * bitmap.width));
      canvas.height = Math.max(1, Math.round(ratio * bitmap.height));
      canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const safe = canvas.toDataURL("image/webp", 0.83);
      if (!safe.startsWith("data:image/webp;base64,") || safe.length > 200000) throw Error("Could not prepare approved portrait.");
      assertPrivate();
      if (!canWrite()) throw Error("The GM session changed.");
      images[purpose] = safe;
    } finally { bitmap.close(); }
  }
  return images;
}

function clear() {
  cache.clear();
  profileSources.clear();
  for (const dialog of openWindows) {
    dialog.element?.replaceChildren();
    void dialog.close();
  }
}
globalThis.Hooks?.on("adventurersTomeVaultLockChanged", () => {if (!rc14ArchiveAccess()) clear();});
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
  const payload = row.raw;
  const name = payload.playerPayload?.name ?? payload.playerPayload?.title;
  const text = payload.playerPayload?.text;
  if (payload.defaultGrant !== false || payload.recipientPolicy !== "explicit-selected-users" ||
      typeof name !== "string" || typeof text !== "string" || !api().privateWhisper?.send) {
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
  const message = await api().privateWhisper.send({version:1, kind:"text", title:name, text}, [recipient], {guard:authorize});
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
      const found = model.rows.get(group).find(row => row.id === id);
      return found ? button(label, () => renderDetail(found)) : document.createTextNode(label);
    }
    function append(tag, text) {
      const element = document.createElement(tag); element.textContent = text; detail.append(element); return element;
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
        const bytes = await model.archive.read(row.media.path, 8 * 1024 * 1024);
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
      if (["Magic and summons", "Manual rules"].includes(row.group)) append("p", "Use this as a GM reference. It does not roll, spend resources or create documents.");
      if (row.group === "Reveal") {
        const label = append("label", "Confirm the introduction in play and choose a recipient");
        const recipient = document.createElement("select");
        recipient.name = "rc14-reveal-recipient";
        recipient.add(new Option("Select a player", ""));
        for (const user of game.users.contents.filter(user => !user.isGM)) recipient.add(new Option(user.name, user.id));
        label.append(recipient);
        detail.append(button("Send encrypted introduction", () => sendReveal(row, recipient.value)));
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
        const actorId = await rc14ActorId(model.archive.manifest.id, row.sourceActorId, AdventurersTomeMigrationCore.digest);
        assertPrivate();
        if (selected !== row || controller.signal.aborted) return;
        const actor = game.actors.get(actorId);
        if (actor) detail.append(button("Open Genesys sheet", () => actor.sheet.render(true)));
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
        if (actor && row.id === rc14ApprovedPhase) {
          const phase = await rc14PhaseAttack(model.archive,actor,{digest:AdventurersTomeMigrationCore.digest});
          assertPrivate();
          if (selected !== row || controller.signal.aborted) return;
          if (phase) {
            const {item:phaseAttack,legacySourceId} = phase;
            const findPhaseItem = () => actor.items.get(phaseAttack._id) ?? (legacySourceId &&
              actor.items.find(item => item.getFlag(ID,"gapAttackId") === legacySourceId));
            const existing = findPhaseItem();
            const active = existing?.system.equipped === true;
            if (!active) append("p","Activate this only after the form has been revealed in play. Foundry can send ordinary Claws mechanics to player clients.");
            detail.append(button(active ? "Return to base combat phase" : "Activate revealed Claws phase", async () => {
              assertPrivate();
              if (game.users.activeGM?.id !== game.user.id || game.actors.get(actorId) !== actor ||
                  actor.getFlag(ID,"gapProtectedNpc") || controller.signal.aborted) throw Error("The GM or Actor changed.");
              const current = findPhaseItem();
              if (Boolean(current?.system.equipped) !== active) throw Error("The phase changed. Open the profile again.");
              if (current) {
                if (current.type !== "weapon" || current.system.skillId !== phaseAttack.system.skillId ||
                    current.system.damage !== phaseAttack.system.damage || current.system.damageCharacteristic !== "none" ||
                    current.system.critical !== phaseAttack.system.critical || current.system.range !== phaseAttack.system.range ||
                    JSON.stringify(current.system.qualities.map(({id,rank})=>({id,rank}))) !== JSON.stringify(phaseAttack.system.qualities)) {
                  throw Error("An existing phase weapon has edited mechanics. Review that Item before changing phase.");
                }
                const updated = await current.update({"system.equipped":!active,"flags.genesys-vtt.printedEquipment":!active},
                  {genesysEquipment:true});
                if (!updated || current.system.equipped === active) throw Error("Genesys could not switch the phase weapon.");
              } else {
                await actor.createEmbeddedDocuments("Item",[phaseAttack],{keepId:true});
              }
              if (selected === row && !controller.signal.aborted) await renderDetail(row);
            }));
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
      }
      if (row.group === "Encounters") for (const participant of row.raw.participants ?? []) {
        const actor = model.rows.get("Profiles").find(profile => profile.sourceActorId === participant.actorId);
        if (actor) detail.append(link("Profiles", actor.id, (participant.quantity ?? 1) + " × " + actor.name));
      }
      if (row.group === "Areas") for (const encounter of row.raw.encounterIds ?? []) {
        detail.append(link("Encounters", typeof encounter === "string" ? encounter : encounter.id, "Open encounter"));
      }
      if (row.group === "Encounters") for (const map of row.extra?.mapPlan?.gmJournalMapIds ?? []) {
        detail.append(link("GM maps", map.mapId ?? map, "Open GM map"));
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
      const filtered = model.rows.get(category.value).filter(row => [row.name, row.chapter, row.id].some(value => String(value ?? "").toLowerCase().includes(term)));
      count.textContent = filtered.length + " records";
      results.replaceChildren(...filtered.slice(0, limit).map(row => button(
        row.chapter ? row.name + " · " + row.chapter : row.name, () => renderDetail(row))));
      more.hidden = limit >= filtered.length;
    }
    const reset = () => {limit = 30; list();};
    category.onchange = reset; search.oninput = reset;
    more.onclick = () => {limit += 30; list();};
    list();
  } catch (error) {
    if (!controller.signal.aborted) host.textContent = error.message;
  }
  return dialog;
}
