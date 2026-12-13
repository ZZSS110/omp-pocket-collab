// SPDX-License-Identifier: Apache-2.0
// Opt-in, per-host-account native Collab RPC. No HTTP routes or public listener.
import {nativeOwnedAdapter,ownedMethods} from "./native-owned-routes.mjs";
import { probeCommandRoom, readActiveContext, sendLiveCommand, validLiveInput } from "./active-context.mjs";
import { createNativeCollabDiscovery, localRoomIdentity } from "./native-collab-discovery.mjs";
import { createNativeCollabJoinStreams } from "./native-collab-join-stream.mjs";
import { createNativeSavedHistory, historyDisplayKey } from "./native-saved-history.mjs";
import { createEvent } from "../vendor/dsh-remote-host.mjs";

const RESPONSE_GUARD = Symbol.for("omp.pocket.native.rpc.guard");
const services = new WeakSet();
export const isNativeCollabRoutes = (value) => services.has(value);
export const isNativeCollabMethod = (m) =>
  typeof m === "string" && (m === "omp.collab" || (m.startsWith("omp.collab.") || m==="omp.mobile" || m.startsWith("omp.mobile.")));
const methods = new Set([...ownedMethods,"omp.mobile.history.list","omp.mobile.history.read","omp.collab.list", "omp.collab.open", "omp.collab.close", "omp.collab.prompt","omp.collab.command","omp.collab.history.list","omp.collab.history.read","omp.collab.context"]);
const accessOK = (v) => v === "control" || v === "view";
const obj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const exact = (o, allowed, required = allowed) =>
  obj(o) && Object.keys(o).every((k) => allowed.includes(k)) && required.every((k) => Object.hasOwn(o, k));
const peerId = (id) => typeof id === "string" && /^[a-zA-Z0-9._:-]{1,160}$/.test(id);
const uuid = (id) =>
  typeof id === "string" &&
  id.length === 36 &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);
const instance = (id) => typeof id === "string" && /^[a-z0-9][a-z0-9-]{7,63}$/.test(id) && !/^\d+$/.test(id);
function selection(x) {
  if (
    !exact(x, ["instanceId", "generation", "access"]) ||
    !instance(x.instanceId) ||
    !Number.isSafeInteger(x.generation) ||
    x.generation < 1 ||
    !accessOK(x.access)
  )
    throw fault("native_rpc_invalid");
  return Object.freeze({ instanceId: x.instanceId, generation: x.generation, access: x.access });
}
const errors = Object.freeze({
  native_owned_not_ready:"SESSION_NOT_READY",
  native_owned_stale:"FULL_RESYNC_REQUIRED",
  native_owned_busy:"REQUEST_CONFLICT",
  native_owned_stock_only:"HARNESS_VERSION_INCOMPATIBLE",
  native_rpc_limit:"RATE_LIMITED",
  native_context_consent: "PERMISSION_DENIED",
  native_context_unavailable: "SESSION_NOT_READY",
  native_context_stale: "FULL_RESYNC_REQUIRED",
  native_history_stale: "FULL_RESYNC_REQUIRED",
  native_history_unavailable: "HARNESS_UNAVAILABLE",
  native_history_limit: "RESPONSE_TOO_LARGE",
  native_history_lease_unknown: "HARNESS_UNAVAILABLE",
  native_history_format: "HARNESS_VERSION_INCOMPATIBLE",
  native_rpc_disabled: "CAPABILITY_NOT_SUPPORTED",
  native_rpc_denied: "PERMISSION_DENIED",
  native_rpc_invalid: "INVALID_MESSAGE",
  native_rpc_unknown: "METHOD_NOT_FOUND",
  native_rpc_busy: "RATE_LIMITED",
  native_rpc_unavailable: "HARNESS_UNAVAILABLE",
  native_registry_denied: "PERMISSION_DENIED",
  native_registry_too_large: "RESPONSE_TOO_LARGE",
  native_registry_timeout: "RPC_TIMEOUT",
  native_registry_invalid: "HARNESS_UNAVAILABLE",
  native_registry_unavailable: "HARNESS_UNAVAILABLE",
  native_room_stale: "FULL_RESYNC_REQUIRED",
  native_room_invalid: "INVALID_MESSAGE",
  native_room_origin: "PERMISSION_DENIED",
  native_room_configuration: "HARNESS_UNAVAILABLE",
  native_room_busy: "RATE_LIMITED",
  native_room_unavailable: "SESSION_NOT_READY",
  native_room_denied: "PERMISSION_DENIED",
  native_join_denied: "PERMISSION_DENIED",
  native_join_busy: "REQUEST_CONFLICT",
  native_join_closed: "CONNECTION_NOT_FOUND",
  native_join_invalid_prompt: "INVALID_MESSAGE",
  native_join_already_attempted: "REQUEST_CONFLICT",
  native_join_timeout: "RPC_TIMEOUT",
  native_join_frame_limit: "FRAME_TOO_LARGE",
  native_join_backpressure: "SLOW_CONSUMER",
  native_join_reopen_required: "FULL_RESYNC_REQUIRED",
  native_join_delivery_unknown: "CONNECTION_FAILED",
  native_join_unavailable: "SESSION_NOT_READY",
  native_join_wrong_room: "PERMISSION_DENIED",
  native_join_authentication: "SECURE_CHANNEL_FAILED",
  native_join_protocol: "HARNESS_VERSION_INCOMPATIBLE",
  native_join_duplicate: "FULL_RESYNC_REQUIRED",
});
function safe(c) {
  return typeof c === "string" && Object.hasOwn(errors, c) ? c : "native_rpc_unavailable";
}
function fault(c) {
  const code = safe(c),
    e = new Error(code);
  e.code = code;
  return e;
}
export function nativeRpcError(err) {
  const c = safe(err?.code);
  return { code: errors[c], message: c };
}
/** Non-enumerable LOCAL callback consumed by patched ConnectionController AFTER its queues.
 * It is never serialized onto the wire. No data-bearing response may be sent unguarded. */
