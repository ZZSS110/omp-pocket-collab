// SPDX-License-Identifier: Apache-2.0
// Internal, per-account OMP v19.4.9 guest adapter. No listener or route. The real
// Collab room key/token never leave this host. See the public method contracts below.
import { randomBytes, randomUUID, webcrypto } from "node:crypto";
import { WebSocket } from "ws";
import { createNativeCollabRoomResolver } from "./native-collab-room.mjs";

const subtle = webcrypto.subtle,
  MAX_FRAME = 8 * 1024 * 1024,
  CHUNK = 96 * 1024,
  STREAM_CAP = 12 * 1024 * 1024,
  GLOBAL_CAP = 32 * 1024 * 1024,
  MAX_STREAMS = 16,
  MAX_OPENING = 4;
const fail = (c) => {
  const e = new Error(c);
  e.code = c;
  return e;
};
const statuses = new Set([
  "native_join_delivery_unknown",
  "native_join_frame_limit",
  "native_join_protocol",
  "native_join_denied",
  "native_join_closed",
  "native_join_timeout",
  "native_join_backpressure",
  "native_join_unavailable",
  "native_join_wrong_room",
  "native_join_duplicate",
  "native_join_authentication",
  "native_join_reopen_required",
  "native_room_stale",
  "native_room_denied",
  "native_room_busy",
  "native_room_invalid",
  "native_room_unavailable",
  "native_room_origin",
  "native_room_configuration",
]);
const validCode = (c) => statuses.has(c);
const obj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const exact = (o, names) => obj(o) && Object.keys(o).every((k) => names.includes(k));
const smallId = (v) => typeof v === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(v);
const canonicalSession = (v) =>
  typeof v === "string" &&
  v.length === 36 &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
const timer = (f, ms) => {
  const t = setTimeout(f, ms);
  t.unref?.();
  return t;
};
function defer() {
  let yes, no;
  const promise = new Promise((a, b) => {
    yes = a;
    no = b;
  });
  return { promise, yes, no };
}
function checkShape(p) {
  // Check nesting/punctuation BEFORE JSON.parse (a host message may contain tool data).
  let q = false,
    esc = false,
    depth = 0,
    ops = 0;
  for (const b of p) {
    if (q) {
      if (esc) esc = false;
      else if (b === 92) esc = true;
      else if (b === 34) q = false;
      continue;
    }
    if (b === 34) {
      q = true;
      continue;
    }
    if (b === 123 || b === 91) {
      if (++depth > 64) throw fail("native_join_frame_limit");
    } else if (b === 125 || b === 93) {
      if (--depth < 0) throw fail("native_join_protocol");
    } else if (b !== 44 && b !== 58) continue;
    if (++ops > 100000) throw fail("native_join_frame_limit");
  }
  if (q || esc || depth !== 0) throw fail("native_join_protocol");
  let f;
  try {
    f = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(p));
  } catch {
    throw fail("native_join_protocol");
  }
  if (!obj(f) || typeof f.t !== "string") throw fail("native_join_protocol");
  return f;
}
function projectWireModel(f) {
  // Native CollabHost assigns its full provider model object to state.model;
  // pi-wire promises only these four display fields. Do not forward transport
  // configuration, provider headers/keys or endpoint URLs from that object.
  if ((f.t !== "welcome" && f.t !== "state") || !own(f.state, "model")) return false;
  const source = f.state.model,
    display = {};
  if (obj(source)) {
    for (const k of ["id", "name", "provider"])
      if (
        typeof source[k] === "string" &&
        source[k].length > 0 &&
        source[k].length <= 256 &&
        /^[\p{L}\p{N}][\p{L}\p{N} ._+()/:-]*$/u.test(source[k]) &&
        !/(?:[A-Za-z][A-Za-z0-9+.-]*:\/\/|\/\/|(?:^|\s)(?:Bearer\s|sk[-_]|ghp_|github_pat_|xox[baprs]-)|(?:api[-_ ]?key|access[-_ ]?token|password|secret)\s*[:=]|^[^\s/]+\.[a-z]{2,}(?::[0-9]+)?(?:\/|$))/iu.test(
          source[k],
        )
      )
        display[k] = source[k];
    if (
      source.contextWindow === null ||
      (Number.isSafeInteger(source.contextWindow) && source.contextWindow >= 0)
    )
      display.contextWindow = source.contextWindow;
  }
  if (display.id && display.provider) f.state.model = display;
  else delete f.state.model;
  return true;
}

