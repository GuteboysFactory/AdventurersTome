import {escapeGapHtml, getGapAdventureSource, importGapAdventure, requireLegacyGapImport} from "./gap-preview.mjs";
import {gapDestination, prepareGapAdversary} from "./gap-materialize.mjs";
import {embedGapTalents, planGapTalents, saveGapTalentReferences} from "./gap-talents.mjs";
import {planGapAttacks, protectGapAttacks} from "./gap-attacks.mjs";

import {protectedStatSource} from "./gap-protected-combat.mjs";
import {gapTruebloodNote} from "./gap-trueblood.mjs";
import {gapCharacterProfileNotes} from "./gap-character-profiles.mjs";

const MODULE = "adventurers-tome";
const roles = {minion: "Minions", rival: "Rivals", nemesis: "Nemeses"};
const actorTree = [["NPC"], ...Object.values(roles).map(role => [role]), ...Object.values(roles).map(role => ["Monsters", role])];

function actorFolders(actor, title) {
  const role = roles[String(actor.genesysRole ?? actor.actorType ?? actor.role ?? "").toLowerCase()];
  const path = actor.folderPath ?? actor.folder;
  const parts = typeof path === "string" ? path.split("/").map(part => part.trim()) : [];
  if (parts[0] === title) parts.shift();
  if (parts.length <= 2 && parts.length && parts.every(part => part && part !== "." && part !== "..")) return parts;
  const monster = /^monsters?$/i.test(actor.folderCategory ?? actor.category ?? "");
  return monster && role ? ["Monsters", role] : [role ?? "NPC"];
}

function npcProfile(row) {
  const variants = Array.isArray(row.imageOptions) ? row.imageOptions.filter(option => option?.portrait && option?.tokenImage) : [];
  const variant = variants.length === 1 ? variants[0] : null;
  return {...row, portrait: row.portrait ?? variant?.portrait, tokenImage: row.tokenImage ?? variant?.tokenImage};
}

function npcProfileData(row) {
  const locations = Array.isArray(row.locations) ? row.locations.join(", ") : row.location;
  return {name: row.name, type: "character", ownership: {default: 0}, items: [], system: {role: "rival", profile: {
    notes: [row.role, locations, "NPC profile from GAP. The package supplies no Genesys stat block."].filter(Boolean).map(escapeGapHtml).join("\n")
  }}};
}

function isActor(row) {
  return row.recordKind !== "support" && Boolean(row.actorType || row.genesysRole ||
    (row.characteristics && Object.hasOwn(roles, String(row.role).toLowerCase())));
}

function resourceTitle(row) {
  return row.title || row.name || row.playerTitle || row.id;
}

function referenceText(row) {
  if (row.content != null) return row.content;
  const {id, group, title, name, playerTitle, chapterId, contractVersion, ...body} = row;
  return JSON.stringify(body, null, 2);
}

function itemData(row, folder) {
  const notes = [row.rulesText, ...(row.effects ?? []).map(effect => [effect.name, effect.usage, effect.effect].filter(Boolean).join(" · ")),
    ...(row.campaignHooks ?? [])].filter(value => typeof value === "string");
  return {name: resourceTitle(row), type: "gear", folder, ownership: {default: 0}, system: {
    category: row.itemType || "gear", rarity: row.rarity ?? 0, encumbrance: row.encumbrance ?? 0,
    notes: escapeGapHtml(notes.length ? notes.join("\n") : referenceText(row))
  }};
}

