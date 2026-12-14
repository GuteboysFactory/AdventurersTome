import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import test from "node:test";
import {deflateRawSync} from "node:zlib";
import {createGapEncounterBrief, previewGap} from "../scripts/gap-preview.mjs";

const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const options = {systemId: "genesys-vtt", digest};
const encounter = {
  id: "example.encounter.raid", name: "Initial Assault", sceneId: "example.scene",
  participants: [{actorId: "example.actor.goblin", quantity: 3, grouping: "single-minion-group"}],
  gmGuidance: ["<script>GM secret</script>"], sourceRefs: [{source: "Guide", pdfPage: 18}]
};
const bytes = value => Buffer.from(JSON.stringify(value));

function fixture({prefix = "", changed = false} = {}) {
  const files = {
    "adventure.json": bytes({id: "example", chapters: [{id: "example.chapter", title: "Chapter one"}]}),
    "actors/goblin.json": bytes({id: "example.actor.goblin", name: "Goblin Raider"}),
    "chapters/one.json": bytes({id: "example.chapter", title: "Chapter one"}),
    "scenes/festival.json": bytes({id: "example.scene", name: "Festival Square", grid: {calibration: "required"}}),
    "encounters/raid.json": bytes(encounter)
  };
  files["checksums.json"] = bytes({algorithm: "sha256", files: Object.entries(files).map(([path, data]) => ({
    path, bytes: data.length, sha256: digest(data)
  }))});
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
  end.writeUInt32LE(offset, 16);
  return new File([...local, ...directory, end], "example.gap");
}

test("GAP preview resolves encounter links in root and wrapped ZIPs and preserves group size", async () => {
  const bare = await previewGap(fixture(), options);
  assert.deepEqual(await previewGap(fixture({prefix: "source/"}), options), bare);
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
