import assert from "node:assert/strict";
import test from "node:test";
import {applyRc14ManualClaim, knownStock} from "../scripts/gap-rc14-claims.mjs";

const plan = {
  variantRecords: [{key:"basic",cap:3},{key:"fine",cap:1}],
  stockConstraints: [{members:["basic","fine"],max:3}]
};

test("RC14 manual claim records preserve prior withdrawals and share the cap across all recipients", () => {
  const prior = applyRc14ManualClaim(plan, null, {reconcile:true, prior:{basic:1,fine:0}});
  const award = {variant:"fine", recipient:"Player A", quantity:1, reference:"Session 3 / 1"};
  const saved = applyRc14ManualClaim(plan, prior, award);
  assert.throws(() => applyRc14ManualClaim(plan,saved,award), /already recorded/);
  assert.throws(() => applyRc14ManualClaim(plan,saved,{reconcile:true, prior:{basic:0,fine:0}}), /already been reconciled/);
  assert.throws(() => applyRc14ManualClaim(plan,saved,{variant:"basic", recipient:"Player B", quantity:2, reference:"Session 4 / 1"}), /combined stock/);
  assert.equal(applyRc14ManualClaim(plan,saved,{variant:"basic", recipient:"Player B",quantity:1,reference:"Session 4 / 1"}).receipts.length,2);
  assert.equal(prior.receipts.length,0);
});

test("unknown stock and unreconciled awards fail closed", () => {
  assert.deepEqual(knownStock({variantRecords:[{key:"unknown",cap:null}]}), []);
  assert.throws(() => applyRc14ManualClaim({variantRecords:[{key:"unknown",cap:null}]},null,{reconcile:true,prior:{unknown:0}}), /Stock is unknown/);
  assert.throws(() => applyRc14ManualClaim(plan,null,{variant:"fine", recipient:"Player A", quantity:1, reference:"receipt"}), /Reconcile/);
});
