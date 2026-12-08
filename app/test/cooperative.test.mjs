import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  createCooperativeClient,
  ordinaryText,
  omitPublished,
} from "../src/cooperative.ts";
const h = "a".repeat(32),
  grant = "b".repeat(64),
  id = "11111111-1111-4111-8111-111111111111";
const machine = {
  url: "private-fixture",
  token: "",
  relay: { serverUrl: "https://fixture.invalid", hostDeviceId: "fixture-only" },
};
const sess = {
  instanceId: h,
  generation: 3,
  sessionId: "same",
  title: "RNA",
  busy: false,
  attached: false,
};
const leased = { instanceId: h, generation: 3, grant, canSend: true };
const resp = (status, value) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => JSON.stringify(value),
  json: async () => value,
});
test("paired machine routes: list → grant → snapshot → prompt → detach; no token/URL fallback", async () => {
  const paths = [];
  const c = createCooperativeClient(machine, async (m, p, i) => {
    assert.equal(m, machine);
    paths.push(p);
    assert(!p.includes(grant));
    assert(!p.includes("takeover"));
    assert(!p.startsWith("/sessions/"));
    if (p === "/hello") return resp(200, { features: ["cooperative-live-v1"] });
    if (p === "/collab/live")
      return resp(200, { version: 1, sessions: [sess] });
    if (p.endsWith("/attach")) {
      assert.deepEqual(JSON.parse(i.body), { generation: 3, access: "prompt" });
      return resp(200, { version: 1, ...leased });
    }
    assert.equal(i.headers["X-OMP-Collab-Grant"], grant);
    if (p.includes("snapshot"))
      return resp(200, {
        version: 1,
        ...leased,
        revision: 2,
        busy: false,
        messages: [{ role: "user", text: "original" }],
      });
    if (p.endsWith("/prompt")) {
      assert.deepEqual(JSON.parse(i.body), {
        generation: 3,
        id,
        text: "phone",
      });
      return resp(200, { version: 1, id, state: "accepted" });
    }
    assert.equal(p, "/collab/live/" + h + "/detach");
    return resp(200, { ok: true });
  });
  assert.equal(await c.supported(), true);
  const rows = await c.list();
  assert.equal(rows[0].sessionId, "same");
  const l = await c.attach(rows[0]);
  assert.deepEqual(l, leased);
  assert.equal((await c.snapshot(l)).messages[0].text, "original");
  assert.deepEqual(await c.prompt(l, id, "phone"), { id, state: "accepted" });
  await c.detach(l);
  assert.equal(paths.length, 6);
});
test("direct and legacy machine never fall back to the acquiring/mobile endpoints", async () => {
  let calls = 0;
  const direct = createCooperativeClient(
    { url: "fixt", token: "" },
    async () => {
      calls++;
      throw Error();
    },
  );
  assert.equal(await direct.supported(), false);
  await assert.rejects(direct.list());
  assert.equal(calls, 0);
  const old = createCooperativeClient(machine, async (_, p) => {
    assert.equal(p, "/hello");
    return resp(200, { features: ["takeover"] });
  });
  assert.equal(await old.supported(), false);
});
test("generation mismatch, malformed grant and read-only writes fail closed", async () => {
  const c = createCooperativeClient(machine, async () =>
    resp(200, { version: 1, ...leased, generation: 4 }),
  );
  await assert.rejects(c.attach(sess), (e) => e.status === 409);
  await assert.rejects(c.snapshot(leased), (e) => e.status === 409);
  const bad = createCooperativeClient(machine, async () =>
    resp(200, { version: 1, ...leased, grant: "not a granted channel" }),
  );
  await assert.rejects(bad.attach(sess));
  let sent = 0;
  const ro = createCooperativeClient(machine, async (_, p, i) => {
    sent++;
    assert.equal(JSON.parse(i.body).access, "view");
    return resp(200, { version: 1, ...leased, canSend: false });
  });
  const viewer = await ro.attach(sess, "view");
  await assert.rejects(ro.prompt(viewer, id, "hello"), (e) => e.status === 403);
  assert.equal(sent, 1);
});
test("uncertain sends are not automatically resent; attachments, commands and control bytes aren't prompts", async () => {
  let posts = 0;
  const c = createCooperativeClient(machine, async () => {
    posts++;
    return resp(202, { version: 1, id, state: "unknown" });
  });
  assert.deepEqual(await c.prompt(leased, id, "hello"), {
    id,
    state: "unknown",
  });
  for (const text of [
    "/cmd",
    " \u200b!x",
    "$rm",
    "a\u007fb",
    "  ",
    "x".repeat(4001),
  ]) {
    assert.equal(ordinaryText(text), false);
    await assert.rejects(c.prompt(leased, id, text));
  }
  assert.equal(posts, 1);
});
test("dedup only same OMP session identity, never equal human titles", () => {
  const rows = [
    { id: "same", title: "A" },
    { id: "other", title: sess.title },
    { id: "daemon", title: "New session" },
  ];
  assert.deepEqual(omitPublished(rows, [sess]), rows.slice(1));
  assert.deepEqual(omitPublished(rows, []), rows);
});
test("real navigation routes: pinned machine → live group → separate guest screen; no acquiring socket", () => {
  const home = fs.readFileSync(
    new URL("../src/screens/HomeScreen.tsx", import.meta.url),
    "utf8",
  );
  const app = fs.readFileSync(new URL("../App.tsx", import.meta.url), "utf8");
  const room = fs.readFileSync(
    new URL("../src/screens/CooperativeScreen.tsx", import.meta.url),
    "utf8",
  );
  assert.match(home, /const openLive\s*=\s*useCallback\([\s\S]*?onJoinLive\(machine,\s*session\)/);
  assert.match(home, /<LiveDirectory[^>]+open=\{openLive\}/);
  assert.match(app, /top\?\.kind === "cooperative"[\s\S]*?<CooperativeScreen/);
  assert.match(room, /api\.attach\(session,\s*access\)/);
  assert.match(room, /api\.detach\(l\)/);
  assert.doesNotMatch(
    room,
    /takeOverSession|openSession\(|new SessionSocket|api\.createSession/,
  );
});
