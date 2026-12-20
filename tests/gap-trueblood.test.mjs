import assert from "node:assert/strict";
import test from "node:test";
import {gapTruebloodNote, mergeGapTruebloodNotes, readGapTrueblood, TRUEBLOOD_INDEX} from "../scripts/gap-trueblood.mjs";

const prefix = "extensions/trueblood-legacy/";
const privacy = {visibility: "gm-private", defaultVisible: false, revealPolicy: "never", rawActorProjectionAllowed: false};

test("reads private indexed story beats and accepts existing campaign Actors as anchors without granting access", async () => {
  const beat = {...privacy, id: "beat", chapterId: "chapter", title: "GM story", gmText: "Private",
    anchorIds: ["encounter"], actorIds: ["old-npc"], stateGate: {automatic: false}, importPolicy: {referenceOnly: true}};
  const records = new Map([
    [TRUEBLOOD_INDEX, {...privacy, contractVersion: "1.0-rc11", actorIds: ["gute"], storyBeatIds: ["beat"],
      storyBeatIndex: prefix + "beats.json", progression: prefix + "stages.json", futureArtifact: prefix + "item.json",
      futureAttack: prefix + "attack.json", ownerBinding: prefix + "binding.json", referenceCatalog: prefix + "references.json"}],
    [prefix + "beats.json", {...privacy, id: "beats", records: [beat]}],
    [prefix + "stages.json", {...privacy, id: "stages", actorId: "gute"}],
    [prefix + "item.json", {...privacy, id: "blade"}],
    [prefix + "attack.json", {...privacy, id: "attack", ownerActorId: "gute", itemDefinitionRef: "blade"}],
    [prefix + "binding.json", {...privacy, id: "binding", identity: {proposedItemSourceId: "blade",
      proposedOwnerSourceId: "gute", proposedAttackSourceId: "attack"}}],
    [prefix + "references.json", {...privacy, id: "refs"}]
  ]);
  const args = [path => records.get(path), new Map([["gute", {}], ["old-npc", {}]]),
    new Map([["chapter", {}]]), new Map([["encounter", {chapterId: "chapter"}]])];
  const result = await readGapTrueblood(...args);
  assert.deepEqual(result.story, [beat]);
  beat.defaultVisible = true;
  await assert.rejects(() => readGapTrueblood(...args), /Invalid private Trueblood story beat/);
});

test("reimport updates source notes by stable ID while keeping GM edits and separate image attachments", () => {
  const original = gapTruebloodNote("pack", {id: "story"}, "story", "Original body", "Original title");
  const revised = gapTruebloodNote("pack", {id: "story"}, "story", "New source body", "New title");
  const same = mergeGapTruebloodNotes([{...original, body: "GM correction", pinned: true}], [revised]);
  assert.equal(same.length, 1);
  assert.equal(same[0].title, "New title");
  assert.equal(same[0].body, "GM correction");
  assert.equal(same[0].pinned, true);

  const first = {...gapTruebloodNote("pack", {id: "art"}, "artwork", "", "Portrait", {artworkId: "first"}),
    attachments: [{id: "first"}, {id: "gm-image"}]};
  const next = {...gapTruebloodNote("pack", {id: "art"}, "artwork", "", "Portrait", {artworkId: "next"}),
    attachments: [{id: "next"}]};
  assert.deepEqual(mergeGapTruebloodNotes([first], [next])[0].attachments.map(a => a.id), ["gm-image", "next"]);
});
