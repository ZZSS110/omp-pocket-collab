// SPDX-License-Identifier: Apache-2.0
// Paired-device collaboration. This module has no shell, terminal, RPC-session constructor, or takeover path.
import {requirePocketRuntimeRoot} from "./pocket-layout.mjs";
import { constants, promises as fs } from "node:fs";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { timingSafeEqual } from "node:crypto";
import { FreshSessions, isLifecyclePath, ownerAutoShareEnabled } from "./fresh-sessions.mjs";
import { sanitizeActivity } from "./collab-activity-view.mjs";

const instance = (value) =>
  typeof value === "string" && value.length === 32 && /^[a-f0-9]+$/.test(value);
const secret = (value) =>
  typeof value === "string" && value.length === 64 && /^[a-f0-9]+$/.test(value);
const plain = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const peerId = (x) =>
  typeof x === "string" &&
  x.length > 0 &&
  x.length <= 160 &&
  !/[^a-zA-Z0-9_:.@-]/.test(x);
const generation = (n) => Number.isSafeInteger(n) && n > 0;
const access = (a) => a === "prompt" || a === "view";
const uuid = (x) =>
  typeof x === "string" &&
  x.length === 36 &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
const equal = (a, b) =>
  secret(a) &&
  secret(b) &&
  timingSafeEqual(Buffer.from(a, "ascii"), Buffer.from(b, "ascii"));
const own = (obj, keys) =>
  plain(obj) && Object.keys(obj).every((k) => keys.includes(k));
const safeTitle = (s) =>
  typeof s === "string"
    ? s
        .replace(
          /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu,
          " ",
        )
        .slice(0, 200)
    : "";
const MAX_FRAME = 768 * 1024,
  MAX_BODY = 24 * 1024,
  MAX_LEASES = 16,
  LEASE_MS = 45_000;
const CODES = Object.freeze({
  denied: 403,
  read_only: 403,
  stale: 409,
  busy: 409,
  gone: 410,
  invalid: 400,
  dropped: 409,
  unsupported: 501,
  goal_disabled: 403,
  goal_conflict: 409,
  unavailable: 503,
  limit: 429,
  missing: 404,
  uncertain: 503,
});
export class CooperativeError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
const Fault = CooperativeError;
function deny(code) {
  throw new Fault(code);
}
function result(code, body) {
  return { status: code, body };
}
function failed(code) {
  return result(Object.hasOwn(CODES, code) ? CODES[code] : 503, {
    error: code,
    code,
  });
}
export const isCooperativePath = (pathname) =>
  pathname === "/collab" || pathname.startsWith("/collab/");
