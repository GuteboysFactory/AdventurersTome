import {protectedCombatReview} from "./gap-protected-combat.mjs";

const ID = "adventurers-tome";

export function isGapSourceJournal(journal) {
  return journal?.documentName === "JournalEntry" &&
    ["gapWorld", "gapReference", "gapAdventure", "gapEncounter", "gapDocument"]
      .some(flag => Boolean(journal.getFlag(ID, flag)));
}

export function gapSceneIdentity(scene) {
  try {
    const key = JSON.parse(scene?.getFlag?.(ID, "gapDocument")?.key);
    if (Array.isArray(key) && key.length === 3 && key[2] === "scene") return {packId:key[0], sourceId:key[1]};
  } catch { /* Older and non-GAP scenes have no package identity. */ }
  return null;
}

export function keepGapOverview(scene, binding, recordedType) {
  if (typeof binding?.keepOverview === "boolean") return binding.keepOverview;
  const type = recordedType || scene?.getFlag?.(ID, "gapSceneType");
  if (type && type !== "map-reference") return ["hub", "city", "town", "city-map", "city-overview"].includes(type);
  return /[.-](?:city|town)(?:[.-]overview)?$/.test(gapSceneIdentity(scene)?.sourceId ?? "");
}

export function linkedGapMap(game, scene, entry) {
  if (!canUseAdventures(game)) return null;
  const identity = gapSceneIdentity(scene);
  const reference = !scene && entry?.getFlag?.(ID, "gapReference");
  const packId = identity?.packId ?? reference?.packageId;
  if (!packId) return null;
  const journal = game.journal.contents.find(row => row.getFlag(ID, "gapAdventure")?.id === packId);
  const record = journal?.getFlag(ID, "gapAdventure")?.maps?.find(row => row.id === reference?.mapSourceId);
  const binding = journal?.getFlag(ID, "gapMapBindings")?.[scene?.id ?? record?.targetId];
  if (binding?.state !== "geometry-review") return null;
  const imported = game.scenes.get(binding.sceneId);
  return imported && {scene: imported, keepOverview: Boolean(scene && keepGapOverview(scene, binding))};
}

export function canUseAdventures(game) {
  return game?.system?.id === "genesys-vtt" && game.user?.isGM === true;
}

function sourceKey(journal) {
  const marker = journal?.getFlag?.(ID, "gapEncounter");
  try {
    const key = JSON.parse(marker?.key);
    if (!Array.isArray(key) || key.length !== 2 || !key.every(value => typeof value === "string" && value)) return null;
    return {...marker, packageId: key[0]};
  } catch { return null; }
}

function briefContent(journal, Parser) {
  const page = journal.pages.find(page => page.name === "GM encounter brief");
  const content = page?.text?.content ?? "";
  const template = !Parser && document.createElement("template");
  if (template) template.innerHTML = content;
  const body = template?.content ?? new Parser().parseFromString(content, "text/html").body;
  const sections = [];
  let section = null;
  let title = "";
  for (const element of body.children) {
    const text = element.textContent.trim();
    if (!text) continue;
    if (/^H[1-6]$/.test(element.tagName)) {
      section = {title: text, items: []};
      sections.push(section);
    } else if (section) {
      const items = element.matches("ol, ul") ? [...element.children].map(item => item.textContent.trim()) : [text];
      section.items.push(...items.filter(Boolean));
    } else if (!title) title = text;
  }
  return {title, sections};
}

function documentLinks(journal, game) {
  const content = journal.pages.find(page => ["Encounter documents", "Adventure reference"].includes(page.name))?.text?.content ?? "";
  const matches = [...content.matchAll(/@UUID\[(Scene|Actor|JournalEntry|Item)\.([a-zA-Z0-9]+)\]/g)];
  const linked = new Map();
  for (const [uuid, type, id] of matches) {
    const document = {Scene: game.scenes, Actor: game.actors, JournalEntry: game.journal, Item: game.items}[type]?.get(id);
    if (type === "JournalEntry" && !sourceKey(document) && !document?.getFlag?.(ID, "gapReference")) continue;
    if (document) linked.set(uuid, {type, id, name: document.name, img: document.thumb || document.img || ""});
  }
  const links = [...linked.values()];
  let scene = links.find(link => link.type === "Scene");
  let battleMap = null;
  let mapStudio = null;
  const encounter = sourceKey(journal);
  const reference = journal.getFlag(ID, "gapReference");
  const packageId = encounter?.packageId ?? reference?.packageId;
  const mapId = encounter?.mapSourceId ?? reference?.mapSourceId;
  const adventure = packageId && game.journal.contents.find(entry => entry.getFlag(ID, "gapAdventure")?.id === packageId);
  const record = adventure?.getFlag?.(ID, "gapAdventure")?.maps?.find(row => row.id === mapId);
  const targetId = scene?.id ?? record?.targetId;
  const binding = targetId && adventure?.getFlag?.(ID, "gapMapBindings")?.[targetId];
  const imported = binding?.state === "geometry-review" && game.scenes.get(binding.sceneId);
  if (imported) {
    const map = {type: "Scene", id: imported.id, name: imported.name, img: imported.thumb || ""};
    if (scene && keepGapOverview(game.scenes.get(scene.id), binding, record?.type)) battleMap = map;
    else scene = map;
  } else if (targetId && adventure) {
    mapStudio = {journalId: adventure.id, sceneId: targetId};
  }
  return {scene, battleMap, mapStudio, actors: links.filter(link => link.type === "Actor"),
    journals: links.filter(link => link.type === "JournalEntry"), items: links.filter(link => link.type === "Item")};
}