// Only the essentials our first mobile live view actually renders are released.
// Incoming v3 frames often have runtime-only extra fields (provider config,
// complete run messages and tool data). Never relay those objects wholesale.
function liveState(src) {
  const n = (x) => Number.isSafeInteger(x) && x >= 0;
  const st = {
    isStreaming: src.isStreaming === true,
    isAborting: src.isAborting === true,
    queuedMessageCount: n(src.queuedMessageCount) ? src.queuedMessageCount : 0,
    cwd: "",
    participants: [],
  };
  if (obj(src.model)) st.model = src.model; // reduced by projectWireModel before sealing
  if (
    typeof src.thinkingLevel === "string" &&
    ["off", "minimal", "low", "medium", "high", "xhigh", "max", "inherit"].includes(src.thinkingLevel)
  )
    st.thinkingLevel = src.thinkingLevel;
  if (obj(src.contextUsage) && n(src.contextUsage.tokens) && n(src.contextUsage.contextWindow))
    st.contextUsage = { tokens: src.contextUsage.tokens, contextWindow: src.contextUsage.contextWindow };
  return st;
}
function liveBody(body) {
  if (typeof body === "string") return body;
  if (!Array.isArray(body)) return [];
  return body
    .filter((b) => obj(b) && b.type === "text" && typeof b.text === "string")
    .map((b) => ({ type: "text", text: b.text }));
}
function projectLive(s, f) {
  if (f.t === "state") return { t: "state", state: liveState(f.state) };
  if (f.t === "bye") return { t: "bye", reason: "room closed" };
  if (f.t === "error")
    return { t: "error", message: "host reported an error", ...(f.resync === true ? { resync: true } : {}) };
  if (f.t === "event") {
    const e = f.event,
      k = e.type;
    if (k === "agent_start") {
      s.priorRun = false;
      s.assistantStamps.clear();
      return { t: "event", event: { type: k } };
    }
    // On join mid-run, never forward the old run's cumulative assistant payloads.
    if (s.priorRun) return null;
    if (["agent_end", "turn_start", "turn_end"].includes(k)) return { t: "event", event: { type: k } };
    if (["message_start", "message_update", "message_end"].includes(k)) {
      const m = e.message;
      if (!obj(m) || m.role !== "assistant" || !Number.isSafeInteger(m.timestamp) || m.timestamp < 0)
        return null;
      if (k === "message_start") {
        if (s.assistantStamps.size >= 512) throw fail("native_join_reopen_required");
        s.assistantStamps.add(m.timestamp);
      }
      if (!s.assistantStamps.has(m.timestamp)) return null;
      return {
        t: "event",
        event: {
          type: k,
          message: { role: "assistant", timestamp: m.timestamp, content: liveBody(m.content) },
        },
      };
    }
    return null;
  }
  if (f.t !== "entry" || s.priorRun) return null;
  const e = f.entry;
  if (
    !smallId(e.id) ||
    !own(e, "parentId") ||
    (e.parentId !== null && !smallId(e.parentId)) ||
    e.parentId === e.id
  )
    return null;
  const base = { id: e.id, parentId: e.parentId };
  if (own(e, "activeLeafId") && (e.activeLeafId === null || smallId(e.activeLeafId)))
    base.activeLeafId = e.activeLeafId;
  const m = e.message;
  if (
    e.type === "message" &&
    obj(m) &&
    ["user", "assistant"].includes(m.role) &&
    m.synthetic !== true &&
    Number.isSafeInteger(m.timestamp) &&
    m.timestamp >= 0 &&
    (m.role !== "assistant" || s.assistantStamps.has(m.timestamp))
  ) {
    if (m.role === "assistant") s.assistantStamps.delete(m.timestamp);
    return {
      t: "entry",
      entry: {
        ...base,
        type: "message",
        message: { role: m.role, timestamp: m.timestamp, content: liveBody(m.content) },
      },
    };
  }
  if (e.type === "custom_message" && e.customType === "collab-prompt" && e.display === true)
    return {
      t: "entry",
      entry: {
        ...base,
        type: "custom_message",
        customType: "collab-prompt",
        display: true,
        content: liveBody(e.content),
      },
    };
  // Preserve live lineage for branches without transmitting hidden summaries,
  // tool output, attachments, identity metadata or orphan assistant text.
  return {
    t: "entry",
    entry: { ...base, type: "custom_message", customType: "omitted", display: false, content: "" },
  };
}