export async function installGapAdventure(preview, env) {
  requireLegacyGapImport(preview);
  const source = getGapAdventureSource(preview);
  if (!env.canWrite() || !source) throw Error("Preview the GAP again as a GM in Genesys VTT.");
  const allResources = await source.readResources();
  const resources = allResources.filter(row => !row.protectedGuide);
  const trueblood = source.trueblood;
  const report = {
    actors: 0, encounterActors: 0, maps: 0, items: 0, talents: 0, protectedTalents: 0, references: 0, portraits: 0, tokens: 0,
    npcProfiles: 0, worldEntries: 0, movedDocuments: 0, reusedDocuments: 0, missingImages: 0, support: 0,
    characterProfiles: 0, characterIntroductions: 0, privateStoryBeats: 0, privateArtwork: 0,
    protectedExtensionPending: Boolean(trueblood),
    protectedAttacks: 0, repairedAttackDocuments: 0, failures: [], notes: []
  };
  const assets = new Map(), actors = new Map(), scenes = new Map(), folders = new Map(), actorGuidance = new Map();
  const talentPlans = new Map();
  const attackPlans = new Map();
  const checkedAttackActors = new Set();
  const nativeTalents = env.nativeTalents?.();
  function planTalents(row) {
    if (!talentPlans.has(row.id)) {
      const plan = planGapTalents(row, source.talents, nativeTalents);
      for (const id of plan.missing) report.failures.push(row.name + " · missing Talent definition " + id);
      report.protectedTalents += plan.protectedTalents;
      talentPlans.set(row.id, plan);
    }
    return talentPlans.get(row.id);
  }
  function planAttacks(row) {
    if (!attackPlans.has(row.id)) {
      const plan = planGapAttacks(row, source.attacks);
      report.protectedAttacks += plan.privateAttacks.length;
      attackPlans.set(row.id, plan);
    }
    return attackPlans.get(row.id);
  }
  const checkAccess = () => {
    if (!env.canWrite()) throw Error("Import stopped. Run it again to resume.");
  };
  const attempt = async (label, action) => {
    checkAccess();
    env.progress?.(label);
    try { return await action(); }
    catch (error) {
      checkAccess();
      report.failures.push(label + " · " + error.message);
    }
  };
  async function folder(type, parts = []) {
    let parent = null;
    for (const name of [preview.title, ...parts]) {
      const key = JSON.stringify([type, parent, name]);
      if (!folders.has(key)) {
        checkAccess();
        folders.set(key, await env.folder(type, name, parent));
      }
      parent = folders.get(key);
    }
    return parent;
  }
  async function move(document, target) {
    const previous = typeof document.folder === "string" ? document.folder : document.folder?.id;
    if (previous === target) return;
    checkAccess();
    await document.update({folder: target});
    report.movedDocuments++;
  }
  for (const parts of actorTree) await folder("Actor", parts);

  async function image(path, kind) {
    if (typeof path !== "string" || !path.startsWith("assets/" + kind + "/") || !/\.(png|jpe?g|webp|avif)$/i.test(path)) throw Error("Invalid GAP " + kind + " path.");
    if (!assets.has(path)) assets.set(path, env.uploadImage(path, await source.read(path, 64 * 1024 * 1024)));
    try { return await assets.get(path); }
    catch (error) { assets.delete(path); throw error; }
  }
  async function actorArt(row) {
    if (trueblood?.actorIds.has(row.id)) return {};
    if (!row.portrait || !row.tokenImage) report.missingImages++;
    const art = {};
    for (const [field, kind, counter] of [["portrait", "portraits", "portraits"], ["tokenImage", "tokens", "tokens"]]) {
      if (!row[field]) continue;
      const uploaded = await attempt(row.name + " " + field, () => image(row[field], kind));
      if (uploaded) {
        art[field] = uploaded.path;
        report[counter]++;
      }
    }
    return art;
  }
  async function attachTalents(actor, row, protectedIdentity = false) {
    const plan = planTalents(row);
    if (!protectedIdentity) await attempt(row.name + " Talents", async () => {
      const {created, blocked} = await embedGapTalents(actor, plan, env);
      report.talents += created;
      if (blocked) report.failures.push(row.name + " · Talent import requires a private Actor.");
    });
    await attempt(row.name + " Private Vault", () => saveGapTalentReferences(actor, plan.references, env));
  }

  async function attachAttacks(actor, row, {canonical = false} = {}) {
    if (checkedAttackActors.has(actor.id)) return;
    checkedAttackActors.add(actor.id);
    const {privateAttacks} = planAttacks(row);
    if (!privateAttacks.length) return;
    await attempt(row.name + " protected attacks", async () => {
      const legacyDocs = new Map();
      if (canonical) {
        for (const {id, definition} of privateAttacks) {
          if (!definition) continue;
          const item = await gapDestination(env, "Item", [preview.id, definition.id, "item"]);
          const journal = await gapDestination(env, "JournalEntry", [preview.id, definition.id, "resource"]);
          legacyDocs.set(id, [item.existing, journal.existing].filter(Boolean));
        }
      }
      const {repaired, legacy, conflicts} = await protectGapAttacks(actor, privateAttacks, env, legacyDocs);
      report.repairedAttackDocuments += repaired;
      if (conflicts.length || legacy !== repaired) {
        report.failures.push(row.name + " · Some previously imported attack documents still require repair or GM review.");
      }
      if (env.hasUnlinkedAttackCopies?.(actor, privateAttacks)) {
        report.failures.push(row.name + " · Unlinked token weapons require GM review before player access.");
      }
    });
  }

  async function installActor(row, count, scope, parts, art, profileOnly = false) {
    const protectedIdentity = trueblood?.actorIds.has(row.id) === true;
    const dest = await gapDestination(env, "Actor", scope, {protectedIdentity});
    const data = protectedIdentity ? {name: "Private NPC", type: "character", ownership: {default: 0}, items: [], system: {role: "rival"}} :
      profileOnly ? npcProfileData(row) : prepareGapAdversary(row, count, planAttacks(row));
    const canonical = scope.length === 3 && scope[2] === "actor";
    data.folder = await folder("Actor", protectedIdentity ? ["NPC"] : parts);
    if (art.portrait) data.img = art.portrait;
    if (art.tokenImage) data.prototypeToken = {texture: {src: art.tokenImage}};
    data.flags = {[MODULE]: {gapActorArt: art, ...(profileOnly ? {gapNpcProfile: true} : {}),
      ...(protectedIdentity ? {gapProtectedNpc: true} : {})}};
    if (!dest.existing) {
      env.validateActor(data);
      env.progress?.("Saving Actor · " + row.name);
      const actor = await dest.create(data);
      await attachTalents(actor, row, protectedIdentity);
      await attachAttacks(actor, row, {canonical});
      return actor;
    }
    report.reusedDocuments++;
    const existing = dest.existing;
    await move(existing, data.folder);
    const previous = existing.getFlag(MODULE, "gapActorArt") ?? {};
    const update = {};
    if (art.portrait && art.portrait !== existing.img && (existing.img === previous.portrait || !existing.img || existing.img === "icons/svg/mystery-man.svg")) update.img = art.portrait;
    const tokenSrc = existing.prototypeToken?.texture?.src;
    if (art.tokenImage && art.tokenImage !== tokenSrc && (tokenSrc === previous.tokenImage || !tokenSrc || tokenSrc === "icons/svg/mystery-man.svg")) update["prototypeToken.texture.src"] = art.tokenImage;
    if (Object.keys(update).length) {
      checkAccess();
      await existing.update({...update, ["flags." + MODULE + ".gapActorArt"]: {...previous,
        ...(update.img ? {portrait: art.portrait ?? ""} : {}),
        ...(update["prototypeToken.texture.src"] ? {tokenImage: art.tokenImage ?? ""} : {})}});
    }
    await attachTalents(existing, row, protectedIdentity);
    await attachAttacks(existing, row, {canonical});
    return existing;
  }

  function addActorReference(row, actor) {
    const id = row.id + ":guidance";
    resources.push({group: "actor-guidance", id, title: row.name, category: "npc",
      actorId: actor.id, subtitle: preview.title,
      location: row.homeLocation ?? row.location, links: [actor.uuid ?? "Actor." + actor.id]});
    actorGuidance.set(row.id, id);
  }

  for (const row of source.actors.values()) {
    if (!isActor(row)) continue;
    await attempt(row.name, async () => {
      const art = await actorArt(row);
      const actor = await installActor(row, 1, [preview.id, row.id, "actor"], actorFolders(row, preview.title), art);
      actors.set(row.id, {actor, row, art});
      if (!trueblood?.actorIds.has(row.id)) addActorReference(row, actor);
      report.actors++;
    });
  }
  for (const row of source.actors.values()) {
    if (isActor(row)) continue;
    report.support++;
    let linked = actors.get(row.linkedActorId)?.actor;
    if (!row.linkedActorId && /^(npc|person)$/i.test(row.folderCategory ?? row.category ?? "")) {
      await attempt(row.name + " NPC profile", async () => {
        const person = npcProfile(row);
        const art = await actorArt(person);
        linked = await installActor(person, 1, [preview.id, row.id, "actor"], ["NPC"], art, true);
        actors.set(row.id, {actor: linked, row: person, art, profileOnly: true});
        addActorReference(person, linked);
        report.npcProfiles++;
        report.actors++;
      });
    }
    if (row.linkedActorId && !linked) report.failures.push(row.name + " · missing linked Actor " + row.linkedActorId);
    resources.push({...row, group: "support", ...(linked ? {links: ["Actor." + linked.id]} : {})});
  }

  for (const row of source.scenes.values()) {
    await attempt(row.name, async () => {
      const {existing} = await gapDestination(env, "Scene", [preview.id, row.id, "scene"]);
      if (existing) scenes.set(row.id, existing);
      resources.push({group: "scene-location", id: row.id + ":location", title: row.name ?? row.title, category: "location",
        subtitle: preview.title, mapSourceId: row.id, ...(existing ? {sceneId: existing.id, links: [existing.uuid]} : {}),
        content: "Choose a map for this location in Map Studio."});
      report.maps++;
    });
  }

  const items = new Map();
  for (const row of resources.filter(row => row.group === "items")) {
    await attempt(resourceTitle(row), async () => {
      const dest = await gapDestination(env, "Item", [preview.id, row.id, "item"]);
      const target = await folder("Item");
      if (dest.existing) {
        report.reusedDocuments++;
        await move(dest.existing, target);
      }
      items.set(row.id, await dest.create(itemData(row, target)));
      report.items++;
      if (row.importPolicy?.requiresMechanicalImport === true || row.importPolicy?.requiresAutomation === true ||
        (row.mechanicalSpecification?.eventRules ?? []).some(rule => rule.mode === "declarative" || rule.mode === "engine")) {
        report.failures.push(resourceTitle(row) + " · Required mechanics were not installed. Imported as a gear reference.");
      }
    });
  }
  if (report.items) report.notes.push("Package items with descriptive rules are installed as Genesys gear references.");

  const briefs = new Map();
  const journalRoot = await folder("JournalEntry");
  const outcome = await importGapAdventure(preview, {
    ...env, get: id => env.get("JournalEntry", id),
    create: data => env.create("JournalEntry", {...data, folder: journalRoot}),
    organize: journal => move(journal, journalRoot),
    progress: (done, total) => env.progress?.("Encounters " + done + " / " + total),
    linkEncounter(encounter, id) { briefs.set(encounter.id, env.get("JournalEntry", id)); }
  });
  const targets = new Map([...scenes].map(([key, row]) => [key, "Scene." + row.id]));
  for (const [key, row] of items) targets.set(key, "Item." + row.id);
  for (const [key, row] of briefs) targets.set(key, "JournalEntry." + row.id);
  const documents = new Map();
  for (const row of resources) {
    await attempt(resourceTitle(row), async () => {
      const dest = await gapDestination(env, "JournalEntry", [preview.id, row.id, "resource"]);
      const target = await folder("JournalEntry", ["Adventure references"]);
      const worldProfile = row.group === "actor-guidance"
        ? {category: "npc", subtitle: row.subtitle, actorId: row.actorId, sourceUuid: "Actor." + row.actorId, sourceDocumentType: "Actor"}
        : row.group === "scene-location"
          ? {category: "location", subtitle: row.subtitle, ...(row.sceneId ? {sourceUuid: "Scene." + row.sceneId, sourceDocumentType: "Scene"} : {})}
          : null;
      if (dest.existing) {
        report.reusedDocuments++;
        await move(dest.existing, target);
        const current = dest.existing.getFlag(MODULE, "worldProfile");
        if (worldProfile && (!dest.existing.getFlag(MODULE, "gapWorld") || !current?.sourceUuid || !current?.sourceDocumentType)) {
          const guarded = {type: "world", gapWorld: true, worldProfile: {...worldProfile, ...current}};
          const patch = Object.fromEntries(Object.entries(guarded).map(([key, value]) => ["flags." + MODULE + "." + key, value]));
          if (row.group === "actor-guidance" && dest.existing.name === row.title + " · GM guidance") patch.name = row.title;
          checkAccess();
          await dest.existing.update(patch);
        }
      }
      const journal = await dest.create({
        name: resourceTitle(row), folder: target,
        ownership: {default: 0}, flags: {[MODULE]: {
          ...(worldProfile ? {type: "world", gapWorld: true, worldProfile} : {}),
          gapReference: {
          packageId: preview.id, chapterId: row.chapterId || "", group: row.group,
          ...(row.mapSourceId ? {mapSourceId: row.mapSourceId} : {})
        }}}
      });
      documents.set(row.id, journal);
      if (!targets.has(row.id)) targets.set(row.id, "JournalEntry." + journal.id);
      if (row.mapSourceId && !targets.has(row.mapSourceId)) targets.set(row.mapSourceId, "JournalEntry." + journal.id);
      report.references++;
      if (worldProfile) report.worldEntries++;
    });
  }
  async function page(journal, scope, name, content, refresh = false) {
    const dest = await gapDestination({...env,
      get: (_type, id) => journal.pages.get(id),
      create: async (_type, data) => (await journal.createEmbeddedDocuments("JournalEntryPage", [data], {keepId: true}))[0]
    }, "JournalEntryPage", scope);
    if (dest.existing && refresh && dest.existing.text?.content !== content) {
      checkAccess();
      await dest.existing.update({"text.content": content});
    }
    await dest.create({name, type: "text", text: {format: 1, content}});
  }
  const link = uuid => "<li>@UUID[" + uuid + "]</li>";
  const list = links => "<ul>" + [...new Set(links)].map(link).join("") + "</ul>";
  for (const row of resources) {
    const journal = documents.get(row.id);
    if (!journal) continue;
    const references = [...(row.links ?? [])];
    for (const field of ["encounterIds", "sceneIds", "clueIds", "handoutIds", "objectiveIds", "questId"]) {
      const ids = Array.isArray(row[field]) ? row[field] : row[field] ? [row[field]] : [];
      for (const id of ids) {
        const uuid = targets.get(id);
        if (uuid) references.push(uuid);
        else report.failures.push(row.id + " · missing reference " + id);
      }
    }
    await attempt(resourceTitle(row) + " content", () => page(journal, [preview.id, row.id, "resource-content"], "Adventure reference",
      "<pre>" + escapeGapHtml(referenceText(row)) + "</pre>" + list(references), row.group === "support"));
  }

  for (const row of source.encounters.values()) {
    const journal = briefs.get(row.id);
    if (!journal) continue;
    await attempt(row.name + " links", async () => {
      const links = [];
      const scene = scenes.get(row.sceneId);
      if (scene) links.push("Scene." + scene.id);
      else if (row.sceneId && targets.has(row.sceneId)) links.push(targets.get(row.sceneId));
      else if (row.sceneId) report.failures.push(row.name + " · missing map " + row.sceneId);
      for (const [index, participant] of (row.participants ?? []).entries()) {
        const actorId = source.actors.get(participant.actorId)?.linkedActorId ?? participant.actorId;
        const entry = actors.get(actorId);
        if (!entry) {
          report.failures.push(row.name + " · missing Actor " + participant.actorId);
          continue;
        }
        const guidance = targets.get(actorGuidance.get(actorId));
        if (guidance) links.push(guidance);
        const count = participant.quantity;
        const group = participant.grouping === "single-minion-group";
        if (!Number.isInteger(count) || count < 1 || count > 50) {
          report.failures.push(row.name + " · invalid participant quantity");
          continue;
        }
        for (let copy = 0; copy < (group ? 1 : count); copy++) {
          const scope = [preview.id, row.id, participant.actorId, index, copy];
          const legacy = (await gapDestination(env, "Actor", scope)).existing;
          if (legacy) {
            await move(legacy, await folder("Actor", ["Encounter groups", row.name]));
            await attachTalents(legacy, entry.row);
            await attachAttacks(legacy, entry.row);
          }
          const actor = legacy || (count > 1 && !entry.profileOnly ?
            await installActor(entry.row, group ? count : 1, scope, ["Encounter groups", row.name], entry.art) : entry.actor);
          if (actor !== entry.actor) report.encounterActors++;
          links.push("Actor." + actor.id);
        }
      }
      const relevant = resources.filter(resource => Array.isArray(resource.encounterIds) && resource.encounterIds.includes(row.id));
      for (const resource of relevant) if (targets.has(resource.id)) links.push(targets.get(resource.id));
      await page(journal, [preview.id, row.id, "references"], "Encounter documents", list(links), true);
    });
  }
  const profileSource = source.characterProfiles;
  report.failures.push(...profileSource.issues);
  if (profileSource.profiles.length) {
    await attempt("Private character profiles", async () => {
      if (!env.writeCharacterProfiles) throw Error("Character profiles require Private Vault.");
      const profiles = new Map(profileSource.profiles.map(row => [row.profile.actorId, row]));
      const updates = [];
      let savedProfiles = 0, introductions = 0;
      for (const [id, {actor}] of actors) {
        const row = profiles.get(id);
        updates.push({actor, notes: row ? gapCharacterProfileNotes(preview.id, row) : []});
        if (!row) continue;
        profiles.delete(id);
        savedProfiles++;
        introductions += row.introductions.length;
      }
      if (profiles.size) report.failures.push("Some private character profiles have no installed Actor.");
      await env.writeCharacterProfiles(preview.id, updates);
      report.characterProfiles = savedProfiles;
      report.characterIntroductions = introductions;
      if (introductions) report.notes.push("Player introductions are held in Private Vault for GM review. Recipient-specific Reveal is unavailable for GAP profiles.");
    });
  }
  for (const type of ["JournalEntry", "Actor", "Item", "Scene"]) {
    for (const document of env.list?.(type) ?? []) {
      if (type === "Scene" && document.getFlag(MODULE, "gapMapArchived")) continue;
      const key = document.getFlag(MODULE, "gapEncounter")?.key ?? document.getFlag(MODULE, "gapDocument")?.key;
      let scope;
      try { scope = JSON.parse(key); } catch { continue; }
      if (!Array.isArray(scope) || scope[0] !== preview.id) continue;
      if (type === "Actor" && scope.length === 5 && !checkedAttackActors.has(document.id)) {
        const association = source.actors.get(scope[2]);
        const row = source.actors.get(association?.linkedActorId) ?? association;
        if (row && isActor(row)) await attachAttacks(document, row);
      }
      const root = await folder(type);
      let parent = document.folder;
      while (parent && typeof parent !== "string" && parent.id !== root) parent = parent.folder;
      if ((typeof parent === "string" ? parent : parent?.id) !== root) {
        await attempt(document.name + " folder", () => move(document, root));
      }
    }
  }
  if (trueblood) {
    await attempt("Trueblood Private Vault", async () => {
      if (!env.writeTrueblood) throw Error("Unlock Private Vault to store the Trueblood extension.");
      const journal = env.get("JournalEntry", outcome.adventureId);
      const note = (row, kind, body, title, meta) => gapTruebloodNote(preview.id, row, kind, body, title, meta);
      const figures = [...trueblood.actorIds].map(id => actors.get(id)).filter(Boolean);
      if (figures.length !== trueblood.actorIds.size) report.failures.push("Some private Trueblood Actors were unavailable.");
      const adventureNotes = trueblood.story.map(row => note(row, "story",
        [row.when, row.gmText, row.skipOrDefer && "If skipped: " + row.skipOrDefer].filter(Boolean).join("\n\n"),
        row.title, {chapterId: row.chapterId, anchors: row.anchorIds}));
      const reference = (row, title) => note(row, "reference", JSON.stringify(row, null, 2), title);
      for (const row of allResources.filter(item => item.protectedGuide)) {
        const prior = await gapDestination(env, "JournalEntry", [preview.id, row.id, "resource"]);
        if ([...(prior.existing?.pages?.values() ?? [])].some(page => /#### Optional Trueblood encounter\b/.test(page.text?.content ?? ""))) {
          report.failures.push(row.title + " · Review the earlier journal copy with protected text.");
        }
        adventureNotes.push(note(row, "guide", row.content, row.title, {chapterId: row.chapterId}));
      }
      adventureNotes.push(reference(trueblood.progression, "Gute Trueblood progression"),
        reference(trueblood.catalog, "Trueblood mechanical references"),
        reference(trueblood.artifact, "Trueblood Sword · future artifact"),
        reference(trueblood.attack, "Trueblood Sword · future attack"),
        reference(trueblood.binding, "Trueblood Sword · owner binding"));
      const updated = [{document: journal, notes: adventureNotes}];
      async function protectArt(document, row, path, kind, title) {
        if (!path) return;
        const id = row.id + ":" + kind;
        const attachment = note({id}, "artwork", "", title);
        const saved = await attempt(title, async () => {
          if (!env.prepareTruebloodArt) throw Error("Private artwork storage is unavailable.");
          attachment.attachments = [await env.prepareTruebloodArt(document, attachment.id, path,
            await source.read(path, 8 * 1024 * 1024), title)];
          attachment.gapTrueblood.artworkId = attachment.attachments[0].id;
          return attachment;
        });
        if (saved) {
          updated.find(entry => entry.document === document).notes.push(saved);
          report.privateArtwork++;
        }
      }
      for (const {actor, row} of figures) {
        adventureNotes.push(note(row, "actor", "", row.name, {actorUuid: actor.uuid}));
        const npc = reference(row, row.name + " · Private NPC source");
        const stats = protectedStatSource(row, trueblood.progression);
        if (stats) Object.assign(npc.gapTrueblood, {actorUuid: actor.uuid, stats: {...stats,
          attacks: planAttacks(row).privateAttacks.filter(attack => attack.protectedFixed).map(attack => attack.id).sort()}});
        else report.failures.push(row.name + " · Protected stats could not be validated.");
        updated.push({document: actor, notes: [npc]});
        await protectArt(actor, row, row.portrait, "portrait", row.name + " · Portrait");
        await protectArt(actor, row, row.tokenImage, "token", row.name + " · Token");
      }
      await protectArt(journal, trueblood.artifact, trueblood.artifact.assetPath, "item-image", "Trueblood Sword · Artwork");
      await env.writeTrueblood(updated);
      report.privateStoryBeats = trueblood.story.length;
    });
    report.notes.push("Trueblood NPCs use neutral Actor placeholders. Review starting stats and equipped attacks in Adventures. Defense and the future sword still require protected Genesys support.");
  }
  if (env.applyCampaignInfo) {
    report.campaignInfoUpdated = await attempt("Campaign Info", () => env.applyCampaignInfo(preview.campaignInfo));
  }
  return {...outcome, ...report, status: report.failures.length || report.missingImages || report.protectedAttacks || report.characterIntroductions || report.protectedExtensionPending ? "PARTIAL" : "PASS"};
}