export function readAdventureWorkspace(game, selectedId, Parser, vault) {
  if (!canUseAdventures(game)) return null;
  const groups = new Map();
  const records = new Map();
  const encountersBySource = new Map();
  for (const journal of game.journal.contents) {
    const marker = journal.getFlag(ID, "gapAdventure");
    if (!marker?.id || !Array.isArray(marker.chapters)) continue;
    groups.set(marker.id, {
      id: marker.id, title: marker.title, mapStudioJournalId: journal.id, chapters: new Map(marker.chapters.map(({id, title, status, included}) => [
        id, {id, title, status, planned: !included, encounters: [], sideTracks: []}
      ]))
    });
  }
  for (const journal of game.journal.contents) {
    const marker = sourceKey(journal);
    if (!marker) continue;
    const brief = briefContent(journal, Parser);
    const group = groups.get(marker.packageId) ?? {
      id: marker.packageId, title: marker.campaignTitle || brief.title || marker.packageId, chapters: new Map()
    };
    groups.set(marker.packageId, group);
    const chapterId = marker.chapterId || "";
    const chapter = group.chapters.get(chapterId) ?? {
      id: chapterId, title: marker.chapterTitle || "Imported encounters", encounters: [], sideTracks: []
    };
    group.chapters.set(chapterId, chapter);
    const row = {id: journal.id, name: journal.name, status: marker.status, order: Number.isInteger(marker.order) ? marker.order : Infinity};
    (marker.sideTrack ? chapter.sideTracks : chapter.encounters).push(row);
    if (!marker.sideTrack) encountersBySource.set(marker.key, row);
    records.set(journal.id, {
      id: journal.id, name: journal.name, title: group.title, chapter: chapter.title, sideTrack: marker.sideTrack === true, sections: brief.sections
    });
  }

  for (const journal of game.journal.contents) {
    const marker = journal.getFlag(ID, "gapReference");
    const group = groups.get(marker?.packageId);
    const content = journal.pages.find(page => page.name === "Adventure reference")?.text?.content;
    if (!group || !content) continue;
    const template = !Parser && document.createElement("template");
    if (template) template.innerHTML = content;
    const body = template?.content ?? new Parser().parseFromString(content, "text/html").body;
    const chapter = group.chapters.get(marker.chapterId);
    const container = chapter ?? group;
    container.references ??= [];
    container.references.push({id: journal.id, name: journal.name});
    records.set(journal.id, {id: journal.id, name: journal.name, title: group.title, chapter: chapter?.title,
      reference: true, referenceText: body.querySelector("pre")?.textContent ?? ""});
  }

  if (vault?.allowed()) for (const group of groups.values()) {
    const source = game.journal.get(group.mapStudioJournalId);
    if (!source) continue;
    const notes = vault.notes(source).filter(note => note.gapTrueblood?.packId === group.id);
    for (const note of notes) {
      const row = note.gapTrueblood;
      if (row.kind === "actor") {
        const uuid = /^Actor\.([a-zA-Z0-9]+)$/.exec(row.actorUuid);
        const actor = uuid && game.actors.get(uuid[1]);
        if (actor) {
          const review = protectedCombatReview(vault.notes(actor), actor.uuid);
          (group.privateActors ??= []).push({id: actor.id, name: note.title, combat: review && {
            statsApproved: Boolean(review.revision), ...review.profile,
            attacks: review.attacks.map(({id, title, approved, equipment, profile}) => ({id, title, approved, equipment, profile}))
          }});
        }
        continue;
      }
      if (!["story", "guide"].includes(row.kind)) continue;
      const chapter = group.chapters.get(row.chapterId);
      if (!chapter) continue;
      const anchors = (row.anchors ?? []).map(key => encountersBySource.get(JSON.stringify([group.id, key]))).filter(Boolean);
      (chapter.privateStory ??= []).push({title: note.title, body: note.body, anchors, guide: row.kind === "guide"});
    }
    group.hasPrivateVault = notes.length > 0;
  }
  const adventures = [...groups.values()].sort((a, b) => a.title.localeCompare(b.title)).map(group => ({
    ...group, chapters: [...group.chapters.values()].map(chapter => ({
      ...chapter, encounters: chapter.encounters.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))
    }))
  }));
  const rows = adventures.flatMap(adventure => adventure.chapters.flatMap(chapter => [...chapter.encounters, ...chapter.sideTracks]));
  const selected = records.get(selectedId) ?? records.get(rows[0]?.id);
  if (!selected) return {adventures};
  for (const row of rows) row.selected = row.id === selected.id;
  return {adventures, selected: {...selected, ...documentLinks(game.journal.get(selected.id), game)}};
}

export function openAdventureDocument(game, journalId, type, id) {
  if (!canUseAdventures(game)) return false;
  const journal = game.journal.get(journalId);
  if (!sourceKey(journal) && !journal?.getFlag?.(ID, "gapReference")) return false;
  const links = documentLinks(journal, game);
  if (type === "Scene" && (links.scene?.id === id || links.battleMap?.id === id)) return game.scenes.get(id)?.view();
  if (type === "Actor" && links.actors.some(actor => actor.id === id)) return game.actors.get(id)?.sheet?.render(true);
  if (type === "Item" && links.items.some(item => item.id === id)) return game.items.get(id)?.sheet?.render(true);
  return false;
}
