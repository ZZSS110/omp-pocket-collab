// Modified by OMP Pocket from OMP Mobile 0.9.3 (Rinai, Apache-2.0): add authenticated Pocket cooperation, lease-bound delivery and local sign-out guards.
// See ../UPSTREAM-SOURCES.md and ../../NOTICE.
/**
 * The daemon as a DSH Remote Host: it registers with a relay server (by
 * default the public https://dsh.r2049.cn of ds-harness-remote) through
 * account-less device pairing, and serves its own HTTP + WebSocket API to
 * paired phones through that relay, end-to-end encrypted (Noise IK, pinned
 * keys). The relay only forwards ciphertext; nothing of DSH runs here.
 *
 * Over the encrypted channel the phone speaks a small tunnel (`createTunnelRouter`):
 *   rpc `omp.http.open` {id, method, path, headers?, body? (text)} -> {status, headers: {content-type, content-length?}}
 *   rpc `omp.ws.open`   {id, path}                            -> {}
 *   rpc `omp.ws.send`   {id, text}                            -> {}
 *   rpc `omp.close`     {id}                                  -> {}
 *   event `omp.data`    {id, text? (a text body or WebSocket message part), data? (base64 of a binary body),
 *                        more? (the WebSocket message continues), done?, error?}
 * Requests go to the daemon's loopback tunnel listener with its token added,
 * so a paired phone gets exactly what a phone on the tailnet gets.
 */
import { request as httpRequest } from "node:http";
import { StringDecoder } from "node:string_decoder";
import { WebSocket } from "ws";
import { CooperativeLive, isCooperativePath } from "./cooperative-live.mjs";
import { dirname, join } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { pocketLogoutFiles, fencedCredentialStore } from "./pocket-owner-logout.mjs";
import { clearPocketAccessOnSignout, revokeNativeTrustedPhoneForRelay } from "./native-collab-consent.mjs";
import { isNativeCollabRoutes, isNativeCollabMethod, isNativeOnlyPath,
  guardNativeCollabResponse, nativeRpcError } from "./native-collab-routes.mjs";
import {
  ConnectionController,
  HostPairing,
  HostServerApi,
  HostServerConnection,
  IdentityStore,
  SafeLogger,
  ServerCredentialStore,
  createEvent,
  createRpcError,
  createRpcResponse,
} from "../vendor/dsh-remote-host.mjs";

/** Marks a request that came through the relay tunnel (set by the tunnel, never by the phone). */
export const RELAY_HEADER = "x-omp-mobile-relay";
/** Characters per text part and bytes per base64 part (a multiple of 3): well under the 4 MiB secure message cap. */
const TEXT_CHUNK_CHARS = 1024 * 1024;
const BINARY_PART_BYTES = 3 * 256 * 1024;
/** A binary answer is at most this large: the phone holds it whole until it ends. */
const MAX_BINARY_BODY = 32 * 1024 * 1024;
const MAX_HANDLES = 64;
const MAX_REQUEST_BODY = 16 * 1024 * 1024;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
/** Headers the phone may pass on; the token and the relay mark are the tunnel's own. */
const PASSED_HEADERS = new Set(["accept", "content-type", "x-omp-mobile-probe"]);

class TunnelError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** A daemon path the phone may ask for: absolute, no scheme or host, and never the local `/relay` control. */
function tunnelPath(value) {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || value.length > 8192 || /[\s\\]/.test(value)) {
    throw new TunnelError("INVALID_MESSAGE", "Invalid path.");
  }
  const url = new URL(value, "http://tunnel");
  if (isNativeOnlyPath(url.pathname)) throw new TunnelError("METHOD_NOT_ALLOWED", "Native Collab requires its paired, room-scoped RPC.");
  if (url.pathname === "/relay" || url.pathname.startsWith("/relay/")) throw new TunnelError("METHOD_NOT_ALLOWED", "Relay control is local only.");
  return url;
}

/**
 * One phone connection's tunnel to the daemon at 127.0.0.1:`port`.
 * @param {{port: number, token: string}} target
 * @param {(message: object) => Promise<void>} send Encrypted delivery to that phone.
 */
