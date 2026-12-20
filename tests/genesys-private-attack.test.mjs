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