function protectedStat(st) {
  return (
    typeof process.geteuid === "function" &&
    st.uid === process.geteuid() &&
    (st.mode & 0o077) === 0
  );
}
async function checkedDir(dir) {
  if (!isAbsolute(dir) || process.platform === "win32") deny("unsupported");
  let st;
  try {
    st = await fs.lstat(dir);
  } catch (e) {
    if (e.code === "ENOENT") return false;
    deny("unavailable");
  }
  if (!st.isDirectory() || !protectedStat(st)) deny("denied");
  const parent = await fs.lstat(dirname(dir));
  if (
    !parent.isDirectory() ||
    ![0, process.geteuid()].includes(parent.uid) ||
    (parent.mode & 0o022 && !(parent.uid === 0 && parent.mode & 0o1000))
  )
    deny("denied");
  return true;
}
async function descriptor(dir, id) {
  if (!instance(id) || !(await checkedDir(dir))) deny("gone");
  const file = join(dir, id + ".json"),
    endpoint = join(dir, id + ".sock");
  let fd;
  try {
    fd = await fs.open(
      file,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const st = await fd.stat();
    if (!st.isFile() || !protectedStat(st) || st.size < 2 || st.size > 4096)
      deny("denied");
    const buf = Buffer.alloc(4097);
    const { bytesRead } = await fd.read(buf, 0, buf.length, 0);
    if (bytesRead > 4096) deny("denied");
    const row = JSON.parse(buf.subarray(0, bytesRead).toString("utf8"));
    if (
      row?.v !== 1 ||
      row.instanceId !== id ||
      row.endpoint !== endpoint ||
      !secret(row.token)
    )
      deny("denied");
    const socket = await fs.lstat(endpoint);
    if (!socket.isSocket() || !protectedStat(socket)) deny("denied");
    return { id, endpoint, token: row.token };
  } catch (e) {
    if (e instanceof Fault) throw e;
    deny(e.code === "ENOENT" ? "gone" : "denied");
  } finally {
    await fd?.close();
  }
}
async function ipc(desc, op, args, isCurrent = () => true) {
  return new Promise((ok, reject) => {
    let sent = false,
      settled = false,
      size = 0;
    const chunks = [],
      socket = createConnection(desc.endpoint);
    const finish = (err, data) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (err) reject(err);
      else ok(data);
    };
    const lost = () =>
      finish(new Fault((op === "prompt" || op === "goal-set" || op === "tool-approval") && sent ? "uncertain" : "gone"));
    const timer = setTimeout(lost, op === "info" ? 750 : 2500);
    socket.on("error", lost);
    socket.on("end", lost);
    socket.on("close", lost);
    socket.once("connect", () => {
      if (!isCurrent()) {
        finish(new Fault("denied"));
        return;
      }
      sent = true;
      socket.write(
        JSON.stringify({
          v: 1,
          token: desc.token,
          instanceId: desc.id,
          op,
          ...args,
        }) + "\n",
      );
    });
    socket.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_FRAME) {
        lost();
        return;
      }
      const eol = chunk.indexOf(10);
      chunks.push(eol < 0 ? chunk : chunk.subarray(0, eol));
      if (eol < 0) return;
      try {
        const r = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (r?.ok === true && plain(r.data)) finish(null, r.data);
        else if (r?.ok === false && Object.hasOwn(CODES, r.error))
          finish(new Fault(r.error));
        else lost();
      } catch {
        lost();
      }
    });
  });
}
function readApprovalCards(input) {
  if (!Array.isArray(input) || input.length > 8) return [];
  const ids = new Set(), output = [];
  for (const p of input) {
    if (!plain(p) || !instance(p.id) || ids.has(p.id) ||
        typeof p.tool !== "string" || !/^[a-zA-Z0-9_.:-]{1,80}$/.test(p.tool) ||
        typeof p.description !== "string" || !p.description.trim() ||
        p.description.length > 4000 ||
        /[\p{Cc}\p{Cf}]/u.test(p.description.replace(/[\t\n]/g, "")) ||
        p.canAllowOnce !== true || p.canDeny !== true) continue;
    ids.add(p.id);
    output.push({ id:p.id, tool:p.tool, description:p.description,
      canAllowOnce:true, canDeny:true });
  }
  return output;
}
function readBody(text, allowed) {
  if (typeof text !== "string" || Buffer.byteLength(text) > MAX_BODY)
    deny("invalid");
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    deny("invalid");
  }
  if (!own(body, allowed) || !generation(body.generation)) deny("invalid");
  return body;
}
function readGrant(headers) {
  const found = Object.entries(plain(headers) ? headers : {}).filter(
    ([k]) => k.toLowerCase() === "x-omp-collab-grant",
  );
  return found.length === 1 ? found[0][1] : undefined;
}
function textMessages(arr) {
  if (!Array.isArray(arr) || arr.length > 24) deny("unavailable");
  return arr.map((m) => {
    if (
      !plain(m) ||
      !["assistant", "user"].includes(m.role) ||
      typeof m.text !== "string" ||
      m.text.length > 2000
    )
      deny("unavailable");
    return {
      role: m.role,
      text: m.text,
      ...(m.partial === true ? { partial: true } : {}),
    };
  });
}
async function localIds(dir) {
  if (!(await checkedDir(dir))) return [];
  let dh;
  try {
    dh = await fs.opendir(dir);
  } catch {
    deny("unavailable");
  }
  const ids = [];
  for await (const entry of dh) {
    if (
      entry.isFile() &&
      entry.name.endsWith(".json") &&
      instance(entry.name.slice(0, -5))
    )
      ids.push(entry.name.slice(0, -5));
    if (ids.length >= 128) break;
  }
  return ids;
}
const unixRegistry = Object.freeze({ ids: localIds, descriptor, query: ipc });
export class CooperativeLive {
  constructor({
    directory = join(requirePocketRuntimeRoot(),"live"),
    registry = unixRegistry,
    lifecycle = new FreshSessions(join(requirePocketRuntimeRoot(),"fresh"), { canPublish: ownerAutoShareEnabled }),
  } = {}) {
    this.registry = registry;
    this.lifecycle = lifecycle;
    this.dir = isAbsolute(directory) ? resolve(directory) : directory;
    this.peers = new Set();
    this.blocked = new Set();
    this.paused = false;
  }
  /**
   * Called MANY LAYERS AFTER the Noise channel's pinned public key check, only by the DSH host router factory.
   * Never construct this identity from a request body, header, Linux PID, relay URL, or machine name.
   */
  connect(context) {
    if (
      this.paused ||
      this.blocked.has(context?.peerDeviceId) ||
      !peerId(context?.peerDeviceId) ||
      !peerId(context?.connectionId) ||
      this.peers.size >= 32
    )
      return null;
    const p = new Peer(this, context.peerDeviceId, context.connectionId);
    this.peers.add(p);
    return p;
  }
  resume() {
    this.paused = false;
  }
  revoke(deviceId) {
    if (peerId(deviceId)) this.blocked.add(deviceId);
    return Promise.allSettled(
      [...this.peers]
        .filter((p) => p.identity.peerId === deviceId)
        .map((p) => p.close()),
    );
  }
  close() {
    this.paused = true;
    return Promise.allSettled([...this.peers].map((p) => p.close()));
  }
}
class Peer {
  constructor(owner, p, c) {
    this.owner = owner;
    this.identity = { peerId: p, connectionId: c };
    this.grants = new Map();
    this.pending = new Set();
    this.closed = false;
  }
  async close() {
    if (this.closed) return;
    this.closed = true;
    this.owner.peers.delete(this);
    const leases = [...this.grants.values()];
    this.grants.clear();
    await Promise.allSettled(leases.map((g) => this.drop(g)));
  }
  async samePublication(g) {
    const fresh = await this.owner.registry.descriptor(
      this.owner.dir,
      g.desc.id,
    );
    // A revoked/replaced socket must never receive an old grant or descriptor secret.
    if (
      fresh.id !== g.desc.id ||
      fresh.endpoint !== g.desc.endpoint ||
      fresh.token !== g.desc.token
    )
      deny("stale");
    return fresh;
  }
  async drop(g) {
    return this.owner.registry.query(await this.samePublication(g), "detach", {
      ...this.identity,
      generation: g.generation,
      grant: g.grant,
    });
  }
  current() {
    return !this.closed;
  }
  assertLive() {
    if (this.closed) deny("denied");
  }
  async list() {
    const ids = await this.owner.registry.ids(this.owner.dir);
    const out = [];
    for (let i = 0; i < ids.length; i += 8) {
      this.assertLive();
      await Promise.all(
        ids.slice(i, i + 8).map(async (id) => {
          try {
            const d = await this.owner.registry.descriptor(this.owner.dir, id),
              h = await this.owner.registry.query(d, "info", {}, () =>
                this.current(),
              );
            if (
              h.instanceId !== id ||
              !generation(h.generation) ||
              typeof h.sessionId !== "string"
            )
              return;
            const g = this.grants.get(id),
              attached =
                !!g && g.generation === h.generation && g.expires > Date.now();
            if (g && !attached) this.grants.delete(id);
            out.push({
              instanceId: id,
              generation: h.generation,
              sessionId: safeTitle(h.sessionId),
              title: safeTitle(h.title),
              busy: h.busy !== false,
              attached,
              access: h.access === "prompt" ? "prompt" : "view",
              canSend: h.access === "prompt",
            });
          } catch {
            /* stale, unsafe and unresponsive registry entries are not exported */
          }
        }),
      );
    }
    return out.sort((a, b) => a.instanceId.localeCompare(b.instanceId));
  }
  async handle({ url, method, body, headers }) {
    try {
      this.assertLive();
      if (isLifecyclePath(url.pathname)) {
        return await this.owner.lifecycle.handle({
          peerDeviceId: this.identity.peerId, isCurrent: () => this.current(), url, method, body,
        });
      }
      if (
        url.pathname === "/collab/live" &&
        method === "GET" &&
        !url.search &&
        !body
      ) {
        const sessions = await this.list();
        this.assertLive();
        return result(200, { version: 1, sessions });
      }
      const m =
        /^\/collab\/live\/([a-f0-9]{32})\/(attach|snapshot|prompt|goal-set|tool-approval|detach)$/.exec(
          url.pathname,
        );
      if (!m) deny("missing");
      const [, id, op] = m;
      let g, b;
      if (op === "snapshot") {
        const values = url.searchParams.getAll("generation");
        if (
          method !== "GET" ||
          body ||
          values.length !== 1 ||
          [...url.searchParams.keys()].some((k) => k !== "generation") ||
          !/^[1-9][0-9]{0,15}$/.test(values[0]) ||
          !generation(Number(values[0]))
        )
          deny("invalid");
        g = Number(values[0]);
      } else {
        if (method !== "POST" || url.search) deny("invalid");
        b = readBody(
          body,
          op === "attach"
            ? ["generation", "access"]
            : op === "prompt"
              ? ["generation", "id", "text"]
              : op === "goal-set"
                ? ["generation", "id", "objective"]
                : op === "tool-approval"
                  ? ["generation", "id", "approvalId", "decision"]
                  : ["generation"],
        );
        g = b.generation;
      }
      const args = { ...this.identity, generation: g };
      if (op === "attach") {
        const requested = b.access;
        if (requested !== undefined && !access(requested)) deny("invalid");
        if (this.pending.has(id)) deny("busy");
        for (const [key, gr] of this.grants)
          if (gr.expires <= Date.now()) this.grants.delete(key);
        if (
          !this.grants.has(id) &&
          this.grants.size + this.pending.size >= MAX_LEASES
        )
          deny("limit");
        this.pending.add(id);
        try {
          const desc = await this.owner.registry.descriptor(this.owner.dir, id);
          this.assertLive();
          const h = await this.owner.registry.query(
            desc,
            "attach",
            { ...args, ...(requested ? { access: requested } : {}) },
            () => this.current(),
          );
          if (
            h.instanceId !== id ||
            h.generation !== g ||
            !secret(h.grant) ||
            !access(h.access) ||
            (requested === "view" && h.access !== "view")
          )
            deny("denied");
          const gr = {
            desc,
            generation: g,
            grant: h.grant,
            access: h.access,
            expires: Date.now() + LEASE_MS,
          };
          if (this.closed) {
            void this.drop(gr).catch(() => {});
            deny("denied");
          }
          this.grants.set(id, gr);
          return result(200, {
            version: 1,
            instanceId: id,
            generation: g,
            grant: gr.grant,
            access: gr.access,
            canSend: gr.access === "prompt",
          });
        } finally {
          this.pending.delete(id);
        }
      }
      const gr = this.grants.get(id);
      if (!gr) deny("denied");
      if (gr.generation !== g) deny("stale");
      if (!equal(gr.grant, readGrant(headers))) deny("denied");
      if (gr.expires <= Date.now()) {
        this.grants.delete(id);
        deny("denied");
      }
      const current = () => !this.closed && this.grants.get(id) === gr;
      if (op === "detach") {
        this.grants.delete(id);
        try {
          await this.drop(gr);
        } catch {} // now unreachable even if the local host disappeared
        return result(200, { ok: true, detached: true });
      }
      if (op === "prompt") {
        if (gr.access !== "prompt") deny("read_only");
        if (
          !uuid(b.id) ||
          typeof b.text !== "string" ||
          !b.text.trim() ||
          b.text.length > 4000 ||
          /^[\s\u200b-\u200f\ufeff]*[!/$]/u.test(b.text) ||
          /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(b.text)
        )
          deny("invalid");
      }
      if (op === "goal-set") {
        if (gr.access !== "prompt") deny("read_only");
        if (!uuid(b.id) || typeof b.objective !== "string" || !b.objective.trim() ||
            b.objective.length > 4000 || /[\u0000-\u001f\u007f]/u.test(b.objective)) deny("invalid");
      }
      const answer = op === "tool-approval";
      if (answer) {
        if (gr.access !== "prompt") deny("read_only");
        if (!uuid(b.id) || !instance(b.approvalId) ||
            (b.decision !== "once" && b.decision !== "deny")) deny("invalid");
      }
      const mutation = op === "prompt" || op === "goal-set" || answer;
      let data;
      try {
        data = await this.owner.registry.query(
          await this.samePublication(gr),
          op,
          {
            ...args,
            grant: gr.grant,
            ...(op === "prompt" ? { id: b.id, text: b.text } : {}),
            ...(op === "goal-set" ? { id: b.id, objective: b.objective } : {}),
            ...(answer ? { id: b.id, approvalId: b.approvalId, decision: b.decision } : {}),
          },
          current,
        );
      } catch (e) {
        if (["stale", "denied", "gone"].includes(e.code) && current())
          this.grants.delete(id);
        if (e.code === "uncertain" && mutation)
          return result(202, { version: 1, id: b.id, state: "unknown" });
        throw e;
      }
      if (!current()) deny("denied");
      gr.expires = Date.now() + LEASE_MS;
      if (mutation) {
        if (
          data.id !== b.id ||
          !(answer ? ["accepted", "expired", "refused", "unknown"] : ["accepted", "queued", "unknown"]).includes(data.state)
        )
          return result(202, { version: 1, id: b.id, state: "unknown" });
        return result(202, { version: 1, id: b.id, state: data.state });
      }
      if (
        data.instanceId !== id ||
        data.generation !== g ||
        !generation(data.revision) ||
        data.access !== gr.access
      )
        deny("stale");
      const activity = sanitizeActivity(data.activity);
      return result(200, {
        version: 1,
        instanceId: id,
        generation: g,
        revision: data.revision,
        access: gr.access,
        canSend: gr.access === "prompt",
        busy: data.busy !== false,
        messages: textMessages(data.messages),
        ...(activity ? { activity } : {}),
        ...(gr.access === "prompt" && data.canApprove === true
          ? { canApprove: true, approvals: readApprovalCards(data.approvals) }
          : {}),
      });
    } catch (e) {
      return failed(e instanceof Fault ? e.code : "unavailable");
    }
  }
}