export function createTunnelRouter(target, send, trusted) {
  // `trusted` is supplied only by the host's verified Noise ConnectionController.
  const current = () => !trusted?.current || trusted.current() === true;
  const live = current() ? trusted?.cooperative?.connect(trusted.peer) ?? null : null;
  // An old sender silently ignores a second argument. Native content/grants must
  // NEVER use it. Only the patched, pinned Noise controller marks this callback.
  const native = current() && send.supportsRoomGuard === true && isNativeCollabRoutes(trusted?.nativeCollab)
    ? trusted.nativeCollab.connect(trusted.peer, send) : null;
  let closed = false;
  /** @type {Map<string, {close(): void, socket?: WebSocket}>} */
  const handles = new Map();
  let out = Promise.resolve();
  /** Events go out in order; a failed send (the phone left) ends the handle. */
  const emit = (data) => {
    out = out.then(() => !closed && current() ? send(createEvent("omp.data", data)) : undefined).catch(() => handles.get(data.id)?.close());
    return out;
  };
  const claim = (id) => {
    if (typeof id !== "string" || !ID.test(id)) throw new TunnelError("INVALID_MESSAGE", "Invalid handle id.");
    if (handles.has(id)) throw new TunnelError("REQUEST_CONFLICT", "Handle already open.");
    if (handles.size >= MAX_HANDLES) throw new TunnelError("RATE_LIMITED", "Too many open requests.");
  };

  const openHttp = async (params) => {
    claim(params.id);
    const { id } = params;
    const method = typeof params.method === "string" ? params.method.toUpperCase() : "GET";
    if (!METHODS.has(method)) throw new TunnelError("INVALID_MESSAGE", "Invalid method.");
    const url = tunnelPath(params.path);
    // Pocket does not expose Mobile's legacy generic bearer as a phone capability.
    if(trusted?.pocketOwned===true && !(method==="GET"&&params.path==="/hello"&&params.body===undefined) &&
       !isCooperativePath(url.pathname)) throw new TunnelError("METHOD_NOT_ALLOWED","Pocket typed operations only.");
    if (isCooperativePath(url.pathname)) {
      // Never use the broad local daemon bearer as evidence of a paired phone identity.
      // These routes are intercepted BEFORE the generic legacy HTTP tunnel.
      let active=true;
      handles.set(id,{close(){active=false;handles.delete(id);}});
      const response=live && !closed ? await live.handle({url,method,body:params.body,headers:params.headers}) :
        {status:403,body:{error:"denied",code:"denied"}};
      const text=JSON.stringify(response.body);
      if(active && !closed){
        void emit({id,text}).then(()=>active&&!closed?emit({id,done:true}):undefined)
          .finally(()=>handles.delete(id));
      }else handles.delete(id);
      return {status:response.status,headers:{"content-type":"application/json","content-length":String(Buffer.byteLength(text))}};
    }
    const headers = { authorization: `Bearer ${target.token}`, [RELAY_HEADER]: "1" };
    for (const [key, value] of Object.entries(params.headers ?? {})) {
      if (PASSED_HEADERS.has(key.toLowerCase()) && typeof value === "string") headers[key.toLowerCase()] = value;
    }
    const body = typeof params.body === "string" ? Buffer.from(params.body, "utf8") : undefined;
    if (body !== undefined && body.length > MAX_REQUEST_BODY) throw new TunnelError("FRAME_TOO_LARGE", "Request body too large.");
    if (body !== undefined) headers["content-length"] = String(body.length);
    return new Promise((resolveOpen, rejectOpen) => {
      let settled = false;
      const request = httpRequest({ host: "127.0.0.1", port: target.port, method, path: `${url.pathname}${url.search}`, headers, agent: false }, (response) => {
        settled = true;
        const type = String(response.headers["content-type"] ?? "");
        // The length too, when the daemon gave one: the phone shows a download's progress from it.
        const length = response.headers["content-length"];
        resolveOpen({ status: response.statusCode ?? 502, headers: { "content-type": type, ...(length === undefined ? {} : { "content-length": String(length) }) } });
        let ended = false;
        // Text (JSON, the `/events` stream) goes as text, whole characters only; anything
        // else (an image from `/blobs`, a session's file) as base64 in 3-byte-aligned parts as
        // the bytes arrive, so the phone joins them without decoding and shows a download's progress.
        const text = /^(text\/|application\/json)/.test(type) ? new StringDecoder("utf8") : undefined;
        /** Binary bytes not yet sent, fewer than one part, and how many. */
        let pending = [];
        let pendingBytes = 0;
        let total = 0;
        /** Send `parts`, holding the response until they are out. */
        const forward = (parts) => {
          if (parts.length === 0) return;
          response.pause();
          let sent = Promise.resolve();
          for (const part of parts) sent = emit({ id, ...part });
          void sent.then(() => response.resume());
        };
        response.on("data", (chunk) => {
          if (text === undefined) {
            total += chunk.length;
            if (total > MAX_BINARY_BODY) {
              request.destroy();
              return;
            }
            pending.push(chunk);
            pendingBytes += chunk.length;
            if (pendingBytes < BINARY_PART_BYTES) return;
            const all = Buffer.concat(pending, pendingBytes);
            const whole = all.length - (all.length % BINARY_PART_BYTES);
            const parts = [];
            for (let at = 0; at < whole; at += BINARY_PART_BYTES) parts.push({ data: all.subarray(at, at + BINARY_PART_BYTES).toString("base64") });
            pending = whole < all.length ? [all.subarray(whole)] : [];
            pendingBytes = all.length - whole;
            forward(parts);
            return;
          }
          const part = text.write(chunk);
          if (part === "") return;
          const parts = [];
          for (let at = 0; at < part.length; at += TEXT_CHUNK_CHARS) parts.push({ text: part.slice(at, at + TEXT_CHUNK_CHARS) });
          forward(parts);
        });
        response.on("end", () => {
          ended = true;
          handles.delete(id);
          const rest = text?.end() ?? "";
          if (rest !== "") void emit({ id, text: rest });
          if (pendingBytes > 0) void emit({ id, data: Buffer.concat(pending, pendingBytes).toString("base64") });
          void emit({ id, done: true });
        });
        response.on("close", () => {
          if (ended || !handles.has(id)) return;
          handles.delete(id);
          void emit({ id, done: true, error: "closed" });
        });
      });
      handles.set(id, { close: () => { handles.delete(id); request.destroy(); } });
      request.on("error", () => {
        handles.delete(id);
        if (!settled) rejectOpen(new TunnelError("HARNESS_UNAVAILABLE", "The daemon did not answer."));
      });
      request.end(body);
    });
  };

  const openWs = (params) => {
    if(trusted?.pocketOwned===true)throw new TunnelError("METHOD_NOT_ALLOWED","Pocket typed operations only.");
    claim(params.id);
    const { id } = params;
    const url = tunnelPath(params.path);
    if(isCooperativePath(url.pathname)) throw new TunnelError("METHOD_NOT_ALLOWED","The live feature does not accept raw WebSockets.");
    url.searchParams.set("token", target.token);
    return new Promise((resolveOpen, rejectOpen) => {
      const socket = new WebSocket(`ws://127.0.0.1:${target.port}${url.pathname}${url.search}`, {
        headers: { [RELAY_HEADER]: "1" },
        perMessageDeflate: false,
        maxPayload: 256 * 1024 * 1024,
      });
      let opened = false;
      handles.set(id, { socket, close: () => { handles.delete(id); socket.terminate(); } });
      socket.on("open", () => {
        opened = true;
        resolveOpen({});
      });
      socket.on("message", (data, binary) => {
        if (binary) return;
        const text = data.toString("utf8");
        socket.pause();
        let sent = Promise.resolve();
        const parts = Math.max(1, Math.ceil(text.length / TEXT_CHUNK_CHARS));
        for (let index = 0; index < parts; index += 1) {
          sent = emit({ id, text: text.slice(index * TEXT_CHUNK_CHARS, (index + 1) * TEXT_CHUNK_CHARS), more: index < parts - 1 });
        }
        void sent.then(() => socket.resume());
      });
      socket.on("close", (code) => {
        const known = handles.delete(id);
        if (!opened) rejectOpen(new TunnelError("HARNESS_UNAVAILABLE", `The daemon refused the socket (${code}).`));
        else if (known) void emit({ id, done: true, code });
      });
      socket.on("error", () => undefined);
    });
  };

  const call = async (method, params) => {
    if (params === null || typeof params !== "object") throw new TunnelError("INVALID_MESSAGE", "Missing parameters.");
    switch (method) {
      case "omp.http.open":
        return openHttp(params);
      case "omp.ws.open":
        return openWs(params);
      case "omp.ws.send": {
        const socket = handles.get(params.id)?.socket;
        if (socket === undefined || typeof params.text !== "string") throw new TunnelError("CONNECTION_NOT_FOUND", "No such socket.");
        await new Promise((resolveSend, rejectSend) => socket.send(params.text, (error) => (error ? rejectSend(new TunnelError("CONNECTION_FAILED", "Socket closed.")) : resolveSend())));
        return {};
      }
      case "omp.close":
        handles.get(params.id)?.close();
        return {};
      default:
        throw new TunnelError("METHOD_NOT_FOUND", `Unknown method ${String(method)}.`);
    }
  };

  return {
    async handle(message) {
      if (closed || !current()) return createRpcError(message.id,"PERMISSION_DENIED","relay_signed_out");
      if (message.type !== "rpc.request") return createRpcError(message.id, "INVALID_MESSAGE", "Only RPC requests are accepted.");
      const { method, params } = message.payload ?? {};
      if (isNativeCollabMethod(method)) {
        if (closed || !native) return createRpcError(message.id, "CAPABILITY_NOT_SUPPORTED", "native_rpc_disabled");
        try {
          const { value, guard, preflight } = await native.call(method, params);
          if (closed || !current() || !(preflight ?? guard)()) throw Object.assign(new Error("native_rpc_denied"), {code:"native_rpc_denied"});
          // Controller consumes this LOCAL, non-serializable guard at final Noise send.
          // Only the locally constructed, explicitly authorized archive preflight
          // may skip the synchronous lease probe while parked in a send queue.
          // Other RPC guards keep their full zero-argument behavior everywhere.
          const phasedRead = method==="omp.mobile.history.list" || method==="omp.mobile.history.read" || method === "omp.collab.history.list" || method === "omp.collab.history.read" || method === "omp.collab.context";
          const delivery = phasedRead && typeof preflight === "function" && typeof guard === "function"
            ? Object.defineProperty(
                phase => !closed && current() && (phase === Symbol.for("omp.pocket.native.send.queue") ? preflight() : guard()) === true,
                Symbol.for("omp.pocket.native.send.phases"), { value: true },
              )
            : () => !closed && current() && guard();
          return guardNativeCollabResponse(createRpcResponse(message.id,value), delivery);
        } catch (e) {
          const {code,message:reason}=nativeRpcError(e);
          return createRpcError(message.id,code,reason);
        }
      }
      try {
        const result=await call(method, params);
        if(closed || !current()) return createRpcError(message.id,"PERMISSION_DENIED","relay_signed_out");
        return createRpcResponse(message.id,result);
      } catch (error) {
        const code = error instanceof TunnelError ? error.code : "HARNESS_UNAVAILABLE";
        return createRpcError(message.id, code, error instanceof Error ? error.message : String(error));
      }
    },
    closePeerStreams() {
      closed=true;
      native?.close();
      for (const handle of [...handles.values()]) handle.close();
      return live?.close();
    },
  };
}

