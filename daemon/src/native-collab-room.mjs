// SPDX-License-Identifier: Apache-2.0
// Local-only bridge primitive. Never mount this directly as a remote route.
// Upstream v19.4.9: coding-agent/src/cli/collab-cli.ts, collab/registry.ts,
// collab/protocol.ts#formatCollabWebLink and wire/src/index.ts#formatCollabLink.
import {cleanPocketChildEnv} from "./pocket-layout.mjs";
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, isAbsolute } from "node:path";
import { promisify } from "node:util";
import { parseNativeCollabListing } from "./native-collab-discovery.mjs";

const exec = promisify(execFile);
const MAX_RESULT = 4096, MAX_REGISTRY = 1024 * 1024, LIMIT = 4;
// v19.4.9 session/session-listing.ts:assertSessionIdFormat. IDs minted by OMP
// are v7; explicit --session-id permits any lowercase hexadecimal 8-4-4-4-12.
// A byte-exact check also rejects controls/trailing newlines; never trim/import.
const canonicalSessionId = id => typeof id === "string" && id.length === 36 &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(id);
const obj = v => v !== null && typeof v === "object" && !Array.isArray(v);
const accessValid = a => a === "view" || a === "control";
const fail = code => { const e = new Error(code); e.code = code; throw e; };

function localOrigin(raw) {
  // Numeric loopback only. No DNS, shortened/alternative IP spelling, DNS rebind,
  // scheme downgrade, suffix/prefix matching, userinfo, fragment, query or path.
  if (typeof raw !== "string" || !/^wss?:\/\/(?:127\.0\.0\.1|\[::1\]):[1-9]\d{0,4}$/u.test(raw))
    fail("native_room_configuration");
  let u; try { u = new URL(raw); } catch { fail("native_room_configuration"); }
  return u.origin;
}
function expectedRow(input) {
  if (!obj(input) || typeof input.instanceId !== "string" || !/^[a-z0-9][a-z0-9-]{7,63}$/u.test(input.instanceId) ||
      // A numeric selector can fall back to a *PID* during a room rotation.
      /^\d+$/u.test(input.instanceId) || !Number.isSafeInteger(input.generation) || input.generation < 1 ||
      !accessValid(input.access)) fail("native_room_invalid");
  return Object.freeze({ instanceId: input.instanceId, generation: input.generation, access: input.access });
}
function decodeExact(text, length) {
  if (text.length !== Math.ceil(length * 4 / 3) || !/^[A-Za-z0-9_-]+$/u.test(text)) fail("native_room_invalid");
  const bytes = Buffer.from(text, "base64url");
  if (bytes.length !== length || bytes.toString("base64url") !== text) {
    bytes.fill(0); fail("native_room_invalid");
  }
  return bytes;
}
function unwrap(data, origin, listing, access) {
  if (!Buffer.isBuffer(data) || data.length > MAX_RESULT) fail("native_room_invalid");
  let r;
  try { r = JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(data)); }
  catch { fail("native_room_invalid"); }
  if (!obj(r) || r.version !== 1 || typeof r.url !== "string") fail("native_room_invalid");
  if (r.instanceId !== listing.instanceId || r.generation !== listing.generation || r.access !== access)
    fail("native_room_stale");
  // Require exactly what native OMP *emits* for the configured loopback origin,
  // not every form its interactive URL parser accepts. In particular: do not
  // recurse into another web wrapper, process escapes, or fall back to my.omp.sh.
  const https = origin.startsWith("wss://");
  const authority = origin.slice(https ? 6 : 5);
  const prefix = (https ? "https://" : "http://") + authority + "/#" +
    (https ? authority : origin) + "/r/";
  if (!r.url.startsWith(prefix)) fail("native_room_origin");
  const m = /^([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43}|[A-Za-z0-9_-]{64})$/u.exec(r.url.slice(prefix.length));
  if (!m) fail("native_room_invalid");
  decodeExact(m[1],16).fill(0);
  const secret = decodeExact(m[2],access === "control" ? 48 : 32);
  return {roomId:m[1], secret};
}
async function runLocalCli(executable, argv, maxBuffer) {
  const env = {...cleanPocketChildEnv(process.env), PATH:(process.env.PATH ?? "").split(delimiter).filter(isAbsolute).join(delimiter)};
  delete env.BUN_BE_BUN; // use the actual OMP CLI, not its embedded Bun personality
  if (!isAbsolute(executable) && !env.PATH) fail("native_room_unavailable");
  try {
    const { stdout, stderr } = await exec(executable,argv,{
      cwd:homedir(),env,shell:false,windowsHide:true,encoding:"buffer",timeout:4500,
      killSignal:"SIGKILL",maxBuffer,
    });
    if (Buffer.isBuffer(stderr)) stderr.fill(0);
    return stdout;
  } catch (error) {
    if (Buffer.isBuffer(error?.stdout)) error.stdout.fill(0);
    if (Buffer.isBuffer(error?.stderr)) error.stderr.fill(0);
    fail("native_room_unavailable");
  }
}

function runLocalLink(executable, instanceId, access) {
  return runLocalCli(executable,["collab","link",instanceId,...(access === "view" ? ["--view"] : []),"--json"],MAX_RESULT);
}

