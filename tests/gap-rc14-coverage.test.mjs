import assert from "node:assert/strict";
import test from "node:test";
import {completeRc14Coverage, rc14CastingDisposition} from "../scripts/gap-rc14-coverage.mjs";
import {rc14RevealText} from "../scripts/gap-rc14-workspace.mjs";

test("RC14 distinguishes Standard spells, protected magic and the Acid pre-commit route", () => {
  const stages = [
    ["approved-design-standard-gm-staging-runtime-pending", "native-candidate", /Genesys spellbook/],
    ["approved-design-protected-private-disabled-runtime-pending", "needs-genesys", /private/],
    ["approved-design-manual-acid-precommit-only", "needs-genesys", /Acid/],
    ["disabled-summon-definition-missing", "manual", /controlled summon/]
  ];
  for (const [disposition, status, reason] of stages) {
    const outcome = rc14CastingDisposition({disposition, designApproved:true, ownerApproved:true,
      profileMode:"Standard", recipe:{input:{}}});
    assert.equal(outcome.status,status);
    assert.match(outcome.reason,reason);
  }
});

test("RC14 Reveal sends only explicitly approved handout fields", () => {
  const reveal = {subjectType:"handout", subjectId:"handout", defaultGrant:false,
    recipientPolicy:"explicit-selected-users",
    payloadSource:{recordId:"handout", allowlist:["playerPayload.title","playerPayload.text"]}};
  const source = {id:"handout", recordKind:"handout", visibility:"player-revealable", defaultVisible:false,
    playerPayload:{title:"Title",text:"Safe",privateNotes:"Secret"}, gmNote:"Secret"};
  assert.deepEqual(rc14RevealText(reveal,source),{title:"Title",text:"Safe"});
  assert.equal(rc14RevealText(reveal,{...source,visibility:"gm-private"}),null);
  assert.equal(rc14RevealText(reveal,{...source,id:"another"}),null);
  assert.equal(rc14RevealText({...reveal,recipientPolicy:"none"},source),null);
  assert.equal(rc14RevealText(reveal,{...source,playerPayload:{...source.playerPayload,images:["private.png"]}}),null);
});

test("RC14 counts verified native documents and preserves held actions in the report", () => {
  const identity = "gapStandardReference";
  const flagFor = id => id === "wrong-source" ? "unrelated" : "stable";
  const plan = {actors:["native","protected","wrong-source","missing"].map(id => ({
    sourceActorId:"source-" + id, profileId:"profile-" + id, artwork:{portrait:true,token:true},
    document:{_id:id, flags:{"adventurers-tome":{[identity]:"stable"}}}
  }))};
  const result = completeRc14Coverage({records:{},issues:["manifest issue"]}, {
    items:1, protected:1, retired:3,
    issues:[{name:"Wrong source",reason:"The existing document is preserved."}],
    attackInventory:{records:[{status:"reused"},{status:"held",reason:"Unbound"}]}
  }, {actors:2,notes:4,issues:[]}, plan, id => id === "missing" ? undefined : {
    img:"portrait.webp", prototypeToken:{texture:{src:"token.webp"}},
    getFlag:(scope,key)=>key === identity ? flagFor(id) : id === "protected"
  }, "");
  assert.deepEqual(result.native,{standardActors:1,itemsAdded:1,attacks:1,spells:0});
  assert.deepEqual(result.records.actors.map(row=>row.status),["native","protected","not-imported","not-imported"]);
  assert.equal(result.records.actors[2].portrait,null);
  assert.equal(result.records.attacks[1].reason,"Unbound");
  assert.equal(result.issues.length,2);
});
