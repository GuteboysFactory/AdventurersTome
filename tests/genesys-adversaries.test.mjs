import {test} from "node:test";
import assert from "node:assert/strict";
import {installGenesysAdversaries} from "../scripts/genesys-adversaries.mjs";

test("Tome claims an eligible Genesys portrait drop once and leaves other drops alone", async () => {
  const handlers = new Map(), opens = [], warnings = [];
  const target = {addEventListener(type, handler) {
    assert.equal(handlers.has(type), false);
    handlers.set(type, handler);
  }};
  const mod = {active: true, api: {}};
  const game = {system: {id: "genesys-vtt"}, modules: new Map([["adventurers-tome", mod]]),
    user: {isGM: true, id: "gm"}, users: {activeGM: {id: "gm"}}};
  const api = installGenesysAdversaries(game, target, warning => warnings.push(warning));
  assert.equal(installGenesysAdversaries(game, target), api);
  assert.equal(api.handlesCanvasDrop, false);
  game.genesysAdversaries = {
    version: 1, openLibrary: () => "library", acceptsDrop: event => !event.shiftKey,
    openPortraitDrop: payload => opens.push(payload)
  };
  assert.equal(api.handlesCanvasDrop, true);
  assert.equal(await api.openLibrary(), "library");
  const file = {type: "image/png"};
  const event = {clientX: 120, clientY: 400, dataTransfer: {files: [file]},
    preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; }};
  await handlers.get("drop")(event);
  assert.equal(event.prevented && event.stopped, true);
  assert.deepEqual(opens, [{file, clientX: 120, clientY: 400}]);
  await handlers.get("drop")({...event, shiftKey: true, prevented: false});
  await handlers.get("drop")({...event, dataTransfer: {files: [file, file]}});
  assert.equal(opens.length, 1);
  assert.equal(warnings.length, 1);

  game.users.activeGM.id = "another-gm";
  assert.equal(api.handlesCanvasDrop, false);
  await assert.rejects(api.openLibrary(), /active Genesys GM/);
});

test("Forge installs only in a Genesys world with Tome active", () => {
  const mod = {active: true, api: {}};
  const game = {system: {id: "realm-guard"}, modules: new Map([["adventurers-tome", mod]])};
  assert.equal(installGenesysAdversaries(game), null);
  mod.active = false;
  game.system.id = "genesys-vtt";
  assert.equal(installGenesysAdversaries(game), null);
  assert.equal(mod.api.genesysAdversaries, undefined);
});

test("Forge chooses type art and keeps an explicitly selected portrait", async () => {
  const {applyForgeActorArt, defaultAdversaryArt} = await import("../scripts/genesys-adversary-art.mjs");
  assert.match(defaultAdversaryArt({name: "Archer", sourceId: "custom:archer"}), /\/archer\.webp$/);
  assert.match(defaultAdversaryArt({name: "New knight", sourceId: "rot:dwarven-dragon-hunter"}), /\/dragon-hunter\.webp$/);
  assert.match(defaultAdversaryArt({name: "Unknown", category: "Plants & forest beings"}), /\/guardian\.webp$/);
  const patches = [];
  const actor = {
    name: "Archer", system: {role: "minion"}, prototypeToken: {texture: {src: "icons/svg/mystery-man.svg"}},
    img: "icons/svg/mystery-man.svg", flags: {"genesys-vtt": {adversaryForge: {version: 1}}},
    updateSource: data => patches.push(data)
  };
  applyForgeActorArt(actor);
  assert.match(patches[0].img, /\/archer\.webp$/);
  assert.equal(patches[0]["prototypeToken.texture.src"], patches[0].img);
  applyForgeActorArt({...actor, img: "worlds/qa/custom.png"});
  assert.equal(patches.length, 1);
});
