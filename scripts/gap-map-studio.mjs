import {canUseAdventures, gapSceneIdentity, keepGapOverview} from "./gap-workspace.mjs";

const ID = "adventurers-tome";
const BINDINGS = "gapMapBindings";
const working = new Set();

export function mapStudioAdventure(game, journalId) {
  if (!canUseAdventures(game)) return null;
  const journal = game.journal.get(journalId);
  if (!journal?.getFlag(ID, "gapAdventure")?.id) return null;
  const users = game.users.contents;
  if (Number(journal.ownership?.default) > 0 ||
      users.some(user => !user.isGM && journal.testUserPermission(user, "LIMITED"))) return null;
  return journal;
}

export function mapStudioTargets(game, journal) {
  const adventure = journal.getFlag(ID, "gapAdventure");
  const bindings = journal.getFlag(ID, BINDINGS) ?? {};
  const targets = new Map((adventure.maps ?? []).map(row => [row.targetId, {
    id: row.targetId, name: row.name, type: row.type, sourceId: row.id, binding: bindings[row.targetId] ?? null
  }]));
  for (const scene of game.scenes.contents) {
    const identity = gapSceneIdentity(scene);
    if (identity?.packId !== adventure.id) continue;
    targets.set(scene.id, {...targets.get(scene.id), id:scene.id, name:scene.name, scene,
      sourceId: identity.sourceId, binding: bindings[scene.id] ?? null});
  }
  return [...targets.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function mapStudioProviders(game) {
  if (!canUseAdventures(game)) return [];
  return [...game.packs.values()].filter(pack => pack.documentName === "Scene" &&
    pack.metadata.packageType === "module" && game.modules.get(pack.metadata.packageName)?.active)
    .sort((a, b) => a.title.localeCompare(b.title));
}

export function mapStudioSource(game, packKey, sourceId) {
  const pack = mapStudioProviders(game).find(row => row.collection === packKey);
  if (!pack) throw Error("The selected map library is unavailable.");
  return pack.getDocument(sourceId);
}

export function mapStudioPreview(scene, moduleId) {
  const background = scene.initialLevel?.background?.src ?? scene.background?.src;
  const safeArtwork = [background, ...scene.tiles.map(tile => tile.texture?.src)].find(path =>
    typeof path === "string" && path.startsWith("modules/" + moduleId + "/")
    && !/[\\%?#]/.test(path) && !path.split("/").includes(".."));
  return {
    artwork: safeArtwork,
    walls: scene.walls.size,
    doors: scene.walls.filter(wall => wall.door > 0).length,
    lights: scene.lights.size,
    tiles: scene.tiles.size,
    levels: scene.levels?.size ?? 0
  };
}

export async function openMapStudio(game, journalId, initialTargetId, {Dialog, newId}) {
  const journal = mapStudioAdventure(game, journalId);
  if (!journal) throw Error("Map Studio needs a private adventure journal.");
  const targets = mapStudioTargets(game, journal);
  if (!targets.length) throw Error("Import the adventure's scene records first.");
  const packs = mapStudioProviders(game);
  let choice;
  const result = await Dialog.wait({
    window: {title: "Map Studio"}, position: {width: 620}, modal: true, rejectClose: false,
    content: `<section data-gap-map-picker>
      <div class="form-group"><label for="at-gap-map-target">Adventure scene</label><select id="at-gap-map-target"></select></div>
      <section data-gap-library>
        <div class="form-group"><label for="at-gap-map-pack">Map library</label><select id="at-gap-map-pack"></select></div>
        <div class="form-group"><label for="at-gap-map-search">Find a map</label><input id="at-gap-map-search" type="search"></div>
        <div class="form-group"><label for="at-gap-map-source">Library scene</label><select id="at-gap-map-source"></select></div>
        <label><input type="checkbox" id="at-gap-map-keep-overview"> Keep existing map as an overview</label>
      </section>
      <img data-gap-map-art alt="" hidden style="max-height:260px; width:100%; object-fit:contain;">
      <p data-gap-map-status role="status"></p>
    </section>`,
    buttons: [
      {action: "apply", label: "Import and link", default: true, callback: () => choice ?? null},
      {action: "cancel", label: "Cancel", callback: () => null}
    ],
    render: (_event, dialog) => {
      const root = dialog.element.querySelector("[data-gap-map-picker]");
      if (!root || root.dataset.wired) return;
      root.dataset.wired = "true";
      const target = root.querySelector("#at-gap-map-target");
      const library = root.querySelector("[data-gap-library]");
      const pack = root.querySelector("#at-gap-map-pack");
      const search = root.querySelector("#at-gap-map-search");
      const source = root.querySelector("#at-gap-map-source");
      const keepOverview = root.querySelector("#at-gap-map-keep-overview");
      const art = root.querySelector("[data-gap-map-art]");
      const status = root.querySelector("[data-gap-map-status]");
      const apply = dialog.element.querySelector('button[data-action="apply"]');
      const indices = new Map();
      let revision = 0;
      target.replaceChildren(...targets.map(row => new Option(row.name, row.id)));
      if (targets.some(row => row.id === initialTargetId)) target.value = initialTargetId;
      pack.replaceChildren(...packs.map(row => new Option(row.title, row.collection)));
      pack.closest(".form-group").hidden = packs.length < 2;

      function show(message, action = null, label = "Import and link") {
        status.textContent = message;
        choice = action;
        apply.disabled = !action;
        apply.textContent = label;
      }

      async function refresh({rebuild = false, reset = false} = {}) {
        const request = ++revision;
        const current = targets.find(row => row.id === target.value);
        const binding = current.binding;
        if (reset) keepOverview.checked = Boolean(current.scene && keepGapOverview(current.scene, binding, current.type));
        keepOverview.closest("label").hidden = !current.scene;
        keepOverview.disabled = Boolean(binding) || !current.scene;
        art.hidden = true;
        art.removeAttribute("src");
        if (binding?.state === "geometry-review") {
          library.hidden = true;
          const scene = game.scenes.get(binding.sceneId);
          show(scene ? scene.name + (keepGapOverview(current.scene, binding, current.type) ? " · Battle map" : " · Primary scene")
            + " · Geometry review required" : "The linked world scene is missing.",
            scene ? {targetId: target.value, view: scene.id} : null, "Open map");
          return;
        }
        library.hidden = false;
        const provider = packs.find(row => row.collection === (binding?.packKey ?? pack.value));
        if (binding && provider) pack.value = provider.collection;
        pack.disabled = search.disabled = source.disabled = Boolean(binding) || !provider;
        if (!provider) {
          show(binding ? "The linked map library is unavailable." : "Activate a Foundry scene library to import a map.");
          return;
        }
        show("Loading map…");
        if (!indices.has(provider.collection)) indices.set(provider.collection, provider.getIndex());
        const index = await indices.get(provider.collection);
        if (request !== revision) return;
        if (rebuild) {
          const query = search.value.trim().toLowerCase();
          const maps = [...index.values()].filter(row => row.name.toLowerCase().includes(query) || row._id === binding?.sourceId)
            .sort((a, b) => a.name.localeCompare(b.name));
          const prior = reset ? "" : source.value;
          source.replaceChildren(new Option(maps.length ? "Choose a map" : "No matching maps", ""),
            ...maps.map(row => new Option(row.name, row._id)));
          const matching = maps.filter(row => row.name.trim().toLowerCase() === current.name.trim().toLowerCase());
          const automatic = matching.length === 1 ? matching[0]._id : "";
          const preferred = binding?.sourceId || prior || automatic;
          if (maps.some(row => row._id === preferred)) source.value = preferred;
        }
        if (!source.value) {
          show("Select a library scene for its preview.");
          return;
        }
        const sourceId = source.value;
        const scene = await mapStudioSource(game, provider.collection, sourceId);
        if (request !== revision) return;
        if (!scene) throw Error("The selected library scene is missing.");
        const review = mapStudioPreview(scene, provider.metadata.packageName);
        if (review.artwork) {
          art.src = review.artwork;
          art.alt = scene.name;
          art.hidden = false;
        }
        show(`Walls ${review.walls} · Doors ${review.doors} · Lights ${review.lights} · Tiles ${review.tiles}` +
          (review.levels ? ` · Levels ${review.levels}` : "") + " · Review player vision before activation.",
        {targetId: target.value, packKey: provider.collection, sourceId, keepOverview: keepOverview.checked},
        keepOverview.checked ? "Add battle map" : current.scene ? "Use as primary map" : "Import map");
      }

      function update(options) {
        const pending = refresh(options);
        const request = revision;
        void pending.catch(error => { if (request === revision) show(error.message); });
      }
      target.addEventListener("change", () => { search.value = ""; update({rebuild: true, reset: true}); });
      pack.addEventListener("change", () => { search.value = ""; update({rebuild: true, reset: true}); });
      search.addEventListener("input", () => update({rebuild: true}));
      source.addEventListener("change", () => update());
      keepOverview.addEventListener("change", () => update());
      update({rebuild: true, reset: true});
    }
  });
  if (!result) return false;
  const authorized = mapStudioAdventure(game, journalId);
  if (!authorized) throw Error("The adventure journal is unavailable.");
  if (result.view) {
    const target = mapStudioTargets(game, authorized).find(row => row.id === result.targetId);
    const binding = target?.binding;
    if (binding?.state !== "geometry-review" || binding.sceneId !== result.view) throw Error("The map link changed.");
    if (game.users.activeGM?.id === game.user.id) await archiveReplacedMap(game, target, binding);
    await game.scenes.get(result.view)?.view();
    return false;
  }
  await bindAdventureMap(game, {...result, journalId, newId});
  return true;
}

function assertActiveGm(game, journalId) {
  const journal = mapStudioAdventure(game, journalId);
  if (!journal || game.users.activeGM?.id !== game.user.id) throw Error("The active GM must use a private adventure journal.");
  return journal;
}

async function archiveReplacedMap(game, target, binding) {
  if (!target.scene || keepGapOverview(target.scene, binding, target.type) || target.scene.getFlag(ID, "gapMapArchived")) return;
  const parent = target.scene.folder?.id ?? null;
  let folder = game.folders.find(row => row.type === "Scene" && (row.folder?.id ?? null) === parent
    && row.getFlag(ID, "gapMapArchive"));
  if (!folder) {
    folder = await game.folders.documentClass.create({
      name: "Replaced maps", type: "Scene", folder: parent,
      flags: {[ID]: {gapMapArchive: true}}
    });
  }
  await target.scene.update({
    folder: folder.id, navigation: false,
    ["flags." + ID + ".gapMapArchived"]: {folder:parent, navigation:target.scene.navigation}
  });
}

export async function bindAdventureMap(game, {journalId, targetId, packKey, sourceId, keepOverview, newId}) {
  const journal = assertActiveGm(game, journalId);
  const lock = game.world.id + ":" + targetId;
  if (working.has(lock)) throw Error("This map is already being imported.");
  working.add(lock);
  try {
    const target = mapStudioTargets(game, journal).find(row => row.id === targetId);
    if (!target) throw Error("The selected adventure scene is unavailable.");
    const pack = mapStudioProviders(game).find(row => row.collection === packKey);
    if (target.binding) {
      if (target.binding.packKey !== packKey || target.binding.sourceId !== sourceId) {
        throw Error("This adventure scene already has a reviewed map selection.");
      }
      const current = game.scenes.get(target.binding.sceneId);
      if (current) {
        if (target.binding.state === "pending") {
          if (current._stats?.compendiumSource !== "Compendium." + packKey + ".Scene." + sourceId) {
            throw Error("The reserved world scene ID is already in use.");
          }
          await archiveReplacedMap(game, target, target.binding);
          await journal.update({["flags." + ID + "." + BINDINGS + "." + targetId + ".state"]: "geometry-review"});
        }
        return current;
      }
      if (target.binding.state !== "pending") throw Error("The previously bound world scene is missing.");
    }
    if (!pack) throw Error("The selected map library is unavailable.");
    const source = await mapStudioSource(game, packKey, sourceId);
    if (!source) throw Error("The selected library scene is missing.");
    assertActiveGm(game, journalId);
    const binding = target.binding ?? {
      gapSceneId: target.sourceId, packKey, sourceId, sceneId: newId(),
      providerVersion: game.modules.get(pack.metadata.packageName)?.version || "",
      keepOverview: Boolean(target.scene && (keepOverview ?? keepGapOverview(target.scene, null, target.type))),
      state: "pending"
    };
    if (!target.binding) {
      await journal.update({["flags." + ID + "." + BINDINGS + "." + targetId]: binding});
    }
    assertActiveGm(game, journalId);
    const adventure = journal.getFlag(ID, "gapAdventure");
    let folderId = target.scene?.folder?.id ?? null;
    if (!target.scene) {
      let folder = game.folders.find(row => row.type === "Scene" && row.name === adventure.title && !row.folder);
      if (!folder) folder = await game.folders.documentClass.create({name:adventure.title, type:"Scene"});
      folderId = folder.id;
    }
    const scene = await game.scenes.importFromCompendium(pack, sourceId, {
      _id: binding.sceneId,
      folder: folderId,
      active: false, navigation: false, ownership: {default: 0}
    }, {keepId: true, renderSheet:false});
    if (scene.id !== binding.sceneId) throw Error("Foundry did not retain the reserved world scene ID.");
    assertActiveGm(game, journalId);
    await archiveReplacedMap(game, target, binding);
    await journal.update({["flags." + ID + "." + BINDINGS + "." + targetId + ".state"]: "geometry-review"});
    return scene;
  } finally { working.delete(lock); }
}