/**
 * The account stored credentials sign in as: its name after a password login,
 * "" after joining with a phone's code (the relay does not say which account),
 * undefined for anonymous pairing, which has no login to end.
 */
function accountOf(stored) {
  if (stored?.authorizationMethod === "account") return stored.account ?? "";
  if (stored?.authorizationMethod === "host_registration_code") return "";
  return undefined;
}

/**
 * This daemon's Host identity, pairing and relay connection on one server.
 * State (identity key, device tokens, pinned phones, a pairing in progress)
 * lives in `dir`, owner-only.
 */
export class RelayHost {
  /**
   * @param {{serverUrl: string, dir: string, name: string, version: string, port: () => number, token: string, log: (line: string) => void}} options
   *   Account sign-in is not part of construction: `login` is an explicit call
   *   (`relay login` / `/mobile login`), so a background start never asks for a
   *   password, and stored tokens alone bring the relay back online.
   */
  constructor(options) {
    this.options = options;
    this.cooperative = new CooperativeLive();
    // Local service explicitly constructed from host-owner policy, or disabled.
    this.nativeCollab = isNativeCollabRoutes(options.nativeCollab) ? options.nativeCollab : null;
    this.GuardedHostServerConnection = null;
    this.serverUrl = options.serverUrl.replace(/\/+$/, "");
    this.pairing = undefined;
    this.connection = undefined;
  }

