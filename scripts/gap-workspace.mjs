const ID = "adventurers-tome";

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
  return {scene: links.find(link => link.type === "Scene"), actors: links.filter(link => link.type === "Actor"),
    journals: links.filter(link => link.type === "JournalEntry"), items: links.filter(link => link.type === "Item")};
}

export function readAdventureWorkspace(game, selectedId, Parser) {
  if (!canUseAdventures(game)) return null;
  const groups = new Map();
  const records = new Map();
  for (const journal of game.journal.contents) {
    const marker = journal.getFlag(ID, "gapAdventure");
    if (!marker?.id || !Array.isArray(marker.chapters)) continue;
    groups.set(marker.id, {
      id: marker.id, title: marker.title, chapters: new Map(marker.chapters.map(({id, title, status, included}) => [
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
  if (type === "Scene" && links.scene?.id === id) return game.scenes.get(id)?.view();
  if (type === "Actor" && links.actors.some(actor => actor.id === id)) return game.actors.get(id)?.sheet?.render(true);
  if (type === "Item" && links.items.some(item => item.id === id)) return game.items.get(id)?.sheet?.render(true);
  return false;
}
