// SPDX-License-Identifier: MIT
// Protocol reference: can1357/oh-my-pi v19.4.9, packages/collab-web/scripts/local-relay.ts
// and packages/wire/src/index.ts. Attribution: ../vendor/LICENSE.omp-collab-relay.
// Internal transport only. Nothing listens on import; no CLI, discovery, shell,
// link parsing, credentials, arbitrary proxy or terminal. The caller must acquire
// and revalidate a paired, room-scoped lease BEFORE exposing a guest to a phone.
import { createServer } from "node:http";
import { performance } from "node:perf_hooks";
import { WebSocket, WebSocketServer } from "ws";

const LOOPBACK = "127.0.0.1";
const ROUTE = /^\/r\/([A-Za-z0-9_-]{10,64})\?role=(host|guest)$/;
const CLOSED = '{"t":"room-closed"}';
// Limits may be tightened (e.g. for a smaller host), never raised by a caller.
const CEILINGS = Object.freeze({
  rooms: 24,
  guestsPerRoom: 8,
  connections: 128,
  handshakes: 24,
  // OMP fetch-transcript returns up to 4 MiB JSONL; serializing its text into a
  // frame may double that size before the seal + envelope. A 4 MiB cap would
  // silently break large transcript replies. Tunnel records need separate chunking.
  frameBytes: 10 * 1024 * 1024,
  framesPerSecond: 4096,
  pendingFrames: 512,
  pendingBytes: 16 * 1024 * 1024,
  totalPendingBytes: 32 * 1024 * 1024,
  handshakeMs: 5000,
  closeMs: 750,
  heartbeatMs: 20000,
});
function settings(options) {
  const obj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  if (!obj(options) || Object.keys(options).some((k) => k !== "port" && k !== "limits"))
    throw new TypeError("Invalid local relay configuration.");
  const { port = 0, limits = {} } = options;
  if (!Number.isInteger(port) || port < 0 || port > 65535 || !obj(limits))
    throw new TypeError("Invalid local relay configuration.");
  const bound = { ...CEILINGS };
  for (const [k, v] of Object.entries(limits)) {
    if (!own(CEILINGS, k) || !Number.isSafeInteger(v) || v < 1 || v > CEILINGS[k])
      throw new TypeError("Invalid local relay limit.");
    bound[k] = v;
  }
  return { port, bound };
}
const deadline = (fn, ms) => {
  const t = setTimeout(fn, ms);
  t.unref?.();
  return t;
};

/**
 * Returns only the fixed loopback origin/port and an idempotent, awaitable stop().
 * Origin is for services on this machine, NOT for the phone. Missing and duplicate
 * rooms use native WS close codes, not successful room admission. No frame contents
 * or capability links are read or logged. Host disconnect tears down its guests.
 */