  async start() {
    const { dir, name, log } = this.options;
    this.identities = new IdentityStore({ directory: dir });
    this.identity = await this.identities.loadOrCreate(name);
    // Plugin-owned hosts keep their account operations on the exact HTTPS
    // origin the operator confirmed. Do not follow redirects with credentials.
    const strict = process.env.OMP_POCKET_PLUGIN_HOST === "1";
    const origin = strict ? new URL(this.serverUrl) : null;
    const relayFetch = strict ? (input, init) => {
      if (typeof input !== "string" || origin.protocol !== "https:" ||
          origin.username || origin.password) throw new Error("invalid_relay_origin");
      const target = new URL(input);
      if (target.origin !== origin.origin || target.username || target.password)
        throw new Error("invalid_relay_origin");
      return fetch(target, { ...init, redirect: "error" });
    } : undefined;
    this.pocketOwned = strict;
    this.pocketEpoch = randomUUID();
    this.storage = new ServerCredentialStore(this.identities.directory);
    this.newApi = () => {
      this.pocketEpoch = randomUUID();
      this.writer = strict ? fencedCredentialStore(this.storage) : null;
      const api = new HostServerApi(this.serverUrl, this.writer?.store ?? this.storage, relayFetch);
      api.bindIdentity(this.identity); return api;
    };
    this.api = this.newApi();
    if (strict) {
      this.ownerFiles = pocketLogoutFiles({dir:this.identities.directory,origin:this.serverUrl,identity:this.identity});
      this.pocketBlocked = true; // Even a malformed/foreign marker must not resume a phone.
      try { this.pocketBlocked = !!this.ownerFiles.marker(); } catch { /* local owner must repair */ }
      if(this.pocketBlocked){ this.writer.freeze();this.api.close(); }
    }
    const write = (level) => (line) => log(`relay ${level}: ${line}`);
    this.logger = new SafeLogger({ debug() {}, info: write("info"), warn: write("warn"), error: write("error") });
    let Controller = ConnectionController, native = null;
    this.GuardedHostServerConnection = null;
    if (this.nativeCollab) {
      try {
        // The generated module patches BOTH the controller and actual Noise send
        // queue. No native route at all if the verified artifact was not installed.
        const guarded = await import("../vendor/dsh-remote-host-guarded.mjs");
        if (typeof guarded.ConnectionController !== "function" || typeof guarded.HostServerConnection !== "function") throw Error("guard unavailable");
        Controller = guarded.ConnectionController;
        this.GuardedHostServerConnection = guarded.HostServerConnection;
        native = this.nativeCollab;
      } catch {
        log("relay info: native collaboration disabled (guarded host transport unavailable)");
      }
    }
    this.connections = new Controller(
      this.identities,
      (peer, send) => {
        const epoch=this.pocketEpoch;
        return createTunnelRouter({ port: this.options.port(), token: this.options.token }, send,
          {cooperative:this.cooperative, peer, nativeCollab:native,pocketOwned:this.pocketOwned===true,
           current:()=>!this.pocketOwned || !this.pocketBlocked && this.pocketEpoch===epoch});
      },
      this.logger,
    );
    // Stored tokens are all a restart needs; without them the relay stays up
    // unpaired until an explicit `relay login` or anonymous pairing.
    if (!this.pocketBlocked && await this.api.hasStoredAuthorization()) this.connect();
  }

