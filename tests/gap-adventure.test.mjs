import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import test from "node:test";
import {deflateRawSync} from "node:zlib";
import {createGapEncounterBrief, importGapAdventure, previewGap} from "../scripts/gap-preview.mjs";
import {materializeGapEncounter} from "../scripts/gap-materialize.mjs";

const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const options = {systemId: "genesys-vtt", digest};
const encounter = {
  id: "example.encounter.raid", name: "Initial Assault", sceneId: "example.scene", chapterId: "example.chapter",
  participants: [{actorId: "example.actor.goblin", quantity: 3, grouping: "single-minion-group"}],
  gmGuidance: ["<script>GM secret</script>"], sourceRefs: [{source: "Guide", pdfPage: 18}]
};
const bytes = value => Buffer.from(JSON.stringify(value));

function fixture({prefix = "", changed = false, withMap = false, pathChecksums = false, padding = 0, withSupport = false} = {}) {
  const files = {
    "adventure.json": bytes({id: "example", chapters: [{id: "example.chapter", title: "Chapter one"}]}),
    "actors/goblin.json": bytes({
      id: "example.actor.goblin", name: "Goblin Raider", actorType: "minion",
      characteristics: {brawn: 2, agility: 3, intellect: 1, cunning: 2, willpower: 1, presence: 1},
      woundThreshold: 5, soak: 3, defense: {melee: 0, ranged: 0}, groupSkills: ["Melee"],
      attacks: [{name: "Dog Slicer", skill: "Melee", damage: 5, critical: 3, range: "Engaged"}]
    }),
    "chapters/one.json": bytes({id: "example.chapter", title: "Chapter one"}),
    "scenes/festival.json": bytes({id: "example.scene", name: "Festival Square",
      ...(withMap ? {asset: "assets/maps/festival.png"} : {}), grid: {enabled: true, calibration: "required"}}),
    "encounters/raid.json": bytes(encounter)
  };
  if (withSupport) {
    files["actors/support.json"] = bytes([
      {id: "example.npc.host", name: "The Innkeeper", recordKind: "support", folderCategory: "npc", role: "Host"},
      {id: "example.npc.goblin", name: "Goblin Raider", recordKind: "support", folderCategory: "npc", linkedActorId: "example.actor.goblin"}
    ]);
  }
  if (withMap) files["assets/maps/festival.png"] = Buffer.from("map bytes");
  const checksums = Object.entries(files).map(([path, data]) => ({path, bytes: data.length, sha256: digest(data)}));
  files["checksums.json"] = bytes({algorithm: "sha256", files: pathChecksums ?
    Object.fromEntries(checksums.map(({path, sha256}) => [path, sha256])) : checksums});
  files["manifest.json"] = bytes({format: "genesys-adventure-pack", formatVersion: "1.0", id: "example",
    title: "Example", system: {id: "genesys"}, entry: "adventure.json"});
  if (changed) files["encounters/raid.json"][10] ^= 1;
  let offset = 0;
  let directorySize = 0;
  const local = [];
  const directory = [];
  for (const [path, data] of Object.entries(files)) {
    const name = Buffer.from(prefix + path);
    const compressed = deflateRawSync(data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(8, 8);
    header.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(compressed.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    local.push(header, name, compressed);
    directory.push(entry, name);
    offset += header.length + name.length + compressed.length;
    directorySize += entry.length + name.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(directory.length / 2, 8);
  end.writeUInt16LE(directory.length / 2, 10);
  end.writeUInt32LE(directorySize, 12);
  end.writeUInt32LE(offset + padding, 16);
  return new File([...local, new Uint8Array(padding), ...directory, end], "example.gap");
}

test("GAP preview resolves encounter links in root and wrapped ZIPs and preserves group size", async () => {
  const bare = await previewGap(fixture(), options);
  assert.deepEqual(await previewGap(fixture({prefix: "source/"}), options), bare);
  assert.equal(bare.encounters[0].chapterId, "example.chapter");
  assert.equal(bare.encounters[0].chapterTitle, "Chapter one");
  assert.equal(bare.encounters[0].scene, "Festival Square");
  assert.equal(bare.encounters[0].needsCalibration, true);
  assert.deepEqual(bare.encounters[0].participants[0], {
    name: "Goblin Raider", quantity: 3, grouping: "single-minion-group", optional: false
  });
  assert.equal(bare.encounters[0].sources[0].pdfPage, 18);
  assert.deepEqual(bare.warnings, []);
});

test("GAP rejects changed content, unsafe archive paths and other game systems", async () => {
  await assert.rejects(previewGap(fixture({changed: true}), options), /SHA-256/);
  await assert.rejects(previewGap(fixture({prefix: "../"}), options), /Unsafe or duplicate/);
  await assert.rejects(previewGap(fixture(), {...options, systemId: "realm-guard"}), /Genesys/);
});

test("a reviewed GM brief escapes markup, stays private and reuses its stable document", async () => {
  const plan = await previewGap(fixture(), options);
  let canWrite = false;
  const docs = new Map();
  const env = {
    canWrite: () => canWrite, digest, get: id => docs.get(id),
    create: async data => {
      const row = {...data, id: data._id, getFlag: (scope, key) => data.flags[scope][key]};
      docs.set(row.id, row);
      return row;
    }
  };
  await assert.rejects(createGapEncounterBrief(plan, encounter.id, env), /Only a GM/);
  canWrite = true;
  const first = await createGapEncounterBrief(plan, encounter.id, env);
  assert.equal(first.reused, false);
  assert.deepEqual(await createGapEncounterBrief(plan, encounter.id, env), {id: first.id, reused: true});
  const journal = docs.get(first.id);
  assert.deepEqual(journal.ownership, {default: 0});
  assert.equal(journal.flags["adventurers-tome"].access.visibility, "gm");
  assert.match(journal.pages[0].text.content, /&lt;script&gt;GM secret/);
  assert.equal(docs.size, 1);
});

test("full GAP import stages a private map, one three-member Actor, and links on an existing brief", async () => {
  const plan = await previewGap(fixture({withMap: true}), options);
  const documents = new Map();
  let uploads = 0;
  let canWrite = true;
  const env = {
    digest, canWrite: () => canWrite, initializeScene: data => {
      data.levels = [{background: data.background}];
    },
    validateActor: data => assert.equal(data.system.role, "minion"),
    async uploadMap({path}) {
      assert.equal(path, "assets/maps/festival.png");
      uploads++;
      return {path: "worlds/qa/festival.png", width: 1400, height: 900};
    },
    get: (type, id) => documents.get(type + "." + id),
    async create(type, data) {
      const row = {...data, id: data._id, getFlag: (scope, key) => data.flags[scope][key]};
      if (type === "JournalEntry") {
        row.pages = new Map();
        row.createEmbeddedDocuments = async (_type, pages) => pages.map(page => {
          const embedded = {...page, id: page._id, getFlag: (scope, key) => page.flags[scope][key]};
          row.pages.set(page._id, embedded);
          return embedded;
        });
      }
      documents.set(type + "." + data._id, row);
      return row;
    }
  };
  const brief = await createGapEncounterBrief(plan, encounter.id, {
    ...env, get: id => env.get("JournalEntry", id), create: data => env.create("JournalEntry", data)
  });
  await assert.rejects(materializeGapEncounter(plan, encounter.id, {gridSize: 110}, env), /Confirm the map/);
  const first = await materializeGapEncounter(plan, encounter.id, {mapApproved: true, gridSize: 110}, env);
  assert.equal(first.brief.id, brief.id);
  assert.equal(first.actors.length, 1);
  const actor = env.get("Actor", first.actors[0].id);
  assert.deepEqual(actor.system.minionGroup, {members: 3, memberWoundThreshold: 5, casualties: 0, groupSkillIds: ["melee"]});
  assert.equal(actor.system.wounds.threshold, 15);
  assert.equal(actor.items[0].system.damageCharacteristic, "none");
  assert.deepEqual(actor.ownership, {default: 0});
  const scene = env.get("Scene", first.sceneId);
  assert.equal(scene.levels[0].background.src, "worlds/qa/festival.png");
  assert.equal(scene.navigation, false);
  assert.equal(scene.grid.size, 110);
  assert.deepEqual(scene.ownership, {default: 0});
  const journal = env.get("JournalEntry", brief.id);
  assert.match([...journal.pages.values()][0].text.content, /@UUID\[Actor\./);
  assert.match([...journal.pages.values()][0].text.content, /@UUID\[Scene\./);
  await materializeGapEncounter(plan, encounter.id, {mapApproved: false}, env);
  assert.equal(documents.size, 3);
  assert.equal(journal.pages.size, 1);
  assert.equal(uploads, 1);
  canWrite = false;
  await assert.rejects(materializeGapEncounter(plan, encounter.id, {}, env), /Only a GM/);
});

test("whole-adventure import keeps chapter metadata and reuses encounter briefs", async () => {
  const plan = await previewGap(fixture(), options);
  plan.chapters.push({id: "example.future", title: "Future chapter", status: "planned", included: false});
  const docs = new Map();
  const env = {
    digest, canWrite: () => true, get: id => docs.get(id),
    async create(data) {
      const row = {...data, id: data._id, getFlag: (scope, key) => data.flags[scope][key],
        async setFlag(scope, key, value) { data.flags[scope][key] = value; }};
      docs.set(row.id, row);
      return row;
    }
  };
  const first = await importGapAdventure(plan, env);
  assert.equal(first.created, 1);
  assert.equal(docs.size, 2);
  const marker = [...docs.values()].find(doc => doc.getFlag("adventurers-tome", "gapAdventure"));
  assert.equal(marker.getFlag("adventurers-tome", "gapAdventure").chapters[1].included, false);
  assert.deepEqual(marker.ownership, {default: 0});
  const brief = docs.get(first.firstId);
  const oldMarker = brief.getFlag("adventurers-tome", "gapEncounter");
  await brief.setFlag("adventurers-tome", "gapEncounter", {...oldMarker, chapterId: "", chapterTitle: ""});
  const pages = brief.pages;
  assert.deepEqual(await importGapAdventure(plan, env), {created: 0, reused: 1, firstId: first.firstId});
  assert.deepEqual(brief.getFlag("adventurers-tome", "gapEncounter"), oldMarker);
  assert.equal(brief.pages, pages);
  assert.equal(docs.size, 2);
});

test("large archives and path-keyed checksums are read in slices", async () => {
  const blob = fixture({pathChecksums: true, padding: 70 * 1024 * 1024});
  const lengths = [];
  const file = {
    size: blob.size,
    slice(start, end = blob.size) {
      lengths.push(end - start);
      return blob.slice(start, end);
    },
    arrayBuffer() { assert.fail("GAP preview must not read the entire archive."); }
  };
  const result = await previewGap(file, options);
  assert.equal(result.encounters[0].name, "Initial Assault");
  assert.ok(Math.max(...lengths) < 70 * 1024);
  await assert.rejects(previewGap(fixture({pathChecksums: true, changed: true}), options), /SHA-256/);
});

test("one GAP install creates the canonical Actor, encounter group and scene, and resumes without resetting wounds", async () => {
  const {installGapAdventure} = await import("../scripts/gap-install.mjs");
  const plan = await previewGap(fixture({withMap: true, withSupport: true}), options);
  const documents = new Map(), folders = new Map();
  const env = {
    digest, canWrite: () => true, initializeScene() {}, validateActor() {},
    get: (type, id) => documents.get(type + "." + id),
    async folder(type, name, parent) {
      const id = JSON.stringify([type, name, parent]);
      folders.set(id, {id, name, folder: folders.get(parent)});
      return id;
    },
    async uploadImage() { return {path: "worlds/qa/festival.png", width: 900, height: 800}; },
    async create(type, data) {
      const row = {...data, id: data._id, getFlag: (scope, key) => data.flags[scope][key],
        async setFlag(scope, key, value) { data.flags[scope][key] = value; }, async update(patch) { Object.assign(this, patch); }};
      row.pages = new Map();
      row.createEmbeddedDocuments = async (_type, pages) => pages.map(page => {
        row.pages.set(page._id, page);
        page.getFlag = (scope, key) => page.flags[scope][key];
        page.update = async patch => { page.text.content = patch["text.content"]; };
        return page;
      });
      documents.set(type + "." + row.id, row);
      return row;
    }
  };
  const report = await installGapAdventure(plan, env, {uploadMaps: true});
  assert.deepEqual(report.failures, []);
  assert.equal(report.actors, 2);
  assert.equal(report.npcProfiles, 1);
  assert.equal([...documents.values()].filter(row => row.getFlag("adventurers-tome", "gapNpcProfile")).length, 1);
  assert.ok([...folders.values()].some(folder => folder.name === "Nemeses" && folder.folder?.name === "Monsters"));
  assert.equal(report.encounterActors, 1);
  assert.equal(report.missingImages, 2);
  assert.equal(report.scenes, 1);
  const canonical = [...documents.values()].find(row => row.getFlag("adventurers-tome", "gapDocument")?.key === '["example","example.actor.goblin","actor"]');
  assert.match(canonical.folder, /Minions/);
  canonical.system.wounds.value = 3;
  canonical.folder = null;
  const journal = env.get("JournalEntry", report.firstId);
  const root = journal.folder;
  journal.folder = null;
  const count = documents.size;
  const retry = await installGapAdventure(plan, env, {uploadMaps: true});
  assert.deepEqual(retry.failures, []);
  assert.equal(retry.created, 0);
  assert.equal(retry.movedDocuments, 2);
  assert.equal(journal.folder, root);
  assert.match(canonical.folder, /Minions/);
  assert.equal(documents.size, count);
  assert.equal(canonical.system.wounds.value, 3);
  assert.match([...env.get("JournalEntry", report.firstId).pages.values()][0].text.content, /@UUID\[Scene\..+@UUID\[Actor\./);
});