export function guardNativeCollabResponse(message, guard) {
  if (typeof guard !== "function") throw fault("native_rpc_denied");
  Object.defineProperty(message, RESPONSE_GUARD, {
    value: guard,
    enumerable: false,
    writable: false,
    configurable: false,
  });
  return message;
}
/** Reserved for native Collab: never resolve these through a generic legacy HTTP / WS tunnel. */
export function isNativeOnlyPath(path) {
  if (typeof path !== "string") return false;
  let p = path;
  for (let i = 0; i < 3; i++) {
    if (/^\/(?:pocket\/desktop(?:\/|$)|r(?:\/|$)|native-collab(?:\/|$)|omp\.collab(?:[\/.]|$)|collab\/native(?:\/|$))/i.test(p))
      return true;
    try {
      const d = decodeURIComponent(p);
      if (d === p) break;
      p = d;
    } catch {
      break;
    }
  }
  return false;
}
const response = (value, guard) => Object.freeze({ value, guard });
/**
 * Construct only from locally loaded owner config. policy.connect(verifiedPeer)
 * asserts this exact identity and returns true; grants must name that same peer
 * object, native instance, generation, explicit access + finite future expiry.
 * Optional runList/listNow/runLink are local test seams; NO remote parameter is
 * ever interpreted as config, address, method name to OMP, file path or credential.
 * Caller owns the separate loopback relay's lifetime.
 */
