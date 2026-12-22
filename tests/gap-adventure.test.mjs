import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import test from "node:test";
import {deflateRawSync} from "node:zlib";
import {createGapEncounterBrief, importGapAdventure, previewGap} from "../scripts/gap-preview.mjs";
import {materializeGapEncounter} from "../scripts/gap-materialize.mjs";
import {embedGapTalents, planGapTalents, saveGapTalentReferences} from "../scripts/gap-talents.mjs";
import {createPrivateVaultStore} from "../scripts/private-vault-store.mjs";
import {mergeGapCharacterProfileNotes} from "../scripts/gap-character-profiles.mjs";
import {createGenesysPrivateNpc} from "../scripts/genesys-private-npc.mjs";
import {planGapAttacks, protectGapAttacks} from "../scripts/gap-attacks.mjs";

const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const options = {systemId: "genesys-vtt", digest};
const encounter = {
  id: "example.encounter.raid", name: "Initial Assault", sceneId: "example.scene", chapterId: "example.chapter",
  participants: [{actorId: "example.actor.goblin", quantity: 3, grouping: "single-minion-group"}],
  gmGuidance: ["<script>GM secret</script>"], sourceRefs: [{source: "Guide", pdfPage: 18}]
};
const bytes = value => Buffer.from(JSON.stringify(value));

test("private NPC bridge keeps assignments in their own sections and checks the session before looking up an NPC", async () => {
  const npc = {id: "aldern", uuid: "Actor.aldern", visibility: "gm-private"};
  const definitions = new Map([
    ["infection", {name: "Ghoul Infection", visibility: "gm-private", system: {notes: "Manual note"},
      mechanicalSpecification: {eventRules: [{operation: "review only"}]}}],
    ["profile", {name: "Encounter Profile", visibility: "gm-private", mechanicalCategory: "GM Reference"}]
  ]);
  const assignments = new Map([[npc.id, [
    {id: "assigned-infection", talentId: "infection", sourceAbilityIndex: 0, assignmentVisibility: "gm-private"},
    {id: "assigned-profile", talentId: "profile", assignmentVisibility: "gm-private"}
  ]]]);
  const plan = planGapTalents(npc, {definitions, assignments});
  assert.deepEqual(plan.items, []);

  let notes;
  await saveGapTalentReferences(npc, plan.references, {digest, canWrite: () => true,
    writeTalentReferences: (_npc, rows) => { notes = rows; }});
  let owner = "gm", unlocked = true, lookups = 0, reads = 0, listener;
  const bridge = createGenesysPrivateNpc({
    session: () => owner,
    resolveActor: ref => { lookups++; return ref.actorUuid === npc.uuid ? npc : null; },
    vault: () => vault,
    watch: callback => { listener = callback; return () => { listener = null; }; }
  });
  const vault = {allowed: () => unlocked, notes: () => { reads++; return notes; }};
  const ref = {actorUuid: npc.uuid};
  assert.deepEqual(await bridge.read(ref, "abilities"), {status: "ok", actorUuid: npc.uuid, entries: [{
    assignmentId: "assigned-infection", definitionId: "infection", title: "Ghoul Infection",
    text: "Manual note", rank: 1, enabled: true, use: "manual-review"
  }]});
  assert.equal((await bridge.read(ref, "gmInstructions")).entries[0].use, "gm-reference");
  assert.deepEqual((await bridge.read(ref, "talents")).entries, []);
  assert.deepEqual(await bridge.read({actorUuid: "Actor.missing"}, "abilities"), {status: "not-found"});
  const expectedLookups = lookups, expectedReads = reads;

  const signals = [];
  const unsubscribe = bridge.subscribe((...args) => signals.push(args));
  unlocked = false;
  listener("adventurersTomeVaultLockChanged");
  assert.deepEqual(await bridge.read(ref, "abilities"), {status: "unavailable"});
  unlocked = true;
  listener("pagehide");
  assert.deepEqual(await bridge.read(ref, "abilities"), {status: "unavailable"});
  listener("pageshow");
  owner = null;
  listener("updateUser");
  assert.deepEqual(await bridge.read(ref, "abilities"), {status: "unavailable"});
  assert.deepEqual(await bridge.read({actorUuid: "Actor.missing"}, "abilities"), {status: "unavailable"});
  assert.deepEqual([lookups, reads], [expectedLookups, expectedReads]);
  assert.deepEqual(signals, [[], [], [], []]);
  unsubscribe();
  assert.equal(listener, null);
});

