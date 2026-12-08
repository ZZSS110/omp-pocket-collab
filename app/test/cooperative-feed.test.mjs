import assert from "node:assert/strict";
import test from "node:test";
import { createLivePoller, reconcileFeed } from "../src/cooperativeFeed.ts";

const user = text => ({ text, role: "user", partial: false });
const reply = (text, partial = false) => ({ text, role: "assistant", partial });

test("stable messages, even duplicates, retain distinct keys and object identity across polling", () => {
  const initial = [user("again"), reply("ok"), user("again")];
  const a = reconcileFeed([], initial);
  assert.equal(new Set(a.map(m => m.key)).size, 3);
  assert.strictEqual(reconcileFeed(a, initial.map(m => ({ ...m }))), a);
  const b = reconcileFeed(a, [...initial, reply("reply")]);
  for (let i = 0; i < a.length; i++) assert.strictEqual(b[i], a[i]);
});
test("rolling history and changing streaming text preserve anchors without stale content", () => {
  const a = reconcileFeed([], [user("old"), reply("one"), user("two"), reply("fo", true)]);
  const b = reconcileFeed(a, [reply("one"), user("two"), reply("four", true)]);
  assert.strictEqual(b[0], a[1]);
  assert.strictEqual(b[1], a[2]);
  assert.equal(b[2].key, a[3].key);
  assert.notStrictEqual(b[2], a[3]);
  const c = reconcileFeed(b, [reply("one"), user("two"), reply("four"), user("more")]);
  assert.equal(c[2].key, b[2].key);
  assert.equal(c[2].partial, false);
  assert.equal(new Set(c.map(m => m.key)).size, 4);
  assert.deepEqual(reconcileFeed(c, []), []);
});


function plan() {
  let now = 0, inFlight = 0, peak = 0;
  const reads = [], timers = new Set(), seen = [], errors = [];
  const clock = {
    now: () => now,
    after(ms, cb) { const step = { ms, cb }; timers.add(step); return () => timers.delete(step); },
  };
  const poller = createLivePoller(() => new Promise((resolve, reject) => {
    peak = Math.max(peak, ++inFlight);
    reads.push({ resolve: (value) => { --inFlight; resolve(value); }, reject });
  }), snap => seen.push(snap.revision), e => errors.push(e), clock);
  const pendingDelays = () => [...timers].map(x => x.ms);
  return {
    reads, poller, seen, errors, pendingDelays, peak: () => peak,
    async finish(revision, { busy = false, bytes = 1, rtt = 0 } = {}) {
      now += rtt;
      reads.at(-1).resolve({ revision, busy, messages: [reply("x".repeat(bytes), busy)] });
      await Promise.resolve();
    },
    tick() {
      const next = [...timers][0]; assert.ok(next);
      timers.delete(next); now += next.ms; next.cb();
    },
  };
}
test("a receipt reads immediately, coalesces concurrent nudges and never overlaps requests", async () => {
  const p = plan();
  p.poller.refresh();
  await p.finish(10);
  assert.deepEqual(p.pendingDelays(), [1100]);
  p.poller.refresh();
  assert.equal(p.reads.length, 2, "no 1.1s waiting timer after a receipt");
  p.poller.refresh(); p.poller.refresh();
  assert.equal(p.reads.length, 2);
  await p.finish(11, { busy: true });
  assert.deepEqual(p.pendingDelays(), [0]); p.tick();
  await p.finish(12, { busy: true });
  assert.equal(p.peak(), 1);
  p.poller.stop(); assert.deepEqual(p.pendingDelays(), []);
});
test("faster interval only while small snapshots progress: stalled, idle, large or slow work backs off", async () => {
  const p = plan();
  p.poller.refresh();
  for (const [rev, values, delay] of [
    [1, {busy:false}, 1100],
    [2, {busy:true}, 450],
    [3, {busy:true}, 450],
    [3, {busy:true}, 450],
    [3, {busy:true}, 1100],
    [3, {busy:true}, 1100],
    [4, {busy:true, bytes:16*1024}, 1100],
    [5, {busy:true, rtt:800}, 1100],
    [6, {busy:true}, 450],
    [7, {busy:false}, 1100],
  ]) {
    await p.finish(rev, values);
    assert.deepEqual(p.pendingDelays(), [delay]);
    p.tick();
  }
  p.poller.stop();
});
test("a retired lease, including an in-flight read with a queued nudge, never paints or rearms on room change", async () => {
  const leaving = plan(), arriving = plan();
  leaving.poller.refresh(); leaving.poller.refresh();
  leaving.poller.stop();
  arriving.poller.refresh(); await arriving.finish(1);
  await leaving.finish(99);
  leaving.poller.refresh();
  assert.deepEqual(leaving.seen, []); assert.deepEqual(leaving.pendingDelays(), []);
  assert.deepEqual(arriving.seen, [1]); assert.deepEqual(arriving.pendingDelays(), [1100]);
  arriving.poller.stop();
});