function checkHostFrame(f) {
  const ids = (v) => Number.isSafeInteger(v) && v >= 0;
  const rows = (v) => Array.isArray(v) && v.length <= 25000 && v.every(obj);
  switch (f.t) {
    case "welcome":
      return (
        f.proto === 3 &&
        obj(f.header) &&
        f.header.type === "session" &&
        canonicalSession(f.header.id) &&
        obj(f.state) &&
        rows(f.agents) &&
        ids(f.entryCount) &&
        f.entryCount <= 500000 &&
        (!own(f, "readOnly") || typeof f.readOnly === "boolean")
      );
    case "snapshot-chunk":
      return rows(f.entries) && typeof f.final === "boolean";
    case "entry":
      return obj(f.entry);
    case "event":
      return obj(f.event);
    case "state":
      return obj(f.state);
    case "agents":
      return rows(f.agents);
    case "bus":
      return ["task:subagent:progress", "task:subagent:lifecycle"].includes(f.channel) && own(f, "data");
    case "ui-request":
      return obj(f.request);
    case "ui-request-end":
      return ids(f.reqId);
    case "transcript":
      return ids(f.reqId) && ids(f.newSize) && typeof f.text === "string";
    case "bye":
      return typeof f.reason === "string";
    case "error":
      return typeof f.message === "string" && (!own(f, "resync") || f.resync === true);
    default:
      return false;
  }
}
function importAes(b) {
  return subtle.importKey("raw", b, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}
async function seal(key, p, peer = 0) {
  const iv = randomBytes(12);
  const cipher = await subtle.encrypt({ name: "AES-GCM", iv }, key, p);
  const out = Buffer.allocUnsafe(16 + cipher.byteLength);
  out.writeUInt32BE(peer);
  iv.copy(out, 4);
  Buffer.from(cipher).copy(out, 16);
  return out;
}
/**
 * Construct EXACTLY once per signed-in host account (not per remote message).
 * authorize(verifiedPeer, frozenListing, requestedAccess) synchronously returns
 * the same host-minted active lease object or null; it checks current pinned
 * Noise connection, host opt-in/identity and CURRENT registry generation.
 * writeNoise(verifiedPeer,event,{signal,isAuthorized}) writes ONLY to that exact
 * Noise session, checks the guard immediately before encryption/emission even if
 * delayed, honors AbortSignal and resolves with backpressure (no unbounded queue).
 * Never implement this sink with room broadcasts, HTTP, logs or generic events.
 * listNow/runLink are optional trusted local resolver test seams, NEVER RPC args.
 *
 * open(peer,{instanceId,generation,access},requestedAccess='view'): receipt after
 * native welcome is checked and delivered. Install the Noise listener first.
 * prompt(peer,stream,{requestId,text,followUp?}): explicitly requested plain text
 * only after snapshot completion; no terminal/slash dispatch or semantic ACK.
 * close(peer,stream): leaves ONLY this guest. disconnect(peer)/stop(): immediate
 * hard release; call on every transport disconnect/host shutdown.
 */
export function createNativeCollabJoinStreams({
  relayOrigin,
  executable = "omp",
  authorize,
  writeNoise,
  liveOnly = false,
  listNow,
  runLink,
} = {}) {
  if (
    typeof relayOrigin !== "string" ||
    !/^ws:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(relayOrigin) ||
    Number(relayOrigin.split(":").at(-1)) > 65535 ||
    typeof authorize !== "function" ||
    typeof liveOnly !== "boolean" ||
    typeof writeNoise !== "function"
  )
    throw fail("native_join_configuration");
  const pinned = new URL(relayOrigin).origin,
    active = new Map(),
    lifetimes = new WeakMap();
  let stopped = false,
    globalBytes = 0;
  function currentLease(s) {
    try {
      const l = s.lease;
      return (
        !!l &&
        authorize(s.peer, s.selection, s.access) === l &&
        l.peer === s.peer &&
        l.instanceId === s.selection.instanceId &&
        l.generation === s.selection.generation &&
        l.access === s.initialAccess &&
        ["control", "view"].includes(l.access) &&
        (l.access === "control" || s.access === "view") &&
        Number.isSafeInteger(l.expiresAt) &&
        l.expiresAt > Date.now() &&
        (!l.signal || !l.signal.aborted)
      );
    } catch {
      return false;
    }
  }
  function current(s) {
    return (
      !stopped &&
      !s.dead &&
      active.get(s.peer) === s &&
      currentLease(s) &&
      (!s.nativeGuard || s.nativeGuard() === true)
    );
  }
  function guard(s) {
    if (!current(s)) throw fail("native_join_denied");
  }
  function need(peer, stream) {
    const s = active.get(peer);
    if (!s || s.id !== stream) throw fail("native_join_denied");
    if (!current(s)) {
      end(s, "native_join_denied", false);
      throw fail("native_join_denied");
    }
    return s;
  }
  function arm(s, ms) {
    clearTimeout(s.progressTimer);
    s.progressTimer = timer(() => end(s, "native_join_timeout"), ms);
  }
  function end(s, code = "native_join_closed", notify = true) {
    if (s.dead) return;
    const eligible = notify && s.welcomed && current(s);
    s.dead = true;
    if (active.get(s.peer) === s) active.delete(s.peer);
    clearInterval(s.watch);
    clearTimeout(s.progressTimer);
    s.lease?.signal?.removeEventListener?.("abort", s.revoke);
    s.cancel.abort();
    s.joined.no(fail(code));
    // Remove queued work; a currently running frame is charged until its worker returns.
    for (const b of s.queue) {
      s.bytes -= b.length;
      globalBytes -= b.length;
    }
    s.queue.length = 0;
    s.rawKey?.fill(0);
    s.token?.fill(0);
    s.ephemeral?.fill(0);
    s.rawKey = s.token = s.ephemeral = s.sessionKey = s.streamKey = null;
    s.seen.clear();
    s.attempted.clear();
    if (s.ws) {
      try {
        s.ws.terminate();
      } catch {}
    }
    if (eligible) {
      // This optional non-sensitive terminal notification is also bound at delivery.
      const ctl = new AbortController(),
        bounded = timer(() => ctl.abort(), 1000);
      const allowed = () =>
        !ctl.signal.aborted && !stopped && lifetimes.get(s.peer) === s.lifetime && currentLease(s);
      try {
        if (allowed())
          Promise.resolve(
            writeNoise(s.peer, Object.freeze({ type: "closed", stream: s.id, code }), {
              signal: ctl.signal,
              isAuthorized: allowed,
            }),
          )
            .catch(() => {})
            .finally(() => clearTimeout(bounded));
        else clearTimeout(bounded);
      } catch {
        clearTimeout(bounded);
      }
    }
  }
  async function noise(s, event) {
    guard(s);
    // An async sender which stops consuming must not hold an active stream forever.
    const stop = () => rejectWrite(fail("native_join_closed"));
    let rejectWrite;
    const cancelled = new Promise((_ok, no) => {
      rejectWrite = no;
    });
    s.cancel.signal.addEventListener("abort", stop, { once: true });
    const expiry = timer(() => end(s, "native_join_backpressure"), 10000);
    try {
      guard(s);
      const send = writeNoise(s.peer, Object.freeze(event), {
        signal: s.cancel.signal,
        isAuthorized: () => current(s),
      });
      await Promise.race([send, cancelled]);
      guard(s);
    } finally {
      clearTimeout(expiry);
      s.cancel.signal.removeEventListener("abort", stop);
    }
  }
  async function sendLocal(s, plain) {
    let p;
    try {
      guard(s);
      p = Buffer.from(JSON.stringify(plain));
      const sealed = await seal(s.sessionKey, p);
      guard(s); // last check immediately before ws.send
      if (s.ws.readyState !== WebSocket.OPEN || s.ws.bufferedAmount !== 0)
        throw fail("native_join_backpressure");
      // Actual acknowledgement from v3 is not available. Do not queue/reconnect.
      s.ws.send(sealed, { binary: true, compress: false }, (e) => {
        if (e) end(s, "native_join_delivery_unknown");
      });
    } finally {
      p?.fill(0);
    }
  }
  async function handle(s, packet) {
    guard(s);
    if (packet.length < 34 || packet.length > MAX_FRAME) throw fail("native_join_frame_limit");
    const peer = packet.readUInt32BE(0);
    if (s.nativePeer && peer !== 0 && peer !== s.nativePeer) throw fail("native_join_wrong_room");
    const iv = packet.subarray(4, 16),
      nonce = iv.toString("base64url");
    if (s.seen.has(nonce)) throw fail("native_join_duplicate");
    if (s.seen.size >= 65536) throw fail("native_join_reopen_required");
    let p;
    try {
      try {
        p = Buffer.from(await subtle.decrypt({ name: "AES-GCM", iv }, s.sessionKey, packet.subarray(16)));
      } catch {
        throw fail("native_join_authentication");
      }
      guard(s);
      s.seen.add(nonce);
      const f = checkShape(p);
      if (!checkHostFrame(f)) throw fail("native_join_protocol");
      if (!s.welcomed) {
        // Existing room broadcasts may be queued before this guest's targeted welcome.
        if (f.t !== "welcome") {
          if (f.t === "bye" || f.t === "error") throw fail("native_join_unavailable");
          return;
        }
        if (!peer || f.header.id !== s.sessionId || (s.access === "view") !== (f.readOnly === true))
          throw fail("native_join_wrong_room");
        s.nativePeer = peer;
        s.total = f.entryCount;
        s.welcomed = true;
        try {
          await noise(s, {
            type: "ready",
            stream: s.id,
            instanceId: s.selection.instanceId,
            generation: s.selection.generation,
            access: s.access,
            expectedSessionId: s.sessionId,
            viewSecret: s.ephemeral.toString("base64url"),
          });
        } finally {
          s.ephemeral?.fill(0);
          s.ephemeral = null;
        }
      } else if (f.t === "welcome") throw fail("native_join_reopen_required");
      if (f.t === "transcript") return; // no request API yet; never expose unsolicited file data
      if (s.access === "view" && f.t === "ui-request") throw fail("native_join_protocol");
      if (f.t === "snapshot-chunk") {
        if (
          s.live ||
          s.snapshotCount + f.entries.length > s.total ||
          (f.final && s.snapshotCount + f.entries.length !== s.total)
        )
          throw fail("native_join_protocol");
        s.snapshotCount += f.entries.length;
      }
      // Production RPCs always enable liveOnly. Upstream's snapshot may include
      // entries from BEFORE a TUI /clear. Validate the actual upstream counts
      // above, but never release its history or replayed UI to this new guest.
      let outbound = f;
      if (liveOnly) {
        if (f.t === "welcome") {
          s.priorRun = f.state.isStreaming !== false;
          s.assistantStamps = new Set();
          outbound = {
            t: "welcome",
            proto: 3,
            header: {
              type: "session",
              id: s.sessionId,
              timestamp:
                typeof f.header.timestamp === "string" &&
                /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/.test(f.header.timestamp)
                  ? f.header.timestamp
                  : "",
              cwd: "",
            },
            state: liveState(f.state),
            agents: [],
            entryCount: 0,
            ...(s.access === "view" ? { readOnly: true } : {}),
          };
        } else if (f.t === "snapshot-chunk") {
          if (!f.final) {
            arm(s, 30000);
            return;
          }
          outbound = { t: "snapshot-chunk", entries: [], final: true };
        } else {
          outbound = projectLive(s, f);
          if (!outbound) return;
        }
      }
      let data, projected;
      try {
        const modelProjected = projectWireModel(outbound);
        if (modelProjected || outbound !== f) projected = Buffer.from(JSON.stringify(outbound));
        data = await seal(s.streamKey, projected ?? p, peer);
      } finally {
        projected?.fill(0);
      }
      guard(s);
      const seq = s.seq++;
      for (let at = 0; at < data.length; at += CHUNK) {
        await noise(s, {
          type: "chunk",
          stream: s.id,
          seq,
          offset: at,
          total: data.length,
          data: data.subarray(at, at + CHUNK).toString("base64"),
        });
      }
      if (f.t === "welcome") {
        s.joined.yes(s.receipt);
        arm(s, 30000);
      }
      if (f.t === "snapshot-chunk") {
        if (f.final) {
          s.live = true;
          clearTimeout(s.progressTimer);
        } else arm(s, 30000);
      }
      if (f.t === "bye" || (f.t === "error" && f.resync === true)) end(s, "native_join_reopen_required");
    } finally {
      p?.fill(0);
    }
  }
  async function drain(s) {
    if (s.draining || s.dead) return;
    s.draining = true;
    try {
      while (s.queue.length && !s.dead) {
        const b = s.queue.shift();
        try {
          await handle(s, b);
        } finally {
          s.bytes -= b.length;
          globalBytes -= b.length;
        }
      }
    } catch (e) {
      end(s, validCode(e?.code) ? e.code : "native_join_unavailable");
    } finally {
      s.draining = false;
      if (s.endAfterFrames && !s.queue.length && !s.dead) end(s, s.endAfterFrames);
      if (!s.dead)
        try {
          s.ws.resume();
        } catch {
          end(s, "native_join_unavailable");
        }
    }
  }
  function afterFrames(s, code) {
    if (s.dead) return;
    // No more guest writes once the host/socket has begun closing.
    s.hostEnding = true;
    if (!s.draining && !s.queue.length) end(s, code);
    else s.endAfterFrames = code;
  }
  async function connect(s) {
    const r = createNativeCollabRoomResolver({
      relayOrigin,
      executable,
      authorize: (p, l, a) =>
        p === s.peer &&
        a === s.access &&
        l.instanceId === s.selection.instanceId &&
        l.generation === s.selection.generation &&
        currentLease(s) &&
        !s.dead
          ? s.lease
          : null,
      listNow,
      runLink,
      onRoom: (d) => {
        guard(s);
        // Private trusted canonical session id only; it does not enter a listing or generic receipt.
        if (
          !canonicalSession(d.sessionId) ||
          d.followRedirects !== false ||
          !/^[-_a-zA-Z0-9]{22}$/.test(d.roomId) ||
          d.endpoint !== pinned + "/r/" + d.roomId + "?role=guest" ||
          d.key?.length !== 32 ||
          (s.access === "control" ? d.writeToken?.length !== 16 : d.writeToken !== null)
        )
          throw fail("native_join_wrong_room");
        s.rawKey = Buffer.from(d.key);
        s.token = d.writeToken ? Buffer.from(d.writeToken) : null;
        s.nativeGuard = d.isAuthorized;
        s.sessionId = d.sessionId;
        s.ownerPid = d.pid; // from the exact private stock registry row; never public discovery
        s.endpoint = d.endpoint;
      },
    });
    await r.withRoom(s.peer, s.selection, s.access);
    guard(s);
    // Remove the native raw key as soon as its non-extractable crypto handle exists.
    s.ephemeral = randomBytes(32);
    const nativeCopy = s.rawKey,
      ephemeralCopy = s.ephemeral;
    let keys;
    try {
      keys = await Promise.all([importAes(nativeCopy), importAes(ephemeralCopy)]);
    } finally {
      nativeCopy.fill(0);
      s.rawKey = null;
    }
    guard(s);
    [s.sessionKey, s.streamKey] = keys;
    const ws = (s.ws = new WebSocket(s.endpoint, {
      agent: false,
      followRedirects: false,
      maxRedirects: 0,
      perMessageDeflate: false,
      handshakeTimeout: 5000,
      maxPayload: MAX_FRAME,
      maxFragments: 1024,
      maxBufferedChunks: 4096,
    }));
    ws.on("error", () => end(s, "native_join_unavailable"));
    ws.on("close", () => afterFrames(s, "native_join_closed"));
    ws.on("open", async () => {
      try {
        guard(s);
        await sendLocal(s, {
          t: "hello",
          proto: 3,
          name: "OMP Pocket",
          ...(s.token ? { writeToken: s.token.toString("base64url") } : {}),
        });
      } catch {
        end(s, "native_join_unavailable");
      } finally {
        s.token?.fill(0);
        s.token = null;
      }
    });
    ws.on("message", (b, binary) => {
      if (!current(s)) {
        end(s, "native_join_denied", false);
        return;
      }
      if (!binary) {
        if (Buffer.isBuffer(b) && b.length === 19 && b.toString() === '{"t":"room-closed"}')
          afterFrames(s, "native_join_closed");
        else end(s, "native_join_protocol");
        return;
      }
      if (
        !Buffer.isBuffer(b) ||
        b.length < 34 ||
        b.length > MAX_FRAME ||
        s.queue.length >= 32 ||
        s.bytes + b.length > STREAM_CAP ||
        globalBytes + b.length > GLOBAL_CAP
      ) {
        end(s, "native_join_frame_limit");
        return;
      }
      s.bytes += b.length;
      globalBytes += b.length;
      s.queue.push(b);
      try {
        ws.pause();
      } catch {
        end(s, "native_join_unavailable");
        return;
      }
      void drain(s);
    });
  }
  return Object.freeze({
    async open(peer, selection, access = "view") {
      if (
        !obj(peer) ||
        !exact(selection, ["instanceId", "generation", "access"]) ||
        !smallId(selection.instanceId) ||
        !Number.isSafeInteger(selection.generation) ||
        selection.generation < 1 ||
        !["view", "control"].includes(selection.access) ||
        !["view", "control"].includes(access) ||
        (selection.access === "view" && access === "control")
      )
        throw fail("native_join_denied");
      if (
        stopped ||
        active.size >= MAX_STREAMS ||
        active.has(peer) ||
        [...active.values()].filter((s) => !s.welcomed).length >= MAX_OPENING
      )
        throw fail("native_join_busy");
      const target = Object.freeze({
        instanceId: selection.instanceId,
        generation: selection.generation,
        access: selection.access,
      });
      let lease;
      try {
        lease = authorize(peer, target, access);
      } catch {}
      const s = {
        peer,
        selection: target,
        access,
        lease,
        initialAccess: lease?.access,
        id: randomUUID(),
        dead: false,
        welcomed: false,
        live: false,
        snapshotCount: 0,
        seq: 0,
        bytes: 0,
        queue: [],
        seen: new Set(),
        attempted: new Set(),
        joined: defer(),
        cancel: new AbortController(),
      };
      if (!currentLease(s)) throw fail("native_join_denied");
      s.receipt = Object.freeze({
        stream: s.id,
        instanceId: target.instanceId,
        generation: target.generation,
        access,
      });
      s.lifetime = {};
      lifetimes.set(peer, s.lifetime);
      active.set(peer, s);
      s.revoke = () => end(s, "native_join_denied", false);
      lease.signal?.addEventListener?.("abort", s.revoke, { once: true });
      s.watch = setInterval(() => {
        if (!current(s)) s.revoke();
      }, 100);
      s.watch.unref?.();
      arm(s, 15000);
      void connect(s).catch((e) => end(s, validCode(e?.code) ? e.code : "native_join_unavailable"));
      return s.joined.promise;
    },
    contextBinding(peer, stream) {
      const s=need(peer,stream);
      if(!s.welcomed||!s.live||s.hostEnding||!Number.isSafeInteger(s.ownerPid))return null;
      const valid=()=>current(s)&&s.live&&!s.hostEnding&&s.ws?.readyState===1;
      return valid()?Object.freeze({pid:s.ownerPid,instanceId:s.selection.instanceId,generation:s.selection.generation,
        access:s.selection.access,sessionId:s.sessionId,valid}):null;
    },
    async prompt(peer, stream, request) {
      const s = need(peer, stream);
      if (s.access !== "control" || !s.live || s.hostEnding) throw fail("native_join_denied");
      if (
        !exact(request, ["requestId", "text", "followUp"]) ||
        typeof request.requestId !== "string" ||
        !/^[a-zA-Z0-9_-]{8,96}$/.test(request.requestId) ||
        typeof request.text !== "string" ||
        !request.text.trim() ||
        Buffer.byteLength(request.text) > 64 * 1024 ||
        /^[\s]*[!/]/u.test(request.text) ||
        /[\u0000\u001b]/u.test(request.text) ||
        (own(request, "followUp") && typeof request.followUp !== "boolean")
      )
        throw fail("native_join_invalid_prompt");
      if (s.attempted.has(request.requestId)) throw fail("native_join_already_attempted");
      if (s.attempted.size >= 512) throw fail("native_join_reopen_required");
      if (s.sending) throw fail("native_join_busy");
      s.attempted.add(request.requestId);
      s.sending = true;
      try {
        await sendLocal(s, {
          t: "prompt",
          text: request.text,
          ...(request.followUp ? { followUp: true } : {}),
        });
        guard(s);
      } catch (e) {
        if (!current(s)) {
          end(s, "native_join_denied", false);
          throw fail("native_join_delivery_unknown");
        }
        if (e?.code === "native_join_backpressure") throw e;
        throw fail("native_join_delivery_unknown");
      } finally {
        s.sending = false;
      }
      return Object.freeze({ requestId: request.requestId, status: "sent_unconfirmed" });
    },
    close(peer, stream) {
      const s = need(peer, stream);
      end(s);
      return Object.freeze({ status: "closed" });
    },
    disconnect(peer) {
      lifetimes.delete(peer);
      const s = active.get(peer);
      if (s) end(s, "native_join_closed", false);
    },
    stop() {
      stopped = true;
      for (const s of active.values()) end(s, "native_join_closed", false);
    },
  });
}