  /** Exchange the account password once for device tokens, then go online; the password is not kept. */
  async login(account, password) {
    let previous;
    if(this.pocketOwned && this.pocketBlocked){
      previous=this.ownerFiles.allowExplicitLogin();
      this.api=this.newApi();this.pocketBlocked=false;
    }
    this.nativeCollab?.disconnectAll();
    const { log } = this.options;
    log("relay info: logging in with account");
    try{await this.api.authorizeWithAccount(this.identity, account, password, async () => {
      const next = await this.identities.loadOrCreate(`${this.identity.name} (recovered)`);
      this.identity = next;
      return next;
    });}catch(e){
      if(previous){
        this.pocketBlocked=true;await this.writer.freeze();this.api.close();
        this.ownerFiles.restoreFailedLogin(previous);
      }
      throw e;
    }
    this.connect();
  }

  /**
   * Join an account with the one-time code a signed-in phone made: the relay
   * registers this computer under that account and hands back device tokens.
   * No password is ever entered on this computer.
   */
  async loginWithCode(code) {
    this.nativeCollab?.disconnectAll();
    this.options.log("relay info: joining an account with a one-time code");
    await this.api.authorizeHostWithCode(this.identity, code);
    this.connect();
  }

  /** Go (back) online with the device tokens a pairing left. */
  connect() {
    if(this.pocketBlocked)return;
    this.cooperative.resume();
    if (this.connection !== undefined) {
      this.connection.reconnect();
      return;
    }
    const config = {
      serverUrl: this.serverUrl,
      // No WebRTC on the computer: phone traffic always goes through the relay, still end-to-end encrypted.
      forceRelay: true,
      rotatePinnedPeerKey: false,
      reconnect: { enabled: true, initialDelayMs: 2_000, maxDelayMs: 30_000, jitter: 0.2 },
    };
    const HostConnection = this.GuardedHostServerConnection ?? HostServerConnection;
    this.connection = new HostConnection(config, this.identity, this.identities, this.api, this.connections, this.logger);
    this.connection.start();
  }

