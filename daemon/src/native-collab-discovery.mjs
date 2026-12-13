// SPDX-License-Identifier: Apache-2.0
// Metadata only. No link resolution, capability transport, session mutation, or PTY.
// Source contract: can1357/oh-my-pi v19.4.9, cli/collab-cli.ts + collab/registry.ts.
import {cleanPocketChildEnv} from "./pocket-layout.mjs";
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, isAbsolute } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const MAX_BYTES = 1024 * 1024, MAX_HOSTS = 128, TIMEOUT_MS = 4500, FRESH_MS = 1500;
const INSTANCE = /^[a-z0-9-]{8,64}$/;
const exactInt = (x, min, max = Number.MAX_SAFE_INTEGER) =>
  Number.isSafeInteger(x) && x >= min && x <= max;
const record = x => x !== null && typeof x === "object" && !Array.isArray(x);
function failure(code) {
  // Never include child stderr/stdout, a binary path, or the original exception.
  const error = new Error(code);
  error.code = code;
  return error;
}

// Never include the local process or journal identifier in the phone DTO.
const identities=new WeakMap();
export const localRoomIdentity=room=>identities.get(room);
export function parseNativeCollabListing(bytes) {
  if (!(typeof bytes === "string" || Buffer.isBuffer(bytes)) ||
      Buffer.byteLength(bytes) > MAX_BYTES) throw failure("native_registry_too_large");
  let payload;
  try {
    const json = typeof bytes === "string" ? bytes : new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    payload = JSON.parse(json);
  } catch { throw failure("native_registry_invalid"); }
  if (!record(payload) || payload.version !== 1 || !Array.isArray(payload.hosts))
    throw failure("native_registry_invalid");
  if (payload.hosts.length > MAX_HOSTS) throw failure("native_registry_too_large");

  const hosts = [], ids = new Set(), duplicate = new Set();
  for (const row of payload.hosts) {
    if (!record(row) || typeof row.instanceId !== "string" || !INSTANCE.test(row.instanceId)) continue;
    // Refuse ambiguity (including one malformed duplicate), never choose another room.
    if (ids.has(row.instanceId)) duplicate.add(row.instanceId);
    ids.add(row.instanceId);
    if (!exactInt(row.generation, 1) || !exactInt(row.startedAt, 0, 8_640_000_000_000_000) ||
        !exactInt(row.participants, 1, 65535) ||
        !["view", "control"].includes(row.access) ||
        typeof row.relayConnected !== "boolean" || typeof row.inputRequired !== "boolean" ||
        !(row.busy == null || typeof row.busy === "boolean")) continue;
    // Even titles/model names/session ids can contain arbitrary paths or URLs.
    // Do not attempt to redact a free-form string or forward it to remote devices.
    const projected=Object.freeze({
      instanceId: row.instanceId, generation: row.generation, access: row.access,
      startedAt: row.startedAt, participants: row.participants,
      relayConnected: row.relayConnected, inputRequired: row.inputRequired, busy: row.busy ?? null,
    });
    hosts.push(projected);
    if(typeof row.sessionId==="string"&&row.sessionId.length===36&&exactInt(row.pid,1,2147483647))
      identities.set(projected,Object.freeze({pid:row.pid,sessionId:row.sessionId}));
  }
  return Object.freeze({ version: 1, hosts: Object.freeze(hosts.filter(r => !duplicate.has(r.instanceId))) });
}

async function runLocalList(executable) {
  // Environment, account and cwd are established by the daemon operator, never
  // supplied by the remote caller. In particular don't search relative paths.
  const env = { ...cleanPocketChildEnv(process.env), PATH: (process.env.PATH ?? "").split(delimiter).filter(isAbsolute).join(delimiter) };
  // The daemon may be hosted inside OMP's embedded Bun. Its subprocess must
  // execute as the actual OMP CLI, not interpret 'collab' as a Bun entry point.
  delete env.BUN_BE_BUN;
  if (!isAbsolute(executable) && !env.PATH) throw failure("native_registry_unavailable");
  try {
    const { stdout } = await exec(executable, ["collab", "list", "--json"], {
      shell: false, cwd: homedir(), env, windowsHide: true, encoding: "buffer",
      timeout: TIMEOUT_MS, killSignal: "SIGKILL", maxBuffer: MAX_BYTES,
    });
    return stdout;
  } catch (error) {
    if (error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw failure("native_registry_too_large");
    if (error?.killed) throw failure("native_registry_timeout");
    throw failure("native_registry_unavailable");
  }
}
const safeCodes = new Set(["native_registry_too_large", "native_registry_timeout", "native_registry_invalid", "native_registry_unavailable"]);

/**
 * Create ONE instance per host OS user + paired relay account. The caller injects
 * a host-local authorize(opaquePeerConnection) checking verified Noise account,
 * device, current connection and local discovery opt-in. No authorize = no access.
 * NEVER construct/replace executable, run or authorize from a request. No path,
 * account, PID or selector param is accepted by list. Results are only discovery,
 * not permission to join/control; rebind any future join to its exact generation.
 */
export function createNativeCollabDiscovery({ executable = "omp", authorize = () => false,
  run = runLocalList } = {}) {
  if (typeof executable !== "string" || !(executable === "omp" || isAbsolute(executable)) ||
      /[\u0000-\u001F\u007F]/u.test(executable) || typeof authorize !== "function" || typeof run !== "function")
    throw failure("native_registry_configuration");
  let inflight, cached, errorCode, until = 0;
  const allowed = peer => { try { return !!peer && authorize(peer) === true; } catch { return false; } };
  return Object.freeze({
    async list(peer) {
      if (!allowed(peer)) throw failure("native_registry_denied");
      if (!inflight && Date.now() >= until) {
        inflight = Promise.resolve().then(() => run(executable)).then(parseNativeCollabListing)
          .then(value => { cached = value; errorCode = undefined; }, err => {
            cached = undefined;
            errorCode = safeCodes.has(err?.code) ? err.code : "native_registry_unavailable";
          }).finally(() => { until = Date.now() + FRESH_MS; inflight = undefined; });
      }
      await inflight;
      if (!allowed(peer)) throw failure("native_registry_denied");
      if (errorCode || !cached) throw failure(errorCode ?? "native_registry_unavailable");
      return cached;
    },
  });
}