export function createNativeCollabRoutes({
  relayOrigin,
  executable = "omp",
  policy,
  runList,
  listNow,
  runLink,
  activeContext, // optional daemon-local source; no remote host or path
  desktop, // optional, only for retained Pocket-owned workers and local operator receipts
  owned, // verified local stock supervisor only
  mobile, // host-owned, no remote paths or executable
  history, // trusted host-supplied root, never remote parameters
} = {}) {
  if (
    !policy ||
    ["canDiscover", "authorize", "connect", "disconnect", "stop"].some((m) => typeof policy[m] !== "function")
  )
    throw fault("native_rpc_disabled");
  const peers = new Map(),
    byDevice = new Map(),
    byConnection = new Map();
  let stopped = false, archiveInFlight = null, contextInFlight=0;
  const archiveClock=typeof history?.clock==="function"?history.clock:()=>performance.now();
  // Only owner-approved archive actions spend this separate budget. A quick
  // list → open → two pages remains responsive. Host-level budget spans reconnects;
  // no cron/polling and at most one filesystem/probe transaction at a time.
  function takeArchive(b,max,ms,t){
    const delta=Math.max(0,Math.min(30000,t-b.at));
    b.tokens=Math.min(max,b.tokens+delta/ms);b.at=t;
    if(b.tokens<1)return false;b.tokens--;return true;
  }
  const hostArchiveBudget={tokens:8,at:archiveClock()};
  const actual = (c) =>
    !!c &&
    !stopped &&
    !c.closed &&
    peers.get(c.peer) === c &&
    byDevice.get(c.device) === c &&
    byConnection.get(c.conn) === c &&
    c.peer.peerDeviceId === c.device &&
    c.peer.connectionId === c.conn &&
    c.send.supportsRoomGuard === true;
  const current = (c) => actual(c) && !c.blocked;
  async function resolveArchive(c,p,allow){
    if(!history||!c.historyBook||c.readingHistory||archiveInFlight)throw fault("native_history_stale");
    const book=c.historyBook,w=c.historyWitness;
    const approved=()=>allow()&&c.historyWitness===w&&c.historyBook===book&&w?.ok()===true&&
      (history.layoutCurrent===undefined||history.layoutCurrent()===true);
    if(!approved()||await policy.prepareHistory(c.peer)!==w||!approved())throw fault("native_rpc_denied");
    if(c.readingHistory||archiveInFlight)throw fault("native_rpc_busy");
    const at=archiveClock();
    if(!c.archiveBudget||!takeArchive(c.archiveBudget,4,900,at)||!takeArchive(hostArchiveBudget,8,400,at))throw fault("native_rpc_busy");
    archiveInFlight=c;c.readingHistory=true;
    try{return await book.resolveForResume(p,approved);}
    finally{if(archiveInFlight===c)archiveInFlight=null;c.readingHistory=false;}
  }
  const ownedRoutes=nativeOwnedAdapter({owned,desktop,policy,current,resolveArchive});
  const mayList = (c) => {
    try {
      return current(c) && policy.canDiscover(c.peer) === true;
    } catch {
      return false;
    }
  };
  function lease(c, row, a) {
    if (!current(c) || !accessOK(a) || (row.access === "view" && a !== "view")) return null;
    try {
      const g = policy.authorize(c.peer, row, a);
      return obj(g) &&
        g.peer === c.peer &&
        g.instanceId === row.instanceId &&
        g.generation === row.generation &&
        accessOK(g.access) &&
        (g.access === "control" || a === "view") &&
        Number.isSafeInteger(g.expiresAt) &&
        g.expiresAt > Date.now() &&
        !g.signal?.aborted
        ? g
        : null;
    } catch {
      return null;
    }
  }
  function proof(c, row, a) {
    const g = lease(c, row, a);
    if (!g) return null;
    const ceiling = g.access;
    return Object.freeze({ g, ok: () => g.access === ceiling && lease(c, row, a) === g });
  }
  const newDirectory = () => createNativeCollabDiscovery({
    executable,
    authorize: (p) => mayList(peers.get(p)),
    ...(runList ? { run: runList } : {}),
  });
  const directory = newDirectory(), enrolledDirectories = new WeakMap();
  const streams = createNativeCollabJoinStreams({
    relayOrigin,
    executable,
    listNow,
    runLink,
    liveOnly: true,
    authorize: (p, row, a) => lease(peers.get(p), row, a),
    writeNoise: async (p, event, gate) => {
      const c = peers.get(p),
        op = c?.scope;
      if (!op || !current(c) || typeof gate?.isAuthorized !== "function") throw fault("native_rpc_denied");
      if (event.type === "ready") {
        if (
          !uuid(event.stream) ||
          op.stream !== null ||
          event.instanceId !== op.row.instanceId ||
          event.generation !== op.row.generation ||
          event.access !== op.access
        )
          throw fault("native_rpc_denied");
        op.stream = event.stream;
      } else if ((event.type !== "chunk" && event.type !== "closed") || event.stream !== op.stream)
        throw fault("native_rpc_denied");
      const guard = () =>
        current(c) && c.scope === op && op.proof.ok() && !gate.signal.aborted && gate.isAuthorized() === true;
      if (!guard()) throw fault("native_rpc_denied");
      if (event.type === "ready") op.offered = true; // actual send might race a revoke; a sterile reset is safe
      if ((await c.send(createEvent("omp.collab", event), guard)) !== true) throw fault("native_rpc_denied");
      if (event.type === "closed" && c.scope === op) {
        c.scope = null;
        unwatch(c, op);
      }
    },
  });
  function unwatch(c, op) {
    if (op.watch) clearInterval(op.watch);
    if (op.aborted) op.proof.g.signal?.removeEventListener?.("abort", op.aborted);
  }
  function invalidate(c, op) {
    if (c.scope !== op) return;
    c.scope = null;
    unwatch(c, op);
    streams.disconnect(c.peer);
    if (!op.offered || !actual(c)) return;
    // Device-level transport invalidation, never room content. The owner can
    // withdraw a room grant without unpairing the current Noise connection.
    const epoch = ++c.epoch;
    const stillThisDevice = () => actual(c) && c.epoch === epoch && !c.scope;
    if (stillThisDevice())
      try {
        Promise.resolve(c.send(createEvent("omp.collab", { type: "reset" }), stillThisDevice)).catch(
          () => {},
        );
      } catch {}
  }
  async function observeLocalDirectory(c,valid=()=>true) {
    if(!current(c)||!valid())throw fault("native_rpc_denied");
    if(typeof policy.prepareDirectory==="function"&&!await policy.prepareDirectory(c.peer))throw fault("native_rpc_denied");
    if(!mayList(c)||!valid())throw fault("native_rpc_denied");
    const w=policy.beginDirectory?.(c.peer);
    let source=directory;
    if(obj(w?.directoryKey)){
      source=enrolledDirectories.get(w.directoryKey);
      if(!source){source=newDirectory();enrolledDirectories.set(w.directoryKey,source);}
    }
    let result;
    try { result=await source.list(c.peer); }
    catch(e) {
      if(current(c)&&valid()&&w&&policy.observeDirectory(c.peer,[],w))
        policy.markDirectory?.(c.peer,"query_failed");
      throw e;
    }
    if(!mayList(c)||!valid())throw fault("native_rpc_denied");
    if(typeof policy.observeDirectory==="function"&&(!w||!policy.observeDirectory(c.peer,result.hosts,w)))throw fault("native_rpc_denied");
    return result;
  }
  function watch(c, op) {
    op.aborted = () => invalidate(c, op);
    op.proof.g.signal?.addEventListener?.("abort", op.aborted, { once: true });
    op.nextCheck = performance.now()+30000;
    op.watch = setInterval(() => {
      if(c.scope!==op)return;
      if(!op.proof.ok()){invalidate(c,op);return;}
      // Recheck only mounted dynamic rooms (not every frame/user). Shared host
      // discovery coalesces reads; each final send still checks the live owner/peer tuple.
      if(policy.isStandingLease?.(op.proof.g) && !op.checking && performance.now()>=op.nextCheck){
        op.nextCheck=performance.now()+30000;op.checking=true;
        const live=()=>current(c)&&c.scope===op;
        void observeLocalDirectory(c,live).catch(()=>{}).finally(()=>{op.checking=false;if(live()&&!op.proof.ok())invalidate(c,op);});
      }
    }, 500);
    op.watch.unref?.();
  }
  function detach(c) {
    if (c.closed) return;
    c.closed = true;ownedRoutes.disconnect(c);
    c.epoch++;
    if (c.scope) {
      unwatch(c, c.scope);
      c.scope = null;
    }
    streams.disconnect(c.peer);
    if (peers.get(c.peer) === c) peers.delete(c.peer);
    if (byDevice.get(c.device) === c) byDevice.delete(c.device);
    if (byConnection.get(c.conn) === c) byConnection.delete(c.conn);
    try {
      policy.disconnect(c.peer);
    } catch {}
  }
  async function call(c, method, params) {
    if (!current(c)) throw fault("native_rpc_denied");
    if (!methods.has(method)) throw fault("native_rpc_unknown");
    if (c.pending >= 8) throw fault("native_rpc_busy");
    // The generic tunnel cannot exercise these operations. Limit repeated local filesystem checks.
    const now = performance.now();
    c.budget = Math.min(40, c.budget + (now - c.refilled) * 0.01);
    c.refilled = now;
    if (c.budget < 1) throw fault("native_rpc_busy");
    c.budget--;
    c.pending++;
    try {
      if(ownedMethods.includes(method))return await ownedRoutes.call(c,method,params);
      if (method==="omp.mobile.history.list" || method==="omp.mobile.history.read"){
        const listing=method.endsWith(".list");
        if(!exact(params,listing?["cursor"]:["ref","revision","cursor"],listing?[]:["ref","revision"]) ||
            Object.values(params).some(v=>typeof v!=="string"||v.length!==32||!/^[a-zA-Z0-9_-]+$/.test(v)))throw fault("native_rpc_invalid");
        if(!mobile||typeof policy.prepareMobile!=="function")throw fault("native_rpc_disabled");
        if(c.readingMobile||archiveInFlight)throw fault("native_rpc_busy");c.readingMobile=true;
        try{
          const w=await policy.prepareMobile(c.peer);
          const authorized=()=>current(c)&&w?.ok()===true&&mobile.current()===true;
          if(!authorized())throw fault("native_rpc_denied");
          if(archiveInFlight)throw fault("native_rpc_busy");
          const at=archiveClock();c.archiveBudget??={tokens:4,at};
          if(!takeArchive(c.archiveBudget,4,900,at)||!takeArchive(hostArchiveBudget,8,400,at))throw fault("native_rpc_busy");
          archiveInFlight=c;
          if(c.mobileWitness!==w){c.mobileBook=mobile.openBook(w.scope);c.mobileWitness=w;}
          const b=c.mobileBook,op=b[listing?"list":"read"](params,authorized);
          const preflight=()=>authorized()&&c.mobileBook===b&&op.fresh();
          const guard=()=>{try{return preflight()&&op.guard()&&preflight();}catch{return false;}};
          if(!preflight())throw fault("native_history_stale");
          return Object.freeze({value:op.value,preflight,guard});
        }finally{if(archiveInFlight===c)archiveInFlight=null;c.readingMobile=false;}
      }
      if (method === "omp.collab.history.list" || method === "omp.collab.history.read") {
        const listing=method.endsWith(".list"),keys=listing?["cursor"]:["ref","revision","cursor"];
        const recent=listing&&exact(params,["recent"])&&params.recent===true;
        const directory=listing&&exact(params,["directory","cursor"],["directory"])&&params.directory===true&&
          (!Object.hasOwn(params,"cursor")||typeof params.cursor==="string"&&/^[a-zA-Z0-9_-]{32}$/.test(params.cursor));
        if(!recent&&!directory&&(!exact(params,keys,listing?[]:["ref","revision"])||Object.values(params).some(v=>typeof v!=="string"||!/^[a-zA-Z0-9_-]{32}$/.test(v))))throw fault("native_rpc_invalid");
        if(!history||typeof policy.prepareHistory!=="function")throw fault("native_rpc_disabled");
        if(c.readingHistory)throw fault("native_rpc_busy");c.readingHistory=true;
        try{
          const w=await policy.prepareHistory(c.peer);
          const ow=listing?await ownedRoutes.witness(c):null;
          const canResume=ow&&owned.canResume?.(ow)===true;
          const authorized=()=>current(c)&&(!recent||canResume)&&(!canResume||ow.ok()&&owned.canResume(ow))&&!!w&&w.ok()===true&&
            (history.layoutCurrent===undefined || history.layoutCurrent()===true);
          if(!authorized())throw fault("native_rpc_denied");
          if(archiveInFlight)throw fault("native_rpc_busy");
          if(c.historyWitness!==w){c.historyBook=createNativeSavedHistory({...history,displayScope:w.scope});c.historyWitness=w;}
          const at=archiveClock();c.archiveBudget??={tokens:4,at};
          if(!takeArchive(c.archiveBudget,4,900,at)||!takeArchive(hostArchiveBudget,8,400,at))throw fault("native_rpc_busy");
          archiveInFlight=c;
          const b=c.historyBook,op=await b[listing?"list":"read"](params,authorized,canResume?owned.archiveCwd(ow):null);
          const preflight=()=>authorized()&&c.historyBook===b&&op.fresh();
          const guard=()=>preflight()&&op.guard()&&authorized();
          if(!preflight())throw fault("native_history_stale");
          return Object.freeze({value:op.value,preflight,guard});
        }finally{if(archiveInFlight===c)archiveInFlight=null;c.readingHistory=false;}
      }
      if (method === "omp.collab.list") {
        if (!exact(params, [])) throw fault("native_rpc_invalid");
        if (c.listing) throw fault("native_rpc_busy");
        c.listing = true;
        try {
          const result = await observeLocalDirectory(c);
          if (!mayList(c)) throw fault("native_rpc_denied");
          const locals=new Map();
          const hosts = [],
            proofs = [];
          for (const r of result.hosts) {
            if (!instance(r.instanceId)) continue;
            const row = selection({ instanceId: r.instanceId, generation: r.generation, access: r.access });
            let a = r.access,
              g = proof(c, row, a);
            if (!g && a === "control") {
              a = "view";
              g = proof(c, row, a);
            }
            if (!g) continue;
            locals.set(r.instanceId,localRoomIdentity(r));
            hosts.push(Object.freeze({ ...r, grantedAccess: a }));
            proofs.push(g);
          }
          let mobileWitness=null;
          if(mobile&&mobile.current() && typeof policy.prepareMobile==="function"){
            try{const w=await policy.prepareMobile(c.peer);if(w?.ok())mobileWitness=w;}catch{/* optional; never grants by fallback */}
          }
          const ow=await ownedRoutes.witness(c);
          const transfer=ow&&desktop?.available(ow)===true;
          let archives=null;
          if(history&&policy.prepareHistory){
            try{const h=await policy.prepareHistory(c.peer);if(h?.ok())archives=h;}catch{/* optional */}
          }
          const resume=ow&&archives&&owned.canResume?.(ow)===true;
          const capabilities=[...(activeContext&&policy.liveCommandScope?.(c.peer)?["pocket-live-commands-v1"]:[]),...(archives?["pocket-server-directory-v1"]:[]),...(resume?["pocket-resume-archive-v1"]:[]),...(transfer&&typeof owned.release==="function"?["pocket-owned-release-v1"]:[]),...(transfer?["pocket-owned-desktop-transfer-v1"]:[]),...(ow?["pocket-owned-sessions-v1",...(typeof owned.controls==="function"?["pocket-owned-models-v1"]:[])]:[]),...(activeContext?["active-text-v1"]:[]),...(mobileWitness?["pocket-mobile-history-v1"]:[])];
          const projected=await Promise.all(hosts.map(async h=>{
            const info=locals.get(h.instanceId);
            if(!info)return h;
            const labelKey=archives&&historyDisplayKey(archives.scope,info.sessionId);
            const check=h.relayConnected&&h.grantedAccess==="control"&&capabilities.includes("pocket-live-commands-v1");
            return Object.freeze({...h,...(labelKey?{labelKey}:{}),...(check?{commandsReady:await probeCommandRoom(info)}:{})});
          }));
          const guard = () => mayList(c) && proofs.every((g) => g.ok()) &&
            (!archives||archives.ok()) && (!ow || ow.ok()) && (!resume || owned.canResume(ow)) && (!transfer || desktop.available(ow)) && (!mobileWitness || (mobile.current() && mobileWitness.ok()));
          if (!guard()) throw fault("native_rpc_denied");
          policy.markDirectory?.(c.peer,hosts.length?"rooms":"empty");
          return response(Object.freeze({ version: 1, hosts: Object.freeze(projected), ...(capabilities.length?{capabilities}:{}) }), guard);
        } finally {
          c.listing = false;
        }
      }
      if (method === "omp.collab.open") {
        if (!exact(params, ["access", "selection"]) || !accessOK(params.access))
          throw fault("native_rpc_invalid");
        const row = selection(params.selection),
          a = params.access;
        if (c.scope) {
          if (c.scope.proof.ok()) throw fault("native_join_busy");
          invalidate(c, c.scope);
        }
        const g = proof(c, row, a);
        if (!g) throw fault("native_rpc_denied");
        const op = { row, access: a, proof: g, stream: null, offered: false };
        c.epoch++;
        c.scope = op;
        watch(c, op);
        try {
          const val = await streams.open(c.peer, row, a);
          const guard = () => current(c) && c.scope === op && op.stream === val.stream && g.ok();
          if (!guard()) throw fault("native_rpc_denied");
          return response(val, guard);
        } catch (e) {
          if (c.scope === op) {
            if (!g.ok()) invalidate(c, op);
            else {
              c.scope = null;
              unwatch(c, op);
              streams.disconnect(c.peer);
            }
          }
          throw e;
        }
      }
      if(method==="omp.collab.command"){
        if(!exact(params,["stream","requestId","action","value"])||!uuid(params.stream)||!uuid(params.requestId)||
           !validLiveInput(params.action,params.value))throw fault("native_rpc_invalid");
        const op=c.scope,scope=policy.liveCommandScope?.(c.peer);
        if(!activeContext||!scope||!op||op.access!=="control"||op.stream!==params.stream||!op.proof.ok())throw fault("native_rpc_denied");
        const witness=policy.activeContextProof?.(c.peer,op.proof.g);
        const binding=streams.contextBinding(c.peer,params.stream);
        const valid=()=>current(c)&&c.scope===op&&op.stream===params.stream&&op.proof.ok()&&witness?.ok()&&
          binding?.access==="control"&&binding.valid()&&policy.liveCommandScope(c.peer)===scope;
        if(!valid())throw fault("native_rpc_denied");
        if(c.commanding)throw fault("native_rpc_busy");
        c.commanding=true;
        try{
          const {action,value,requestId,stream}=params;
          const result=await sendLiveCommand(binding,{action,value,requestId,scope},valid);
          if(!valid())throw fault("native_rpc_denied");
          return response({version:1,stream,requestId,action,...result},valid);
        }finally{c.commanding=false;}
      }
      if(method==="omp.collab.context"){
        if(!exact(params,["stream"])||!uuid(params.stream))throw fault("native_rpc_invalid");
        if(!activeContext||typeof policy.activeContextProof!=="function")throw fault("native_rpc_disabled");
        const op=c.scope;
        if(!op||op.stream!==params.stream||!op.proof.ok())throw fault("native_rpc_denied");
        if(c.contextRead||contextInFlight>=2)throw fault("native_rpc_busy");
        const t=performance.now();if(t-(c.lastContextAt??-Infinity)<900)throw fault("native_rpc_busy");
        const witness=policy.activeContextProof(c.peer,op.proof.g);if(!witness?.ok())throw fault("native_context_consent");
        const binding=streams.contextBinding(c.peer,params.stream);if(!binding)throw fault("native_context_unavailable");
        const currentProof=()=>current(c)&&c.scope===op&&op.stream===params.stream&&op.proof.ok()&&witness.ok()&&binding.valid();
        c.contextRead=true;c.lastContextAt=t;contextInFlight++;
        try{
          if(!currentProof())throw fault("native_rpc_denied");
          const read=typeof activeContext.read==="function"?activeContext.read:readActiveContext;
          const value=await read(binding,{executable});
          if(!currentProof())throw fault("native_rpc_denied");
          const guard=()=>currentProof()&&value.isFresh()===true&&currentProof();
          return Object.freeze({value:Object.freeze({version:1,stream:params.stream,rows:value.rows,truncated:value.truncated}),preflight:currentProof,guard});
        }finally{c.contextRead=false;contextInFlight--;}
      }
      const isPrompt = method === "omp.collab.prompt";
      if (
        !exact(
          params,
          isPrompt ? ["stream", "requestId", "text", "followUp"] : ["stream"],
          isPrompt ? ["stream", "requestId", "text"] : ["stream"],
        ) ||
        !uuid(params.stream)
      )
        throw fault("native_rpc_invalid");
      const op = c.scope;
      if (!op || op.stream !== params.stream) throw fault("native_rpc_denied");
      if (!op.proof.ok()) {
        invalidate(c, op);
        throw fault("native_rpc_denied");
      }
      if (!isPrompt) {
        const val = streams.close(c.peer, params.stream);
        // Local close is authoritative; no scoped metadata is retained. A delayed close-notice
        // need not be sent again; mobile also discards its own view on explicit close.
        if (c.scope === op) {
          c.scope = null;
          unwatch(c, op);
        }
        return response(val, () => current(c) && op.proof.ok());
      }
      if (op.access !== "control") throw fault("native_rpc_denied");
      const { stream, ...typed } = params;
      const val = await streams.prompt(c.peer, stream, typed);
      return response(val, () => current(c) && c.scope === op && op.proof.ok());
    } finally {
      c.pending--;
    }
  }
  const api = Object.freeze({
    // Host-owner local status only; no RPC method or account identifier is exported.
    standingStatus: () => policy.standingStatus?.() ?? "unavailable",
    standingDiagnostics: () => policy.standingDiagnostics?.() ?? Object.freeze({state:"unavailable",directory:"not_requested"}),
    connect(peer, send) {
      if (
        stopped ||
        !obj(peer) ||
        !peerId(peer.peerDeviceId) ||
        !peerId(peer.connectionId) ||
        typeof send !== "function" ||
        send.supportsRoomGuard !== true ||
        peers.has(peer)
      )
        return null;
      for (const old of new Set([byDevice.get(peer.peerDeviceId), byConnection.get(peer.connectionId)]))
        if (old) detach(old);
      if (peers.size >= 32) return null;
      let ok = false;
      try {
        ok = policy.connect(peer) === true;
      } catch {}
      if (!ok) return null;
      const c = {
        peer,
        device: peer.peerDeviceId,
        conn: peer.connectionId,
        send,
        closed: false,
        blocked: false,
        epoch: 0,
        pending: 0,
        budget: 40,
        refilled: performance.now(),
        scope: null,
      };
      peers.set(peer, c);
      byDevice.set(c.device, c);
      byConnection.set(c.conn, c);
      return Object.freeze({ call: (method, params) => call(c, method, params), close: () => detach(c) });
    },
    revoke(deviceId) {
      const c = byDevice.get(deviceId);
      if (c) {
        c.blocked = true;ownedRoutes.disconnect(c);
        if (c.scope) invalidate(c, c.scope);
        streams.disconnect(c.peer);
        try {
          policy.disconnect(c.peer);
        } catch {}
      }
    },
    disconnectAll() {
      for (const c of [...peers.values()]) detach(c);
    },
    async stop() {
      if (stopped) return;
      stopped = true;
      for (const c of [...peers.values()]) detach(c);
      streams.stop();
      try {
        await ownedRoutes.stop();
      } finally {
        try{policy.stop();}catch{}
      }
    },
  });
  services.add(api);
  return api;
}