// PRIVATE selected-room recheck, never a directory/discovery API. Both projections
// below read the exact same bounded CLI stdout, not two snapshots across a race.
// Keep discovery's row validation/duplicate rejection and restore exactly one
// private field from the same selected source row. No raw names, paths or IDs
// from other sessions survive this call. No caller-provided ID is used here.
async function freshPrivateEntry(executable, instanceId) {
  const raw=await runLocalCli(executable,["collab","list","--json"],MAX_REGISTRY);
  try {
    const selected=parseNativeCollabListing(raw).hosts.find(h=>h.instanceId===instanceId);
    if (!selected) return {version:1,hosts:[]};
    // parseNativeCollabListing already checked fatal UTF-8 and envelope/count
    // bounds, and refuses even a malformed second row with this same instanceId.
    const src=JSON.parse(raw.toString("utf8")).hosts.find(h=>h?.instanceId===instanceId);
    return {version:1,hosts:[{...selected,sessionId:src?.sessionId,pid:src?.pid}]};
  } finally { raw.fill(0); }
}

/**
 * Construct once in the account owner's local host process with an explicit
 * pinned ws(s)://127.0.0.1:PORT or ws(s)://[::1]:PORT. Trust NO remote config.
 *
 * authorize(peer, listing, requestedAccess) returns an existing host-minted
 * lease object or null, AFTER checking the owner's account, pinned Noise
 * connection and opt-in; never return a request object or just true. Lease:
 * {peer,instanceId,generation,access,expiresAt} with expiresAt in epoch ms.
 * Mutating expiry to renew is fine; revoke/regrant MUST allocate a new object.
 * This factory must not be shared across users.
 *
 * withRoom returns ONLY a non-sensitive receipt. onRoom is a trusted host-side
 * consumer, NOT supplied by the phone, with no reply channel to the phone. Copy
 * key bytes in memory only if a subsequent bridge must retain them; otherwise
 * all buffers here are wiped as soon as onRoom settles. A real connection must
 * validate the lease before each write, disable redirects and drop secrets /
 * socket as soon as authorization lapses, never log/return the descriptor.
 * descriptor.sessionId is host-private, taken ONLY from the same authenticated
 * registry snapshot that pins the room tuple. Require exact equality to the
 * first authenticated welcome.header.id before sending even a read-only frame
 * to a phone. Never add this field to a public discovery page or receipt.
 * This primitive does NOT open any connection, contact another room or submit input.
 */
export function createNativeCollabRoomResolver({ relayOrigin, executable="omp", authorize=()=>false,
  onRoom, listNow, runLink=runLocalLink }={}) {
  const origin=localOrigin(relayOrigin);
  if (typeof executable!=="string" || !(executable==="omp" || isAbsolute(executable)) ||
      /[\u0000-\u001f\u007f]/u.test(executable) || typeof authorize!=="function" || typeof onRoom!=="function" ||
      (listNow !== undefined && typeof listNow!=="function") || typeof runLink!=="function")
    fail("native_room_configuration");
  const active=new Set();
  return Object.freeze({
    async withRoom(peer, selection, access) {
      const listing=expectedRow(selection);
      if (!accessValid(access) || (listing.access==="view" && access!=="view")) fail("native_room_denied");
      const leaseNow=()=>{try{return peer ? authorize(peer,listing,access) : null;}catch{return null;}};
      const lease=leaseNow();
      const current=()=>obj(lease) && leaseNow()===lease && lease.peer===peer &&
        lease.instanceId===listing.instanceId && lease.generation===listing.generation &&
        accessValid(lease.access) && (lease.access==="control" || access==="view") &&
        Number.isSafeInteger(lease.expiresAt) && lease.expiresAt>Date.now();
      const guard=()=>{if(!current()) fail("native_room_denied");};
      guard();
      // Single resolution per verified connection; bound total outstanding
      // local CLI children. Never coalesce resolutions or cache room secrets.
      if (active.has(peer) || active.size>=LIMIT) fail("native_room_busy");
      active.add(peer);
      let bytes, secret;
      try {
        let directory;
        try { directory=listNow ? await listNow(peer,listing,access) :
          await freshPrivateEntry(executable,listing.instanceId); }
        catch { guard(); fail("native_room_unavailable"); }
        guard();
        if (!obj(directory) || directory.version!==1 || !Array.isArray(directory.hosts) || directory.hosts.length>128)
          fail("native_room_unavailable");
        const matches=directory.hosts.filter(h=>h?.instanceId===listing.instanceId);
        if (matches.length!==1 || matches[0].generation!==listing.generation ||
            matches[0].access!==listing.access || matches[0].relayConnected!==true) fail("native_room_stale");
        const sessionId=matches[0].sessionId;
        if (!canonicalSessionId(sessionId)) fail("native_room_stale");
        try { bytes=await runLink(executable,listing.instanceId,access); }
        catch { guard(); fail("native_room_unavailable"); }
        guard();
        const decoded=unwrap(bytes,origin,listing,access);
        secret=decoded.secret;
        // Construct fresh endpoint solely from pinned origin, validated room id
        // and a fixed guest role. Never connect to or return the CLI's raw URL.
        const descriptor=Object.freeze({roomId:decoded.roomId,sessionId,
          ...(Number.isSafeInteger(matches[0].pid)&&matches[0].pid>0&&matches[0].pid<2**31?{pid:matches[0].pid}:{}),
          endpoint:origin+"/r/"+decoded.roomId+"?role=guest",followRedirects:false,
          key:secret.subarray(0,32),writeToken:access==="control" ? secret.subarray(32) : null,
          isAuthorized:current});
        guard();
        try { await onRoom(descriptor); } catch { guard(); fail("native_room_unavailable"); }
        guard();
        return Object.freeze({instanceId:listing.instanceId,generation:listing.generation,access});
      } finally {
        secret?.fill(0);
        if (Buffer.isBuffer(bytes)) bytes.fill(0);
        active.delete(peer);
      }
    },
  });
}