  /** The pairing workflow; its state survives restarts in `dir`. */
  hostPairing() {
    this.pairing ??= new HostPairing(
      this.serverUrl,
      this.identities.directory,
      this.identity,
      {
        deviceId: this.identity.deviceId,
        name: this.identity.name,
        role: "host",
        platform: process.platform,
        identityKey: this.identity.publicKey,
        clientVersion: `omp-mobile/${this.options.version}`,
      },
      async (credentials) => {
        await this.api.adoptPairing(credentials);
        this.connect();
      },
    );
    return this.pairing;
  }

  /** Start a pairing: the view carries `qrPayload`, the link the phone scans. */
  async pairStart() {
    // A finished pairing is left on disk, and asking the server about it again can fail
    // (MEMBERSHIP_REQUIRED once its phone was revoked): drop it; an open one `start` cancels itself.
    const previous = await this.hostPairing()
      .status()
      .catch(() => undefined);
    if (previous === undefined || !["created", "claimed", "approved"].includes(previous.state)) {
      await this.pairing.discard();
      this.pairing = undefined;
    }
    return this.hostPairing().start();
  }

  /** Where the pairing stands (a phone claimed it: `mobile` names it); undefined when none. */
  pairStatus() {
    return this.hostPairing().status();
  }

  /** Approve the phone with the 8-digit code it shows. One attempt: a wrong code ends the pairing. */
  pairConfirm(sessionId, code) {
    return this.hostPairing().confirm(sessionId, code);
  }