test("RC14 private references stay readable without offering attack authorization", async () => {
  const actor = {uuid:"Actor.stable"};
  const vault = {allowed:() => true, notes:() => [
    {id:"attack-note", title:"Private attack", body:"Manual", gapAttack:JSON.stringify({sourceId:"attack",referenceOnly:true})},
    {id:"reference-note", title:"Introduction for GM review", body:"Private", gapTrueblood:{kind:"reference",sourceId:"intro"}}
  ]};
  const bridge = createGenesysPrivateNpc({vault:() => vault,session:() => "gm",resolveActor:async () => actor});
  const {entries} = await bridge.read({actorUuid:actor.uuid},"gmInstructions");
  assert.deepEqual(entries.map(row => [row.assignmentId,row.definitionId,row.use]),
    [["attack-note","attack","gm-reference"],["reference-note","intro","gm-reference"]]);
});

test("GAP talent assignments deduplicate across source forms and keep GM guidance off the Actor", async () => {
  const actor = {
    id: "npc",
    talentRefs: ["native", "custom", "unresolved"],
    talents: [{talentId:"native", rank:2, visibility:"public"}, {talentId:"custom",visibility:"public"}],
    abilities: [{mechanicsRef:{talentId:"guidance"}}, {mechanicsRef:{talentId:"custom"}}],
    items: [],
    async createEmbeddedDocuments(_type, items) {
      this.items.push(...items);
      return items;
    }
  };
  const catalog = {
    definitions: new Map([
      ["custom", {name:"Custom", mechanicalCategory:"Passive", visibility:"public",
        system:{tier:2, rules:[{source:"must not run"}], notes:"Private mechanics"},
        mechanicalSpecification:{eventRules:[{operation:"check-modifier"}]}}],
      ["guidance", {name:"Encounter Profile", mechanicalCategory:"GM Reference", system:{notes:"Private story"}}]
    ]),
    assignments: new Map([["npc", [{talentId:"custom"}, {talentId:"guidance"}]]])
  };
  const native = new Map([["native", {label:"Native", ranked:true, rules:[{id:"system-rule"}]}]]);
  const plan = planGapTalents(actor, catalog, native);
  assert.deepEqual(plan.missing, ["unresolved"]);
  assert.deepEqual(plan.items.map(item => [item.name, item.system.rank, item.system.rules.length, item.system.notes]),
    [["Native", 2, 1, ""], ["Custom", 1, 0, ""]]);
  assert.deepEqual(plan.references.map(ref => ref.notes), ["Private mechanics", "Private story"]);
  catalog.definitions.get("custom").visibility = "gm-private";
  const protectedPlan = planGapTalents(actor, catalog, native);
  assert.equal(protectedPlan.protectedTalents,1);
  assert.deepEqual(protectedPlan.items.map(item => item.name), ["Native"]);
  assert.equal(protectedPlan.references[0].item.system.sourceId, "custom");
  const env = {digest, canWrite:()=>true, isPrivateDocument:()=>false};
  assert.deepEqual(await embedGapTalents(actor, plan, env), {created:0, blocked:true});
  await assert.rejects(saveGapTalentReferences({}, plan.references, env), /Private Vault/);
  env.isPrivateDocument = () => true;
  assert.equal((await embedGapTalents(actor, plan, env)).created,2);
  actor.items[0].system.rank = 3;
  assert.equal((await embedGapTalents(actor, plan, env)).created,0);
  assert.equal(actor.items[0].system.rank,3);
});

