import assert from "node:assert/strict";
import test from "node:test";
import {createGenesysPrivateAttack} from "../scripts/genesys-private-attack.mjs";

const request = {
  actorUuid: "Actor.dragon", attackId: "gap.dragon.breath", targetUuid: "Actor.player", sceneId: "scene",
  encounter: "encounter", turn: "opaque turn", range: "short", mode: "secret", commandId: "first"
};
const unavailable = {status: "unavailable"};

function fixture() {
  const state = {
    session: "world|active-gm", unlocked: true, lookups: 0, reads: 0,
    actor: {}, vaultActor: {}, target: {}, stamp: "first turn"
  };
  const record = {
    sourceId: request.attackId, visibility: "gm-private", structured: true, reviewRequired: false,
    profile: {id: request.attackId, name: "Private Breath", skill: "Ranged", range: "Long", damage: 12, critical: 3,
      qualities: [{id: "blast", name: "Blast", rank: 8}, {id: "stun", name: "Stun", rank: 2}]}
  };
  state.records = [record];
  const vault = {
    allowed: () => state.unlocked,
    notes(actor) {
      state.reads++;
      assert.equal(actor, state.vaultActor);
      return state.records.map(row => ({gapAttack: JSON.stringify(row), gapAttackApproval: state.approved}));
    }
  };
  const bridge = createGenesysPrivateAttack({
    session: () => state.session, vault: () => vault,
    context(ref) {
      state.lookups++;
      if (ref.actorUuid !== request.actorUuid || ref.targetUuid !== request.targetUuid ||
        ref.sceneId !== request.sceneId || ref.encounter !== request.encounter) return null;
      return {actor: state.actor, vaultActor: state.vaultActor, target: state.target, stamp: state.stamp};
    }
  });
  return {api: bridge.api, available: bridge.available, invalidate: bridge.invalidate, state, record};
}

test("private attack authorization binds request, returns only a fixed profile and rejects replay", async () => {
  const {api, state} = fixture();
  const original = {...request};
  const grant = await api.authorize(original);
  assert.deepEqual(grant, {status: "ok", actorUuid: request.actorUuid, attackId: request.attackId,
    mode: "secret", commandId: "first", profile: {name: "Private Breath", visibility: "gm-private", damageMode: "fixed", damage: 12, critical: 3,
      skillId: "ranged", range: "long", qualities: [{id: "blast", rank: 8}, {id: "stun", rank: 2}]}});
  original.targetUuid = "Actor.other";
  assert.equal(api.valid("first"), true);
  assert.deepEqual(await api.authorize({...request, mode: "public"}), unavailable);
  assert.equal(state.reads, 2);
  state.stamp = "second turn";
  assert.equal(api.valid("first"), false);
  state.stamp = "first turn";
  assert.equal(api.valid("first"), false);
  assert.deepEqual(await api.authorize(request), unavailable);
});

test("private attacks deny sessions and contexts before reading Vault, and revoke on rights changes", async () => {
  const {api, available, invalidate, state} = fixture();
  state.session = null;
  assert.equal(available(), false);
  assert.deepEqual(await api.authorize(request), unavailable);
  state.session = "world|active-gm";
  state.unlocked = false;
  assert.deepEqual(await api.authorize(request), unavailable);
  assert.deepEqual([state.lookups,state.reads],[0,0]);
  state.unlocked = true;
  assert.deepEqual(await api.authorize({...request, sceneId: "other", commandId: "other"}), unavailable);
  assert.equal(state.reads, 0);
  assert.equal((await api.authorize(request)).status, "ok");
  state.session = "world|changed-gm";
  assert.equal(api.valid(request.commandId), false);
  assert.equal((await api.authorize({...request, commandId: "second"})).status, "ok");
  invalidate("adventurersTomeVaultLockChanged");
  assert.equal(api.valid("second"), false);
  invalidate("pagehide");
  assert.equal(available(), false);
  invalidate("pageshow");
  assert.equal(available(), true);
  assert.deepEqual(await api.authorize({...request, commandId: "second"}), unavailable);
});

test("legacy profiles, duplicate sources, invented qualities and out-of-range attacks stay unavailable", async () => {
  const {api, record, state} = fixture();
  delete record.structured;
  assert.deepEqual(await api.authorize(request), unavailable);
  record.structured = true;
  state.records.push({...record});
  assert.deepEqual(await api.authorize({...request, commandId: "duplicate"}), unavailable);
  state.records.pop();
  assert.deepEqual(await api.authorize({...request, range: "extreme", commandId: "range"}), unavailable);
  record.profile.qualities[0].rank = "8";
  assert.deepEqual(await api.authorize({...request, commandId: "malformed"}), unavailable);
});