  pairCancel(sessionId) {
    return this.hostPairing().cancel(sessionId);
  }

  /** Paired phones, as the server lists them, and whether each is connected now. */
  async phones() {
    if (!(await this.api.hasStoredAuthorization())) return [];
    const connected = new Set(this.connections.peerDeviceIds());
    // `/devices` is for client devices; a host lists its phones through its memberships.
    const { accessToken } = await this.api.authenticate();
    const response = await fetch(`${this.serverUrl}/api/v1/device-memberships?limit=100`, { headers: { authorization: `Bearer ${accessToken}` } });
    if (!response.ok) throw new Error(`The relay refused the phone list (HTTP ${response.status}).`);
    const { items } = await response.json();
    return (Array.isArray(items) ? items : []).map(({ peer }) => ({
      deviceId: peer.deviceId,
      name: peer.name,
      platform: peer.platform,
      connected: connected.has(peer.deviceId),
    }));
  }

  /** Revoke one phone: the server ends its membership; its connection closes now. */
  async revoke(deviceId) {
    // Invalidate active leases before the remote membership request can wait or fail.
    // Persist the owner's standing-access revocation before an offline relay
    // can delay or reject membership deletion. Detach on a local error too.
    try {
      if (process.env.OMP_POCKET_PLUGIN_HOST === "1")
        revokeNativeTrustedPhoneForRelay({ relayDir: this.options.dir, deviceId });
    } finally {
      this.nativeCollab?.revoke(deviceId);
    }
    await this.cooperative.revoke(deviceId);
    const { accessToken } = await this.api.authenticate();
    const response = await fetch(`${this.serverUrl}/api/v1/device-memberships/${encodeURIComponent(deviceId)}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${accessToken}` },
    });
    if (!response.ok && response.status !== 403) throw new Error(`The relay refused the revoke (HTTP ${response.status}).`);
    await this.connections.revoke(deviceId);
  }

  async status() {
    // Before `start` finished there is no identity yet: not paired, not online.
    // An unreadable or malformed credential file must not take `/status` down with
    // it: report "not paired" and leave the error to the login/logout paths.
    const stored = this.api === undefined || this.identity === undefined
      ? undefined
      : await this.api.store.load(this.api.baseUrl, this.identity.deviceId).catch(() => undefined);
    return {
      server: this.serverUrl,
      deviceId: this.identity?.deviceId ?? null,
      paired: stored !== undefined,
      online: this.connection?.isOnline() ?? false,
      connected: this.connections?.connectionCount() ?? 0,
      // Only an account login is something `relay logout` can end; anonymous pairing is not.
      account: accountOf(stored),
    };
  }

  /**
   * The account this computer is signed in as, read from disk alone. Logout has
   * to decide whether it has anything to end without asking the server: the
   * server is exactly what may be unreachable or refusing this device.
   * @returns {Promise<string | undefined>}
   */
  // Local-only descriptor. The opaque ticket pins this process, its current
  // account incarnation and the observed operation state, not the access token.
  pocketLogoutStatus() {
    if(!this.pocketOwned || !this.ownerFiles)return;
    try {
      const m=this.ownerFiles.marker(), r=this.ownerFiles.record();
      if(m && r && (m.tag!==r.tag||r.kind!=="account") || !m && this.pocketBlocked)
        throw Error("inconsistent scope");
      const state=m ? (m.phase==="out"&&!r?"out":"pending") : (r?.kind??"none");
      const ticket=createHash("sha256").update(JSON.stringify([this.pocketEpoch,this.pocketNonce??null,state,m?.tag??r?.tag??null])).digest("base64url");
      return {v:1,state,ticket};
    }catch{return {v:1,state:"unavailable"};}
  }

  // Serialize owner account/QR mutations for the plugin process. Do not queue a
  // user's earlier credential/confirmation behind a newer login incarnation.
  async pocketChange(kind,fn) {
    if(!this.pocketOwned)return await fn();
    if(this.changing)throw Object.assign(Error("busy"),{status:409,code:"logout_busy"});
    if(this.pocketBlocked && !["logout","login"].includes(kind))
      throw Object.assign(Error("signout pending"),{status:409,code:"logout_pending"});
    this.changing=true;
    try{
      // Invalidate stale owner confirmations on any possible enrollment change.
      // Do not rotate a live peer epoch just to inspect pairing/account status.
      if(kind==="login" || kind==="pair" || kind==="legacy-logout") this.pocketNonce=randomUUID();
      return await fn();
    }finally{this.changing=false;}
  }

  async pocketLogout(ticket) {
    const p=this.pocketLogoutStatus();
    if(!p?.ticket || typeof ticket!=="string" || ticket!==p.ticket ||
      !["account","pending","out","none"].includes(p.state))
      throw Object.assign(Error("host login changed"),{status:409,code:"logout_changed"});
    if(["out","none"].includes(p.state))return p;
    const f=this.ownerFiles,tag=f.marker()?.tag??f.record()?.tag;
    let fenceProblem;
    try{f.begin(tag);}catch(e){
      // If the rename became visible but its fsync failed, still cut live
      // phones off. Do not claim durable success or touch another enrollment.
      if(f.marker()?.tag!==tag)throw e;fenceProblem=e;
    }
    this.pocketBlocked=true;this.pocketEpoch=randomUUID();
    const writer=this.writer.freeze(); this.api.close();this.pairing?.close();
    this.pairing=undefined;
    this.nativeCollab?.disconnectAll(); // closes guarded leases/queued deliveries, not the owner rooms
    const coop=this.cooperative.close(), link=this.connection, stop=link?.stop();
    try{
      // Always prioritize invalidating local authority, even if the relay is offline.
      let accessProblem;
      try {clearPocketAccessOnSignout({dir:join(dirname(this.identities.directory),"native-collab"),relayDir:this.identities.directory});}catch(e){accessProblem=e;}
      const drained=await Promise.allSettled([writer,stop,coop]);
      await this.connections.close();
      if(drained.some(x=>x.status==="rejected")||link?.isOnline()||this.connections.connectionCount()!==0)
        throw Error("link not confirmed detached");
      this.connection=undefined;
      // The DSH refresh lock additionally drains any shared in-flight rotation;
      // old API objects cannot write to this or a later credential generation.
      await this.storage.withRefreshLock(async()=>{f.clear(tag);if(!accessProblem&&!fenceProblem)f.finish(tag)});
      if(accessProblem||fenceProblem)throw accessProblem??fenceProblem;
      return this.pocketLogoutStatus();
    }catch{throw Object.assign(Error("local sign-out incomplete; retry"),{status:503,code:"logout_pending"});}
  }

  async storedAccount() {
    if (this.api === undefined || this.identity === undefined) return undefined;
    const stored = await this.api.store.load(this.api.baseUrl, this.identity.deviceId).catch(() => undefined);
    return accountOf(stored);
  }

  /**
   * Sign this computer out of an account login: end the connection, revoke the
   * device on the server, and drop the stored tokens before switching accounts.
   *
   * The revoke is best effort: `revokeCurrentDevice()` clears the local tokens in
   * its `finally`, so an unreachable server (or one that no longer knows this
   * device) still ends in a signed-out daemon.
   */
  async logout() {
    try {
      if (process.env.OMP_POCKET_PLUGIN_HOST === "1")
        revokeNativeTrustedPhoneForRelay({ relayDir: this.options.dir });
    } finally {
      this.nativeCollab?.disconnectAll();
    }
    await this.cooperative.close();
    await this.connection?.stop().catch(() => undefined);
    await this.connections?.close().catch(()=>undefined);
    this.connection = undefined;
    await this.api?.revokeCurrentDevice().catch(() => undefined);
    this.pairing?.close();
    this.pairing = undefined;
  }

  async close() {
    await this.nativeCollab?.stop();
    await this.cooperative.close();
    await this.connection?.stop().catch(() => undefined);
    await this.connections?.close().catch(() => undefined);
    this.pairing?.close();
    this.api?.close();
  }
}
