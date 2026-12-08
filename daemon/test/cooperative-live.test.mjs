import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { EventEmitter, once } from "node:events";
import { randomBytes, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { CooperativeLive, CooperativeError } from "../src/cooperative-live.mjs";
import { createTunnelRouter } from "../src/relay.mjs";

const hex = (n) => randomBytes(n).toString("hex");
let unixSkip;
{
  const dir = await fs.mkdtemp(join(tmpdir(), "ol-probe-")),
    sock = createServer();
  try {
    const ready = once(sock, "listening");
    sock.listen(join(dir, "s"));
    await ready;
  } catch (e) {
    if (
      process.env.OMP_LIVE_REQUIRE_UNIX === "1" ||
      !["EPERM", "ENOTSUP", "EACCES"].includes(e.code)
    )
      throw e;
    unixSkip = "Unix-socket bind unavailable: " + e.code;
  } finally {
    if (sock.listening) await new Promise((r) => sock.close(r));
    await fs.rm(dir, { recursive: true, force: true });
  }
}
function both(name, cb) {
  test(name + " [in-memory registry test double]", (t) => cb(t, false));
  test(
    name + " [real private Unix socket]",
    { skip: unixSkip || process.platform === "win32" },
    (t) => cb(t, true),
  );
}
async function fixture(t, real) {
  const dir = await fs.mkdtemp(join(tmpdir(), "co-live-")),
    id = hex(16),
    token = hex(32);
  const endpoint = join(dir, id + ".sock"),
    file = join(dir, id + ".json"),
    ops = [],
    leases = new Map(),
    seen = new Set();
  const host = {
    generation: 1,
    busy: false,
    messages: [],
    revision: 1,
    dropAck: false,
    delayJoin: 0,
  };
  const dispatch = (socket) => {
    let line = "";
    socket.setEncoding("utf8");
    socket.on("error", () => {});
    socket.on("data", async (chunk) => {
      line += chunk;
      if (!line.includes("\n")) return;
      const r = JSON.parse(line.trim());
      ops.push(r);
      const reply = (data) =>
          socket.end(JSON.stringify({ ok: true, data }) + "\n"),
        err = (error) =>
          socket.end(JSON.stringify({ ok: false, error }) + "\n");
      if (r.token !== token || r.instanceId !== id) return err("denied");
      if (r.op === "info")
        return reply({
          instanceId: id,
          generation: host.generation,
          title: "原来的会话",
          sessionId: "ongoing-session",
          busy: host.busy,
          access: "prompt",
          forbidden: "never export this field",
        });
      if (r.generation !== host.generation) return err("stale");
      if (r.op === "attach") {
        if (host.delayJoin) await sleep(host.delayJoin);
        const grant = hex(32);
        leases.set(grant, {
          peer: r.peerId,
          conn: r.connectionId,
          access: r.access,
        });
        return reply({
          instanceId: id,
          generation: r.generation,
          grant,
          access: r.access,
        });
      }
      const l = leases.get(r.grant);
      if (!l || l.peer !== r.peerId || l.conn !== r.connectionId)
        return err("denied");
      if (r.op === "detach") {
        leases.delete(r.grant);
        return reply({ detached: true });
      }
      if (r.op === "snapshot")
        return reply({
          instanceId: id,
          generation: r.generation,
          revision: host.revision,
          busy: host.busy,
          access: l.access,
          messages: host.messages,
        });
      if (r.op === "prompt") {
        if (l.access !== "prompt") return err("denied");
        if (host.busy) return err("busy");
        if (!seen.has(r.id)) {
          seen.add(r.id);
          host.messages.push({ role: "user", text: r.text });
          host.revision++;
        }
        if (host.dropAck) {
          socket.destroy();
          return;
        }
        return reply({ id: r.id, state: "accepted" });
      }
      err("invalid");
    });
  };
  let sock, registry;
  if (real) {
    sock = createServer(dispatch);
    const listening = once(sock, "listening");
    sock.listen(endpoint);
    await listening;
    await fs.chmod(endpoint, 0o600);
    await fs.writeFile(
      file,
      JSON.stringify({ v: 1, endpoint, instanceId: id, token }),
      { mode: 0o600 },
    );
  } else {
    registry = {
      ids: async () => [id],
      descriptor: async (_dir, x) => ({ id: x }),
      query: (d, op, args, live) =>
        new Promise((resolve, reject) => {
          if (live && !live()) {
            reject(new CooperativeError("denied"));
            return;
          }
          const s = new EventEmitter();
          s.setEncoding = () => s;
          s.end = (line) => {
            const v = JSON.parse(line);
            if (v.ok) resolve(v.data);
            else reject(new CooperativeError(v.error));
          };
          s.destroy = () =>
            reject(
              new CooperativeError(op === "prompt" ? "uncertain" : "gone"),
            );
          dispatch(s);
          s.emit(
            "data",
            JSON.stringify({ v: 1, token, instanceId: d.id, op, ...args }) +
              "\n",
          );
        }),
    };
  }
  const cooperative = new CooperativeLive({ directory: dir, registry });
  t.after(async () => {
    await cooperative.close();
    if (sock) await new Promise((done) => sock.close(done));
    await fs.rm(dir, { recursive: true, force: true });
  });
  function client(peerDeviceId, connectionId) {
    const parts = new Map();
    let n = 0;
    const router = createTunnelRouter(
      { port: 1, token: "unused" },
      async (e) => {
        const data = e.payload.data,
          arr = parts.get(data.id);
        if (arr) arr.push(data);
      },
      peerDeviceId === undefined
        ? undefined
        : { cooperative, peer: { peerDeviceId, connectionId } },
    );
    async function request(method, path, body, grant, extra = {}) {
      const id = "h" + ++n,
        arr = [];
      parts.set(id, arr);
      const answer = await router.handle({
        id: "r" + n,
        type: "rpc.request",
        payload: {
          method: "omp.http.open",
          params: {
            method,
            path,
            id,
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            headers: {
              ...extra,
              ...(grant ? { "x-omp-collab-grant": grant } : {}),
            },
          },
        },
      });
      if (answer.type === "rpc.error") throw Error(answer.payload.message);
      for (let i = 0; i < 100 && !arr.some((v) => v.done); i++) await sleep(5);
      assert.ok(arr.some((v) => v.done));
      parts.delete(id);
      return {
        status: answer.payload.result.status,
        data: JSON.parse(arr.map((v) => v.text ?? "").join("")),
      };
    }
    return { request, close: () => router.closePeerStreams() };
  }
  const root = "/collab/live/" + id;
  return {
    dir,
    id,
    file,
    endpoint,
    cooperative,
    client,
    ops,
    host,
    leases,
    base: root,
    attach: (c, a = "prompt", g = 1) =>
      c.request("POST", root + "/attach", { generation: g, access: a }),
    snap: (c, grant, g = 1) =>
      c.request("GET", root + "/snapshot?generation=" + g, undefined, grant),
  };
}

both(
  "missing verified Noise peer, including spoofed headers or identity arguments, cannot discover or join",
  async (t, real) => {
    const f = await fixture(t, real),
      none = f.client(),
      a = f.client("phone-a", "connection-a");
    assert.equal(
      (
        await none.request("GET", "/collab/live", undefined, undefined, {
          "x-omp-mobile-relay": "1",
          "x-peer-id": "phone-a",
        })
      ).status,
      403,
    );
    assert.equal(f.ops.length, 0);
    assert.equal(
      (
        await a.request("POST", f.base + "/attach", {
          generation: 1,
          peerId: "phone-b",
        })
      ).status,
      400,
    );
    const listed = await a.request("GET", "/collab/live");
    assert.equal(listed.status, 200);
    assert.deepEqual(Object.keys(listed.data.sessions[0]).sort(), [
      "access",
      "attached",
      "busy",
      "canSend",
      "generation",
      "instanceId",
      "sessionId",
      "title",
    ]);
    assert.equal(listed.data.sessions[0].attached, false);
    assert.equal(f.ops.length, 1);
  },
);
both(
  "grant bound to verified device AND connection+generation; no takeover and plain text only",
  async (t, real) => {
    const f = await fixture(t, real),
      a = f.client("phone-a", "connection-a"),
      b = f.client("phone-b", "connection-b"),
      a2 = f.client("phone-a", "connection-c");
    const { data, status } = await f.attach(a);
    assert.equal(status, 200);
    assert.equal(data.canSend, true);
    const { grant } = data;
    assert.equal((await f.snap(b, grant)).status, 403);
    assert.equal((await f.snap(a2, grant)).status, 403);
    assert.equal((await f.snap(a, grant, 2)).status, 409);
    const snapshot = await f.snap(a, grant);
    assert.deepEqual(snapshot.data.messages, []);
    assert.equal(
      (await a.request("GET", "/collab/live")).data.sessions[0].attached,
      true,
    );
    for (const text of ["/new", "!pwd", "$ls", "\u200b/stop", "x\u0000y"])
      assert.equal(
        (
          await a.request(
            "POST",
            f.base + "/prompt",
            { generation: 1, id: randomUUID(), text },
            grant,
          )
        ).status,
        400,
      );
    f.host.busy = true;
    const message = {
      generation: 1,
      id: randomUUID(),
      text: "接着原来的对话说。",
    };
    assert.equal(
      (await a.request("POST", f.base + "/prompt", message, grant)).data.error,
      "busy",
    );
    f.host.busy = false;
    assert.equal(
      (await a.request("POST", f.base + "/prompt", message, grant)).data.state,
      "accepted",
    );
    assert.equal(
      (await a.request("POST", f.base + "/prompt", message, grant)).data.state,
      "accepted",
    );
    assert.deepEqual((await f.snap(a, grant)).data.messages, [
      { role: "user", text: message.text },
    ]);
    f.host.dropAck = true;
    assert.equal(
      (
        await a.request(
          "POST",
          f.base + "/prompt",
          { ...message, id: randomUUID() },
          grant,
        )
      ).data.state,
      "unknown",
    );
    assert.equal(
      (await a.request("POST", f.base + "/detach", { generation: 1 }, grant))
        .status,
      200,
    );
    assert.equal((await f.snap(a, grant)).status, 403);
    assert.equal(f.leases.size, 0);
    assert.ok(
      !f.ops.some(
        (x) => x.op.includes("takeover") || x.op.includes("terminal"),
      ),
    );
  },
);
both(
  "view-only lease, room rotation, revoke, logout and connection disposal fail closed",
  async (t, real) => {
    const f = await fixture(t, real),
      a = f.client("phone-a", "connection-a"),
      b = f.client("phone-b", "connection-b");
    const va = (await f.attach(a, "view")).data;
    assert.equal(va.canSend, false);
    assert.equal((await f.snap(a, va.grant)).data.canSend, false);
    assert.equal(
      (
        await a.request(
          "POST",
          f.base + "/prompt",
          { generation: 1, id: randomUUID(), text: "no" },
          va.grant,
        )
      ).data.code,
      "read_only",
    );
    const wb = (await f.attach(b)).data;
    await f.cooperative.revoke("phone-a");
    assert.equal((await f.snap(a, va.grant)).status, 403);
    assert.ok(!f.leases.has(va.grant));
    assert.ok(f.leases.has(wb.grant));
    assert.equal(
      (await f.attach(f.client("phone-a", "next-connection"))).status,
      403,
    );
    f.host.generation = 2;
    assert.equal((await f.snap(b, wb.grant)).data.code, "stale");
    const nb = (await f.attach(b, "prompt", 2)).data;
    assert.equal((await f.snap(b, nb.grant, 2)).status, 200);
    await b.close();
    assert.ok(!f.leases.has(nb.grant));
    const again = f.client("phone-b", "new-connection"),
      againGrant = (await f.attach(again, "prompt", 2)).data.grant;
    await f.cooperative.close();
    assert.ok(!f.leases.has(againGrant));
    assert.equal((await f.attach(f.client("phone-c", "new-c"))).status, 403);
  },
);
test(
  "owner-only directory, descriptor, exact endpoint and socket are mandatory",
  { skip: unixSkip || process.platform === "win32" },
  async (t) => {
    const f = await fixture(t, true),
      a = f.client("p", "c"),
      orig = await fs.readFile(f.file, "utf8");
    await fs.chmod(f.dir, 0o755);
    assert.equal((await a.request("GET", "/collab/live")).status, 403);
    await fs.chmod(f.dir, 0o700);
    await fs.chmod(f.file, 0o644);
    assert.equal((await f.attach(a)).status, 403);
    await fs.chmod(f.file, 0o600);
    await fs.writeFile(
      f.file,
      JSON.stringify({ ...JSON.parse(orig), endpoint: "/outside/peer.sock" }),
    );
    assert.equal((await f.attach(a)).status, 403);
    await fs.writeFile(f.file, orig);
    await fs.chmod(f.endpoint, 0o666);
    assert.equal((await f.attach(a)).status, 403);
    assert.equal(f.ops.length, 0);
  },
);

test(
  "default POSIX registry refuses unsafe directories, symlinks, regular-file endpoints and arbitrary paths without connecting",
  { skip: process.platform === "win32" },
  async (t) => {
    const dir = await fs.mkdtemp(join(tmpdir(), "ol-perm-")),
      id = hex(16),
      token = hex(32),
      probe = new CooperativeLive({ directory: dir });
    t.after(async () => {
      await probe.close();
      await fs.rm(dir, { recursive: true, force: true });
    });
    const p = probe.connect({
      peerDeviceId: "test-device",
      connectionId: "verified-connection",
    });
    const attach = () =>
      p.handle({
        url: new URL("http://local/collab/live/" + id + "/attach"),
        method: "POST",
        body: JSON.stringify({ generation: 1 }),
      });
    const list = () =>
      p.handle({ url: new URL("http://local/collab/live"), method: "GET" });
    const file = join(dir, id + ".json"),
      ep = join(dir, id + ".sock");
    await fs.chmod(dir, 0o755);
    assert.equal((await list()).status, 403);
    await fs.chmod(dir, 0o700);
    await fs.writeFile(ep, "not a socket", { mode: 0o600 });
    await fs.writeFile(
      file,
      JSON.stringify({ v: 1, instanceId: id, endpoint: ep, token }),
      { mode: 0o644 },
    );
    assert.equal((await attach()).status, 403);
    await fs.chmod(file, 0o600);
    assert.equal((await attach()).status, 403);
    await fs.writeFile(
      file,
      JSON.stringify({
        v: 1,
        instanceId: id,
        endpoint: "/unrelated.sock",
        token,
      }),
    );
    assert.equal((await attach()).status, 403);
    await fs.rename(file, file + ".saved");
    await fs.symlink(file + ".saved", file);
    assert.equal((await attach()).status, 403);
  },
);

test("actual vendored DSH controller admits only a pinned authenticated channel before creating the per-peer router", async () => {
  const { ConnectionController } =
    await import("../vendor/dsh-remote-host.mjs");
  const app = new CooperativeLive(),
    calls = [];
  const ctl = new ConnectionController(
    { isTrusted: (id, key) => id === "phone" && key === "pinned-fixture-key" },
    (peer, send) => {
      calls.push([peer.peerDeviceId, peer.connectionId]);
      return createTunnelRouter({ port: 1, token: "unused" }, send, {
        cooperative: app,
        peer,
      });
    },
  );
  const channel = (
    pub,
    protocol = "Noise_IK_25519_ChaChaPoly_SHA256",
    conn = "fixture-connection",
  ) => ({
    peerDeviceId: "phone",
    peerIdentityKey: pub,
    mode: "Relay",
    security: {
      protocol,
      connectionId: conn,
      membershipId: "fixture-membership",
    },
    onMessage: () => () => {},
    send: async () => {},
    close: async () => {},
  });
  await assert.rejects(ctl.accept(channel("pinned-fixture-key", "not-noise")), {
    code: "SECURE_CHANNEL_FAILED",
  });
  await assert.rejects(ctl.accept(channel("wrong-fixture-key")), {
    code: "PEER_IDENTITY_MISMATCH",
  });
  assert.deepEqual(calls, []);
  assert.equal(app.peers.size, 0);
  await ctl.accept(channel("pinned-fixture-key"));
  assert.deepEqual(calls, [["phone", "fixture-connection"]]);
  assert.equal(app.peers.size, 1);
  await ctl.accept(
    channel("pinned-fixture-key", undefined, "fresh-connection"),
  );
  assert.equal(app.peers.size, 1);
  assert.deepEqual(calls.at(-1), ["phone", "fresh-connection"]);
  await ctl.revoke("phone");
  assert.equal(app.peers.size, 0);
  await ctl.close();
});