test("draft attacks require approval of the current private source revision", async () => {
  const {api, record, state} = fixture();
  record.reviewRequired = true;
  assert.equal((await api.authorize(request)).status, "unavailable");
  state.approved = JSON.stringify(record);
  const approved = {...request, commandId: "approved"};
  assert.equal((await api.authorize(approved)).status, "ok");
  assert.equal(api.valid(approved.commandId), true);
  record.profile.damage++;
  assert.equal(api.valid(approved.commandId), false);
  assert.equal((await api.authorize({...request, commandId: "updated"})).status, "unavailable");
  delete record.reviewRequired;
  assert.equal((await api.authorize({...request, commandId: "old-vault-metadata"})).status, "unavailable");
});

test("V2 grants fixed total only after separate stats and equipped attack reviews", async () => {
  const {fixedProtectedAttack, protectedStatSource, protectedCombatReview, updateProtectedCombatReview} =
    await import("../scripts/gap-protected-combat.mjs");
  const {randomUUID} = await import("node:crypto");
  const definition = {name: "Family Sword", visibility: "gm-private", initialEquipmentState: "stowed",
    importPolicy: {gmReviewBeforeBinding: true},
    attackMechanics: {damageModel: "fixed-total", damageCharacteristic: "none", includesBrawn: true,
      sourceDamage: 3, damage: 6, skillId: "melee-light", range: "Engaged", criticalRating: 2,
      weaponQualities: [{id: "defensive", rank: 1}]}};
  assert.equal(fixedProtectedAttack({...definition, attackMechanics: {...definition.attackMechanics, includesBrawn: false}}), null);
  const stats = protectedStatSource({genesysRole: "nemesis", silhouette: 1,
    characteristics: {brawn: 3, agility: 2, intellect: 2, cunning: 2, willpower: 3, presence: 3},
    skills: {"Melee (Light)": 2}});
  const ref = {...request, attackId: "test.sword", range: "engaged"};
  const actor = {uuid: ref.actorUuid};
  let notes = [
    {id: "stats", gapTrueblood: {actorUuid: actor.uuid, stats: {...stats, attacks: [ref.attackId]}}},
    {id: "attack", gapAttack: JSON.stringify({sourceId: ref.attackId, reviewRequired: true, visibility: "gm-private",
      protectedFixed: fixedProtectedAttack(definition)})}
  ];
  const store = {allowed: () => true, notes: () => notes};
  const {api} = createGenesysPrivateAttack({version: 2, session: () => "active", vault: () => store,
    context: () => ({actor, vaultActor: actor, target: null, stamp: "turn"})});
  const auth = (range = ref.range) => api.authorize({...ref, range, commandId: randomUUID()});
  const update = (kind, equipment, revoke = false) => {
    const current = protectedCombatReview(notes, actor.uuid), attack = current.attacks[0];
    notes = updateProtectedCombatReview(notes, actor.uuid, {kind, equipment, revoke, id: attack.id,
      statsBasis: current.statsBasis, statsRevision: current.revision, attackBasis: attack.basis,
      attackRevision: attack.revision, revision: randomUUID()});
  };
  assert.deepEqual(await auth(), unavailable);
  assert.throws(() => update("attack", "equipped"), /Review the current stats/);
  update("stats");
  assert.deepEqual(await auth(), unavailable);
  update("attack", "stowed");
  assert.deepEqual(await auth(), unavailable);
  update("attack", "equipped");
  const grant = await auth();
  assert.equal(grant.status, "ok");
  assert.equal(grant.ready, true);
  assert.equal(grant.profile.name, "Private attack");
  assert.equal(grant.profile.damage, 6);
  assert.equal(grant.attackerProfile.skills["melee-light"], 2);
  assert.equal(api.valid(grant.commandId), true);
  assert.deepEqual(await auth("short"), unavailable);
  update("stats", undefined, true);
  assert.equal(api.valid(grant.commandId), false);
  update("stats");
  assert.deepEqual(await auth(), unavailable);
  update("attack", "equipped");
  const {mergeGapTruebloodNotes} = await import("../scripts/gap-trueblood.mjs");
  const statSource = {...notes[0].gapTrueblood, packId: "test"};
  notes[0].gapTrueblood = statSource;
  notes = mergeGapTruebloodNotes(notes, [{id: "stats", gapTrueblood: statSource}]);
  assert.equal((await auth()).status, "ok");
  const revised = {...statSource.stats, profile: {...stats.profile, silhouette: 2}};
  notes = mergeGapTruebloodNotes(notes, [{id: "stats", gapTrueblood: {...statSource, stats: revised}}]);
  assert.deepEqual(await auth(), unavailable);
  update("stats");
  update("attack", "equipped");
  notes[1] = {...notes[1], gapAttack: notes[1].gapAttack.replace('"damage":6', '"damage":7')};
  assert.deepEqual(await auth(), unavailable);
});
