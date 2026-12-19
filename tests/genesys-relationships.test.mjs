import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import vm from "node:vm";
import {createGenesysPrivateNpc} from "../scripts/genesys-private-npc.mjs";

const source = readFileSync(new URL("../scripts/world-system-adapter-genesys-registry.js", import.meta.url), "utf8")
  .replace(/^import \{createGenesysPrivateNpc\} from "\.\/genesys-private-npc\.mjs";\r?\n/, "");

function setup({systemId = "genesys-vtt", isGM = false} = {}) {
  const events = new Map();
  const allowed = new Set(["owner", "open"]);
  const actors = new Map(["owner", "open", "hidden"].map(id => [id, {id, uuid: "Actor." + id}]));
  const calls = [];
  let rows = [];
  const provider = {
    version: 1,
    async listRelationships(uuid) { calls.push(["list", uuid]); return rows; },
    async openRelationship(uuid, id) { calls.push(["open", uuid, id]); return true; }
  };
  const game = {system: {id: systemId}, user: {isGM}, actors, genesysVTT: {relationships: provider}};
  const api = {
    canView: actor => allowed.has(actor.id),
    refForDocument: actor => "actor:" + actor.id,
    openRef: async ref => { calls.push(["ref", ref]); return true; }
  };
  vm.runInNewContext(source, {
    game, createGenesysPrivateNpc, ATTestAI: {assertEnabled() {}},
    Hooks: {on: (name, callback) => events.set(name, callback), once() {}}
  });
  events.get("adventurersTomeCoreApiReady")(api);
  return {api, game, allowed, calls, provider, setRows(value) { rows = value; }};
}

test("only Genesys receives the bridge and capabilities track readiness and preferences", () => {
  assert.equal(setup({systemId: "realm-guard"}).api.genesys, undefined);
  const {api, game, provider} = setup();
  assert.equal(api.genesys.hasCapability("relationships"), true);
  assert.equal(api.genesys.hasCapability("tokenBuilder"), false);
  assert.equal(api.genesys.hasCapability("unknown"), false);
  api.tokenBuilder = {open() {}};
  assert.equal(api.genesys.hasCapability("portrait"), true);
  api.diceTable = {isVisualizationEnabled: () => false};
  assert.equal(api.genesys.hasCapability("diceVisualization"), false);
  api.diceTable.isVisualizationEnabled = () => true;
  assert.equal(api.genesys.hasCapability("diceVisualization"), true);
  game.genesysVTT.relationships = {...provider, version: 2};
  assert.equal(api.genesys.hasCapability("relationships"), false);
});

test("views keep equal names distinct, filter GM rows, and only link readable targets", async () => {
  const {api, setRows} = setup();
  const first = {id: "first", name: "Rowan", actorUuid: "Actor.open", trust: 0, description: "<b>source text</b>"};
  setRows([first, {id: "second", name: "Rowan", actorUuid: "Actor.hidden"}, first,
    {id: "secret", name: "Secret", visibility: "gm"}, {id: "unlinked", name: "Ash"}]);
  const rows = await api.genesys.listRelationships("Actor.owner");
  assert.deepEqual(Array.from(rows, row => [row.id, row.targetActorId]), [
    ["first", "open"], ["second", null], ["unlinked", null]
  ]);
  assert.equal(rows[0].trust, 0);
  assert.equal(rows[0].description, "<b>source text</b>");
  first.actorUuid = "Actor.hidden";
  assert.equal((await api.genesys.listRelationships("Actor.owner"))[0].targetActorId, null);
});

test("opening rechecks visibility and delegates to Genesys, with optional profile navigation", async () => {
  const {api, setRows, allowed, calls} = setup();
  setRows([{id: "relation", name: "Rowan"}]);
  assert.equal(await api.genesys.openRelationship("Actor.owner", "missing"), false);
  assert.equal(await api.genesys.openRelationship("Actor.owner", "relation"), true);
  assert.deepEqual(calls.at(-1), ["open", "Actor.owner", "relation"]);
  assert.equal(await api.genesys.openProfile("Actor.open"), true);
  assert.equal(await api.genesys.openProfile("Actor.hidden"), false);
  allowed.delete("owner");
  const callCount = calls.length;
  assert.equal((await api.genesys.listRelationships("Actor.owner")).length, 0);
  assert.equal(await api.genesys.openRelationship("Actor.owner", "relation"), false);
  assert.equal(calls.length, callCount);
});