export async function startNativeCollabLocalRelay(options = {}) {
  const { port, bound } = settings(options);
  const rooms = new Map(),
    active = new Set(),
    raw = new Set(),
    handshaking = new Map();
  let stopped = false,
    stopping,
    checkStopped,
    authority,
    httpOrigin,
    totalPending = 0;
  const server = createServer(
    { maxHeaderSize: 8192, headersTimeout: bound.handshakeMs, requestTimeout: bound.handshakeMs },
    (_q, r) => {
      r.writeHead(404, { connection: "close" });
      r.end();
    },
  );
  server.maxHeadersCount = 32;
  server.maxConnections = bound.connections;
  const sockets = new WebSocketServer({
    noServer: true,
    clientTracking: false,
    perMessageDeflate: false,
    maxPayload: bound.frameBytes,
    maxFragments: 1024,
    maxBufferedChunks: 4096,
  });

  function endHandshake(s) {
    const timer = handshaking.get(s);
    if (timer) {
      clearTimeout(timer);
      handshaking.delete(s);
    }
  }
  // Explicit absolute deadline, independent of an HTTP parser's sweep interval.
  server.on("connection", (s) => {
    if (stopped || raw.size >= bound.connections || handshaking.size >= bound.handshakes) {
      s.destroy();
      return;
    }
    raw.add(s);
    handshaking.set(
      s,
      deadline(() => {
        endHandshake(s);
        s.destroy();
      }, bound.handshakeMs),
    );
    s.on("error", () => s.destroy());
    s.once("close", () => {
      endHandshake(s);
      raw.delete(s);
    });
  });
  server.on("clientError", (_e, s) => s.destroy());

  // Only write the 4-byte routing prefix. Opaque payload may not even be JSON.
  // Charge outbound data until the runtime reports it written; cap both tracking
  // and socket-buffered bytes (they may overlap). No unbounded fallback queue.
  function send(c, data, binary) {
    const n = data.length,
      ws = c.ws;
    if (
      c.retired ||
      ws.readyState !== WebSocket.OPEN ||
      c.inflight >= bound.pendingFrames ||
      Math.max(c.charge, ws.bufferedAmount) + n > bound.pendingBytes ||
      totalPending + n > bound.totalPendingBytes
    )
      return false;
    c.inflight++;
    c.charge += n;
    totalPending += n;
    let completed = false;
    function done(e) {
      if (completed) return;
      completed = true;
      if (!c.finished) {
        c.inflight--;
        c.charge -= n;
        totalPending -= n;
      }
      if (e && !c.retired) retire(c, 1011, "transport error");
    }
    try {
      ws.send(data, { binary, compress: false }, done);
      return true;
    } catch {
      done();
      return false;
    }
  }
  function tell(c, kind, peer) {
    return send(c, JSON.stringify({ t: kind, peer }), false);
  }
  function forget(c) {
    // Room object identity, not a possibly-reused room name/guest number, owns
    // teardown. Delayed events from old/rejected sockets cannot touch new peers.
    const r = c.room;
    c.room = undefined;
    if (!r || rooms.get(r.id) !== r) return;
    if (r.host === c) {
      rooms.delete(r.id);
      for (const g of r.guests.values()) {
        send(g, CLOSED, false);
        retire(g, 4001, "room closed");
      }
      r.guests.clear();
    } else if (r.guests.get(c.peer) === c) {
      r.guests.delete(c.peer);
      if (c.announced && !tell(r.host, "peer-left", c.peer)) retire(r.host, 1013, "membership backpressure");
    }
  }
  function retire(c, code, reason) {
    if (c.retired) return;
    c.retired = true;
    forget(c);
    // Do not wait up to ws's default close timeout for a peer which stopped reading.
    c.closeTimer = deadline(() => c.ws.terminate(), bound.closeMs);
    try {
      c.ws.close(code, reason);
    } catch {
      c.ws.terminate();
    }
  }
  function finish(c) {
    c.retired = true;
    clearTimeout(c.closeTimer);
    forget(c);
    if (!c.finished) {
      c.finished = true;
      totalPending -= c.charge;
      c.charge = 0;
      c.inflight = 0;
    }
    active.delete(c);
    // Some embedded runtimes expose a synthetic HTTP socket which never emits
    // the native net.Socket 'close' after upgrade. WS close owns release too.
    raw.delete(c.raw);
    checkStopped?.();
  }
  function admit(ws, rawSocket, id, role) {
    const c = {
      ws,
      raw: rawSocket,
      peer: 0,
      inflight: 0,
      charge: 0,
      tokens: bound.framesPerSecond,
      refilled: performance.now(),
      heard: true,
      retired: false,
      finished: false,
    };
    active.add(c);
    ws.on("error", () => retire(c, 1011, "transport error"));
    ws.on("close", () => finish(c));
    ws.on("pong", () => {
      c.heard = true;
    });
    if (stopped) {
      retire(c, 1001, "relay stopping");
      return;
    }
    let r = rooms.get(id);
    if (role === "host") {
      if (r) {
        retire(c, 4009, "host already present");
        return;
      }
      if (rooms.size >= bound.rooms) {
        retire(c, 4029, "room limit");
        return;
      }
      r = { id, host: c, guests: new Map(), next: 1 };
      rooms.set(id, r);
      c.room = r;
    } else {
      if (!r) {
        retire(c, 4004, "no such room");
        return;
      }
      if (r.guests.size >= bound.guestsPerRoom || r.next > 0xffffffff) {
        retire(c, 4029, "room is full");
        return;
      }
      c.room = r;
      c.peer = r.next++;
      r.guests.set(c.peer, c);
      c.announced = tell(r.host, "peer-joined", c.peer);
      if (!c.announced) {
        retire(c, 1013, "host backpressure");
        return;
      }
    }
    ws.on("message", (wire, binary) => {
      if (c.retired || c.room !== r || rooms.get(id) !== r) return;
      const now = performance.now();
      c.tokens = Math.min(
        bound.framesPerSecond,
        c.tokens + ((now - c.refilled) * bound.framesPerSecond) / 1000,
      );
      c.refilled = now;
      c.heard = true;
      if (c.tokens < 1) {
        retire(c, 1013, "frame rate exceeded");
        return;
      }
      c.tokens--;
      if (!binary) return; // Only the relay produces TEXT membership messages.
      // Both supported server runtimes deliver Buffer with the default binaryType.
      if (!Buffer.isBuffer(wire) || wire.length > bound.frameBytes) {
        retire(c, 1009, "frame too large");
        return;
      }
      if (wire.length < 4) return;
      if (c === r.host) {
        const target = wire.readUInt32BE(0);
        if (target) {
          const g = r.guests.get(target);
          if (g && !send(g, wire, true)) retire(g, 1013, "guest backpressure");
        } else {
          for (const g of r.guests.values()) if (!send(g, wire, true)) retire(g, 1013, "guest backpressure");
        }
      } else {
        // A guest can never spoof another guest or broadcast to its peers.
        wire.writeUInt32BE(c.peer, 0);
        if (!send(r.host, wire, true)) retire(c, 1013, "host backpressure");
      }
    });
  }
  server.on("upgrade", (q, s, head) => {
    // Do not use URL normalization here: reject extra params (particularly a
    // key/link), absolute-form, alternate origins, encoded paths and fragments.
    const match = typeof q.url === "string" && ROUTE.exec(q.url);
    function deny(status) {
      try {
        s.end("HTTP/1.1 " + status + "\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      } catch {
        s.destroy();
      }
    }
    if (stopped || !raw.has(s)) {
      s.destroy();
      return;
    }
    const matchesAuthority =
      q.headers.host === authority || (authority === LOOPBACK + ":80" && q.headers.host === LOOPBACK);
    if (
      !authority ||
      q.socket.remoteAddress !== LOOPBACK ||
      !matchesAuthority ||
      (q.headers.origin !== undefined && q.headers.origin !== httpOrigin)
    ) {
      deny("403 Forbidden");
      return;
    }
    if (!match || q.method !== "GET" || q.headers["sec-websocket-protocol"] !== undefined) {
      deny("404 Not Found");
      return;
    }
    try {
      sockets.handleUpgrade(q, s, head, (ws) => {
        endHandshake(s);
        admit(ws, s, match[1], match[2]);
      });
    } catch {
      s.destroy();
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen({ host: LOOPBACK, port, backlog: bound.connections }, () => {
      authority = LOOPBACK + ":" + server.address().port;
      httpOrigin = new URL("http://" + authority).origin;
      server.off("error", reject);
      resolve();
    });
  });
  const heartbeat = setInterval(() => {
    for (const c of active)
      if (!c.retired) {
        if (!c.heard) {
          retire(c, 1001, "peer timed out");
          continue;
        }
        c.heard = false;
        try {
          c.ws.ping();
        } catch {
          retire(c, 1011, "transport error");
        }
      }
  }, bound.heartbeatMs);
  heartbeat.unref?.();
  return Object.freeze({
    origin: "ws://" + authority,
    port: server.address().port,
    stop() {
      if (stopping) return stopping;
      let resolve;
      stopping = new Promise((r) => {
        resolve = r;
      });
      stopped = true;
      clearInterval(heartbeat);
      let serverClosed = false,
        hard;
      function complete() {
        if (!checkStopped) return;
        checkStopped = undefined;
        clearTimeout(hard);
        sockets.close();
        resolve();
      }
      // HTTP close alone does not guarantee upgraded socket close on every runtime.
      checkStopped = () => {
        if (serverClosed && !active.size) complete();
      };
      hard = deadline(() => {
        for (const c of active) {
          try {
            c.ws.terminate();
          } catch {}
          finish(c);
        }
        for (const s of raw) s.destroy();
        raw.clear();
        complete();
      }, bound.closeMs + 25);
      // Stop accepting before releasing rooms. The hard deadline also releases
      // our bookkeeping if a runtime fails to deliver a close event on termination.
      server.close(() => {
        serverClosed = true;
        checkStopped?.();
      });
      for (const s of handshaking.keys()) {
        endHandshake(s);
        s.destroy();
        raw.delete(s);
      }
      for (const r of rooms.values()) retire(r.host, 1001, "relay stopping");
      for (const c of active) retire(c, 1001, "relay stopping");
      return stopping;
    },
  });
}