function fixture({prefix = "", changed = false, withMap = false, pathChecksums = false, padding = 0, withSupport = false,
  privateAttack = false, gear = false, requireMechanics = false, biography = "", campaignPresentation, projection} = {}) {
  const files = {
    "adventure.json": bytes({id: "example", subtitle: "GM-only subtitle", playerFacingText: "Editorial note",
      campaignPresentation, chapters: [{id: "example.chapter", title: "Chapter one"}]}),
    "actors/goblin.json": bytes({
      id: "example.actor.goblin", name: "Goblin Raider", actorType: "minion", visibility: "public",
      ...(gear ? {portrait: "assets/portraits/goblin.png", tokenImage: "assets/tokens/goblin.png"} : {}),
      characteristics: {brawn: 2, agility: 3, intellect: 1, cunning: 2, willpower: 1, presence: 1},
      woundThreshold: 5, soak: 3, defense: {melee: 0, ranged: 0}, groupSkills: ["Melee"],
      attacks: [{name: "Dog Slicer", skill: "Melee", damage: 5, critical: 3, range: "Engaged", visibility: "public",
        ...(privateAttack ? {itemRef: "example.attack.slicer"} : {})}]
    }),
    "chapters/one.json": bytes({id: "example.chapter", title: "Chapter one"}),
    "scenes/festival.json": bytes({id: "example.scene", name: "Festival Square",
      ...(withMap ? {asset: "assets/maps/festival.png"} : {}), grid: {enabled: true, calibration: "required"}}),
    "encounters/raid.json": bytes(encounter)
  };
  if (gear) {
    files["items/pack.json"] = bytes({id: "example.item.pack", name: "Pack", rulesText: "Description",
      ...(requireMechanics ? {importPolicy: {requiresMechanicalImport: true}} : {})});
    files["assets/portraits/goblin.png"] = Buffer.from("portrait");
    files["assets/tokens/goblin.png"] = Buffer.from("token");
  }
  if (privateAttack) files["items/actor-attacks/slicer.json"] = bytes({
    id: "example.attack.slicer", stableAttackId: "example.attack.slicer", ownerActorId: "example.actor.goblin",
    name: "Dog Slicer", visibility: "gm-private", embeddedOnly: true,
    attackProfile: {skill: "Melee", damage: 5, critical: 3, range: "Engaged", qualities: ["Vicious 1"]},
    attackMechanics: {weaponQualities: [{id: "vicious", rank: 1}]}
  });
  if (withSupport) {
    files["actors/support.json"] = bytes([
      {id: "example.npc.host", name: "The Innkeeper", recordKind: "support", folderCategory: "npc", role: "Host"},
      {id: "example.npc.goblin", name: "Goblin Raider", recordKind: "support", folderCategory: "npc", linkedActorId: "example.actor.goblin"}
    ]);
  }
  if (withMap) files["assets/maps/festival.png"] = Buffer.from("map bytes");
  const actorId = "example.actor.goblin", profileId = "example.profile.goblin", fieldId = profileId + ".biography";
  const visibility = {visibility: "gm-private", defaultVisible: false, revealPolicy: "never", rawActorProjectionAllowed: false};
  const contractVersion = "2.0-rc10", index = "character-profiles/index.json";
  if (biography) {
    const path = "character-profiles/profiles/goblin.json", introId = profileId + ".introduction";
    files[index] = bytes({...visibility, contractVersion, profiles: [{actorId, profileId, path}]});
    files[path] = bytes({...visibility, actorId, id: profileId, biographyFieldId: fieldId,
      records: [{...visibility, id: fieldId, fieldKey: "biography", label: "Creature Lore", text: biography}],
      knownInformationRefs: [introId]});
    files["character-profiles/reveal/goblin.json"] = bytes({
      actorId, profileId, id: introId, recordKind: "character-known-information",
      visibility: "player-revealable", defaultVisible: false, revealPolicy: "gm-controlled",
      requiresGMApproval: true, recipientScope: "explicit-recipients", rawActorProjectionAllowed: false,
      playerPayload: {title: "Goblin", text: "A visible goblin.", images: []}
    });
  }
  const checksums = Object.entries(files).map(([path, data]) => ({path, bytes: data.length, sha256: digest(data)}));
  files["checksums.json"] = bytes({algorithm: "sha256", files: pathChecksums ?
    Object.fromEntries(checksums.map(({path, sha256}) => [path, sha256])) : checksums});
  files["manifest.json"] = bytes({format: "genesys-adventure-pack", formatVersion: "1.0", id: "example",
    title: "Example", system: {id: "genesys"}, entry: "adventure.json", ...projection,
    ...(biography ? {characterProfileContract: {index, contractVersion,
      requiredCapability: "private-character-profile-projection-v2.0"}} : {})});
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

test("packages requiring Standard/Protected projection cannot reach a legacy importer", async () => {
  const blob = fixture({projection: {contractVersion: "2.3.0-rc14",
    standardPlayContract: {version: "2.1.0-rc12"},
    rc14ReleaseContract: {version: "1.0-rc14"}}});
  const preview = await previewGap(blob, options);
  assert.equal(preview.projected, true);
  assert.equal(preview.referenceReady, false);
  assert.equal(preview.encounters, undefined);

  const environment = new Proxy({canWrite: () => true}, {
    get(state, key) {
      if (Object.hasOwn(state, key)) return state[key];
      assert.fail("Import reached an environment operation: " + key);
    }
  });
  const {installGapAdventure} = await import("../scripts/gap-install.mjs");
  const calls = [
    () => installGapAdventure(preview, environment),
    () => importGapAdventure(preview, environment),
    () => createGapEncounterBrief(preview, "example.encounter.raid", environment),
    () => materializeGapEncounter(preview, "example.encounter.raid", {}, environment)
  ];
  for (const run of calls) await assert.rejects(run, /projection contract/);
});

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

test("encounter import creates a three-member Actor and preserves its map identity without creating a Scene", async () => {
  const plan = await previewGap(fixture({withMap: true}), options);
  const documents = new Map();
  let canWrite = true;
  const env = {
    digest, canWrite: () => canWrite,
    validateActor: data => assert.equal(data.system.role, "minion"),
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
  const first = await materializeGapEncounter(plan, encounter.id, {}, env);
  assert.equal(first.brief.id, brief.id);
  assert.equal(first.actors.length, 1);
  const actor = env.get("Actor", first.actors[0].id);
  assert.deepEqual(actor.system.minionGroup, {members: 3, memberWoundThreshold: 5, casualties: 0, groupSkillIds: ["melee"]});
  assert.equal(actor.system.wounds.threshold, 15);
  assert.equal(actor.items[0].system.damageCharacteristic, "none");
  assert.deepEqual(actor.ownership, {default: 0});
  const journal = env.get("JournalEntry", brief.id);
  assert.match([...journal.pages.values()][0].text.content, /@UUID\[Actor\./);
  assert.equal(journal.getFlag("adventurers-tome", "gapEncounter").mapSourceId, "example.scene");
  assert.doesNotMatch([...journal.pages.values()][0].text.content, /@UUID\[Scene\./);
  await materializeGapEncounter(plan, encounter.id, {}, env);
  assert.equal(documents.size, 2);
  assert.equal(journal.pages.size, 1);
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
  assert.deepEqual(await importGapAdventure(plan, env), {created: 0, reused: 1, firstId: first.firstId, adventureId: first.adventureId});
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

test("one GAP install registers maps and creates canonical Actors, and resumes without resetting wounds", async () => {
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
  const report = await installGapAdventure(plan, env);
  assert.equal(report.campaignInfoUpdated, undefined);
  assert.deepEqual(plan.campaignInfo, {campaignTitle: "Example"});
  assert.deepEqual(report.failures, []);
  assert.equal(report.actors, 2);
  assert.equal(report.npcProfiles, 1);
  assert.equal([...documents.values()].filter(row => row.getFlag("adventurers-tome", "gapNpcProfile")).length, 1);
  assert.ok([...folders.values()].some(folder => folder.name === "Nemeses" && folder.folder?.name === "Monsters"));
  assert.equal(report.encounterActors, 1);
  assert.equal(report.missingImages, 2);
  assert.equal(report.maps, 1);
  assert.ok(![...documents.keys()].some(key => key.startsWith("Scene.")));
  const adventure = [...documents.values()].find(doc => doc.getFlag("adventurers-tome", "gapAdventure"));
  assert.match(adventure.getFlag("adventurers-tome", "gapAdventure").maps[0].targetId, /^[0-9a-f]{16}$/);
  const canonical = [...documents.values()].find(row => row.getFlag("adventurers-tome", "gapDocument")?.key === '["example","example.actor.goblin","actor"]');
  assert.match(canonical.folder, /Minions/);
  canonical.system.wounds.value = 3;
  canonical.folder = null;
  const journal = env.get("JournalEntry", report.firstId);
  const root = journal.folder;
  journal.folder = null;
  const count = documents.size;
  const retry = await installGapAdventure(plan, env);
  assert.deepEqual(retry.failures, []);
  assert.equal(retry.created, 0);
  assert.equal(retry.movedDocuments, 2);
  assert.equal(journal.folder, root);
  assert.match(canonical.folder, /Minions/);
  assert.equal(documents.size, count);
  assert.equal(canonical.system.wounds.value, 3);
  assert.match([...env.get("JournalEntry", report.firstId).pages.values()][0].text.content, /@UUID\[JournalEntry\..+@UUID\[Actor\./);

  const {status: pass, notes} = await installGapAdventure(await previewGap(fixture({gear: true}), options), env);
  assert.equal(pass, "PASS");
  assert.equal(notes.length, 1);
  const publicPreview = await previewGap(fixture({gear: true, campaignPresentation: {
    visibility: "player-public", defaultVisible: true, welcomeTitle: "Welcome to the festival"
  }}), options);
  const closedPreview = await previewGap(fixture({campaignPresentation: {
    visibility: "player-public", defaultVisible: true, revealPolicy: "never", welcomeText: "Keep private"
  }}), options);
  assert.deepEqual(closedPreview.campaignInfo, {campaignTitle: "Example"});
  const publicReport = await installGapAdventure(publicPreview, {...env, applyCampaignInfo(info) {
    assert.deepEqual(info, {campaignTitle: "Example", welcomeTitle: "Welcome to the festival"});
    return Object.keys(info).length;
  }});
  assert.equal(publicReport.campaignInfoUpdated, 2);
  const missingMechanics = await installGapAdventure(await previewGap(fixture({gear: true, requireMechanics: true}), options), env);
  assert.equal(missingMechanics.status, "PARTIAL");
  assert.match(missingMechanics.failures.join(), /Pack · Required mechanics/);

  const settings = new Map();
  let activeGm = true, writes = 0;
  const vault = createPrivateVaultStore({
    owner: () => activeGm ? "GM" : "player", allowed: () => activeGm, canonical: actor => actor,
    read: key => settings.get(key), write: (key, value) => { settings.set(key, value); writes++; }
  });
  canonical.uuid = "Actor." + canonical.id;
  canonical.documentName = "Actor";
  env.writeCharacterProfiles = (packId, updates) => vault.saveNotesBatch(updates.map(({actor, notes}) => ({
    source: actor, update: current => mergeGapCharacterProfileNotes(packId, current, notes)
  })));
  const profilePreview = await previewGap(fixture({gear: true, biography: "A secret history."}), options);
  assert.doesNotMatch(JSON.stringify(profilePreview), /A secret history|A visible goblin/);
  const profiles = await installGapAdventure(profilePreview, env);
  assert.deepEqual(profiles.failures, []);
  assert.equal(profiles.status, "PARTIAL");
  assert.equal(profiles.characterProfiles, 1);
  assert.equal(profiles.characterIntroductions, 1);
  assert.equal(writes, 2);
  assert.doesNotMatch(JSON.stringify([...documents.values()]), /A secret history|A visible goblin/);
  await installGapAdventure(profilePreview, env);
  assert.equal(writes, 2);
  await vault.saveNotes(canonical, notes => notes.map(note =>
    note.title === "Creature Lore" ? {...note, body: "GM correction."} : note));
  await installGapAdventure(await previewGap(fixture({gear: true, biography: "Updated source."}), options), env);
  assert.equal(canonical.system.wounds.value, 3);
  assert.equal(vault.notes(canonical).length, 2);
  const bridge = createGenesysPrivateNpc({
    session: () => activeGm ? "GM" : null, vault: () => vault, resolveActor: () => canonical
  });
  const actorRef = {actorUuid: canonical.uuid};
  assert.deepEqual(await bridge.read(actorRef, "characterProfile"), {
    status: "ok", actorUuid: canonical.uuid, entries: [{fieldKey: "biography", title: "Creature Lore", text: "GM correction."}]
  });
  activeGm = false;
  assert.deepEqual(await bridge.read(actorRef, "characterProfile"), {status: "unavailable"});
  activeGm = true;

  const protectedNotes = new Map();
  env.writeAttackReferences = async (target, rows) => protectedNotes.set(target.id, rows);
  const protectedImport = await installGapAdventure(await previewGap(fixture({gear: true, privateAttack: true}), options), env);
  assert.equal(protectedImport.status, "PARTIAL");
  assert.equal(protectedImport.protectedAttacks, 1);
  assert.equal(protectedImport.items, 1);
  assert.equal([...documents.values()].some(doc => doc.name === "Dog Slicer"), false);
  assert.equal(protectedNotes.get(canonical.id)[0].title, "Dog Slicer");
});

test("private attack repair archives exact legacy records before deleting them", async () => {
  const inline = {name: "Breath", skill: "Ranged", range: "Long", damage: 12, critical: 3, itemRef: "attack.breath"};
  const actor = {id: "dragon", visibility: "public", attacks: [inline], items: []};
  const definition = {id: "attack.breath", ownerActorId: actor.id, name: "Breath", visibility: "gm-private",
    attackProfile: inline, attackMechanics: {weaponQualities: [{id: "blast", rank: 8}]}};
  const definitions = new Map([[definition.id, definition]]);
  const planned = planGapAttacks(actor, definitions);
  assert.deepEqual(planned.publicAttacks, []);
  assert.deepEqual(planned.privateAttacks[0].data.qualities, [{id: "blast", rank: 8}]);
  const deleted = [];
  let saved;
  const weapon = {uuid: "Actor.dragon.Item.legacy", name: "Breath", type: "weapon",
    system: {skillId: "ranged", range: "long", damage: 12, critical: 3, equipped: false},
    toObject() { return {name: this.name, system: {...this.system}}; },
    async delete() { assert.ok(saved); deleted.push(this.uuid); }};
  const journal = {uuid: "JournalEntry.legacy", toObject: () => ({text: "legacy attack"}),
    async delete() { assert.ok(saved); deleted.push(this.uuid); }};
  actor.items.push(weapon);
  const legacy = new Map([[definition.id, [journal]]]);
  const env = {digest, canWrite: () => true, repairPrivateAttacks: true,
    writeAttackReferences: async () => { throw Error("Vault locked"); }};
  await assert.rejects(protectGapAttacks(actor, planned.privateAttacks, env, legacy), /Vault locked/);
  assert.deepEqual(deleted, []);
  env.writeAttackReferences = async (_actor, notes) => { saved = notes; };
  assert.deepEqual(await protectGapAttacks(actor, planned.privateAttacks, env, legacy),
    {repaired: 2, legacy: 2, conflicts: []});
  assert.deepEqual(deleted, [weapon.uuid, journal.uuid]);
  assert.equal(saved[0].gapAttackArchive[0].data.system.equipped, false);
  definition.visibility = "public";
  assert.equal(planGapAttacks(actor, definitions).publicAttacks[0].qualities[0].rank, 8);
  actor.visibility = "gm-private";
  assert.deepEqual(planGapAttacks(actor, definitions).publicAttacks, []);
});
