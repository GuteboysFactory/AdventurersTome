import {escapeGapHtml, getGapAdventureSource, importGapAdventure} from "./gap-preview.mjs";
import {gapDestination, prepareGapAdversary} from "./gap-materialize.mjs";

const MODULE = "adventurers-tome";
const roles = {minion: "Minions", rival: "Rivals", nemesis: "Nemeses"};

function actorFolders(actor, title) {
  const role = roles[actor.genesysRole ?? actor.actorType];
  const parts = typeof actor.folderPath === "string" ? actor.folderPath.split("/").map(part => part.trim()) : [];
  if (parts[0] === title) parts.shift();
  if (parts.length <= 2 && parts.length && parts.every(part => part && part !== "." && part !== "..")) return parts;
  return actor.folderCategory === "monster" ? ["Monsters", role] : [role];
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

export async function installGapAdventure(preview, env, {uploadMaps = false} = {}) {
  const source = getGapAdventureSource(preview);
  if (!env.canWrite() || !source) throw Error("Preview the GAP again as a GM in Genesys VTT.");
  const resources = await source.readResources();
  const report = {
    actors: 0, encounterActors: 0, scenes: 0, items: 0, references: 0, portraits: 0, tokens: 0,
    reusedDocuments: 0, missingImages: 0, preparation: 0, support: 0, failures: [], notes: []
  };
  const assets = new Map(), actors = new Map(), scenes = new Map(), folders = new Map(), actorGuidance = new Map();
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
  async function image(path, kind) {
    if (typeof path !== "string" || !path.startsWith("assets/" + kind + "/") || !/\.(png|jpe?g|webp|avif)$/i.test(path)) throw Error("Invalid GAP " + kind + " path.");
    if (!assets.has(path)) assets.set(path, env.uploadImage(path, await source.read(path, 64 * 1024 * 1024)));
    try { return await assets.get(path); }
    catch (error) { assets.delete(path); throw error; }
  }
  async function actorArt(row) {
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
  async function installActor(row, count, scope, parts, art) {
    const dest = await gapDestination(env, "Actor", scope);
    const data = prepareGapAdversary(row, count);
    data.folder = await folder("Actor", parts);
    if (art.portrait) data.img = art.portrait;
    if (art.tokenImage) data.prototypeToken = {texture: {src: art.tokenImage}};
    data.flags = {[MODULE]: {gapActorArt: art}};
    if (!dest.existing) {
      env.validateActor(data);
      env.progress?.("Saving Actor · " + row.name);
      return dest.create(data);
    }
    report.reusedDocuments++;
    const existing = dest.existing;
    const previous = existing.getFlag(MODULE, "gapActorArt") ?? {};
    const update = {};
    if (art.portrait && (existing.img === previous.portrait || !existing.img || existing.img === "icons/svg/mystery-man.svg")) update.img = art.portrait;
    const tokenSrc = existing.prototypeToken?.texture?.src;
    if (art.tokenImage && (tokenSrc === previous.tokenImage || !tokenSrc || tokenSrc === "icons/svg/mystery-man.svg")) update["prototypeToken.texture.src"] = art.tokenImage;
    if (Object.keys(update).length) {
      checkAccess();
      await existing.update({...update, ["flags." + MODULE + ".gapActorArt"]: {...previous,
        ...(update.img ? {portrait: art.portrait} : {}),
        ...(update["prototypeToken.texture.src"] ? {tokenImage: art.tokenImage} : {})}});
    }
    return existing;
  }

  for (const row of source.actors.values()) {
    if (row.recordKind === "support" || !row.actorType && !row.genesysRole) continue;
    await attempt(row.name, async () => {
      const art = await actorArt(row);
      const actor = await installActor(row, 1, [preview.id, row.id, "actor"], actorFolders(row, preview.title), art);
      actors.set(row.id, {actor, row, art});
      if (row.abilities?.length || row.talents?.length) {
        const id = row.id + ":guidance";
        resources.push({group: "actor-guidance", id, title: row.name + " · GM guidance",
          abilities: row.abilities, talents: row.talents, links: ["Actor." + actor.id]});
        actorGuidance.set(row.id, id);
      }
      report.actors++;
    });
  }
  for (const row of source.actors.values()) {
    if (row.recordKind !== "support" && (row.actorType || row.genesysRole)) continue;
    report.support++;
    const linked = actors.get(row.linkedActorId)?.actor;
    if (row.linkedActorId && !linked) report.failures.push(row.name + " · missing linked Actor " + row.linkedActorId);
    resources.push({...row, group: "support", ...(linked ? {links: ["Actor." + linked.id]} : {})});
  }

  for (const row of source.scenes.values()) {
    await attempt(row.name, async () => {
      const dest = await gapDestination(env, "Scene", [preview.id, row.id, "scene"]);
      const needsPreparation = row.sceneReadiness?.state !== "ready" || row.grid?.calibration === "required";
      const media = uploadMaps && row.asset && !(env.sceneBackground?.(dest.existing) ?? dest.existing?.background?.src) ?
        await attempt(row.name + " map", () => image(row.asset, "maps")) : null;
      const gridSize = row.grid?.size;
      const gridReady = row.grid?.enabled && Number.isInteger(gridSize) && gridSize >= 50 && gridSize <= 400;
      const stage = needsPreparation || !media || (row.grid?.enabled && !gridReady);
      const data = {
        name: row.name, width: media?.width || 1200, height: media?.height || 900,
        ...(media ? {background: {src: media.path}} : {}),
        folder: await folder("Scene"), active: false, navigation: false, ownership: {default: 0},
        grid: !stage && gridReady ? {type: 1, size: gridSize, distance: row.grid.distance || 1, units: row.grid.units ?? ""} : {type: 0}, flags: {[MODULE]: {gapScenePreparation: stage, gapBulkInstalled: true}}
      };
      if (dest.existing) {
        report.reusedDocuments++;
        if (media && dest.existing.getFlag(MODULE, "gapScenePreparation")) {
          await env.repairSceneBackground(dest.existing, data);
        }
      } else {
        env.initializeScene(data);
      }
      const scene = await dest.create(data);
      scenes.set(row.id, scene);
      report.scenes++;
      if (scene.getFlag(MODULE, "gapScenePreparation")) report.preparation++;
    });
  }
  if (!uploadMaps && [...source.scenes.values()].some(row => row.asset)) report.notes.push("Map files omitted. Approve the map option to attach them in one pass.");

  const items = new Map();
  for (const row of resources.filter(row => row.group === "items")) {
    await attempt(resourceTitle(row), async () => {
      const dest = await gapDestination(env, "Item", [preview.id, row.id, "item"]);
      if (dest.existing) report.reusedDocuments++;
      items.set(row.id, await dest.create(itemData(row, await folder("Item"))));
      report.items++;
    });
  }
  if (report.items) report.notes.push("Package items with descriptive rules are installed as Genesys gear references.");

  const briefs = new Map();
  const outcome = await importGapAdventure(preview, {
    ...env, get: id => env.get("JournalEntry", id),
    create: async data => env.create("JournalEntry", {...data, folder: await folder("JournalEntry")}),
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
      if (dest.existing) report.reusedDocuments++;
      const journal = await dest.create({
        name: resourceTitle(row), folder: await folder("JournalEntry", ["Adventure references"]),
        ownership: {default: 0}, flags: {[MODULE]: {gapReference: {
          packageId: preview.id, chapterId: row.chapterId || "", group: row.group
        }}}
      });
      documents.set(row.id, journal);
      if (!targets.has(row.id)) targets.set(row.id, "JournalEntry." + journal.id);
      report.references++;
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
      "<pre>" + escapeGapHtml(referenceText(row)) + "</pre>" + list(references)));
  }

  for (const row of source.encounters.values()) {
    const journal = briefs.get(row.id);
    if (!journal) continue;
    await attempt(row.name + " links", async () => {
      const links = [];
      const scene = scenes.get(row.sceneId);
      if (scene) links.push("Scene." + scene.id);
      else if (row.sceneId) report.failures.push(row.name + " · missing Scene " + row.sceneId);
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
          const actor = legacy || (count > 1 ?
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
  return {...outcome, ...report, status: report.failures.length || report.missingImages || report.preparation || report.notes.length ? "PARTIAL" : "PASS"};
}
