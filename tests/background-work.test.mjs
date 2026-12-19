import test from "node:test";
import assert from "node:assert/strict";
import {createBackgroundPacer} from "../scripts/background-work.mjs";

test("background work waits until the first Tome render and its input grace period finish", async () => {
  let now = 0;
  const timers = [];
  const pacer = createBackgroundPacer({
    now: () => now,
    setTimeout: (callback, delay) => timers.push({callback, delay}),
    busy: () => false
  });
  async function advance() {
    const {callback, delay} = timers.shift();
    now += delay;
    callback();
    await Promise.resolve();
  }
  pacer.start();
  const closeFirst = pacer.beginForeground();
  const closeSecond = pacer.beginForeground();
  let resumed = false;
  const waiting = pacer.checkpoint().then(() => { resumed = true; });
  await Promise.resolve();
  await advance();
  assert.equal(now, 3000);
  assert.equal(resumed, false);
  closeFirst();
  closeFirst();
  await advance();
  assert.equal(resumed, false);
  closeSecond();
  await advance();
  await waiting;
  assert.equal(resumed, true);
  assert.equal(pacer.status().yields, 1);
});
