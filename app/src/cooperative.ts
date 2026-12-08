// OMP Pocket Collab: a guest transport, independent of legacy RPC/herdr and terminal takeover.
import {
  machineFetch,
  type MachineAddress,
  type MachineInit,
  type MachineResponse,
} from "./link.ts";
export const LIVE_FEATURE = "cooperative-live-v1";
export type Access = "view" | "prompt";
export interface LiveSession {
  instanceId: string;
  generation: number;
  sessionId: string;
  title: string;
  busy: boolean;
  attached: boolean;
  canSend?: boolean;
}
export interface LiveLease {
  instanceId: string;
  generation: number;
  grant: string;
  canSend: boolean;
}
export interface LiveMessage {
  role: "user" | "assistant";
  text: string;
  partial: boolean;
}
export interface LiveSnapshot {
  instanceId: string;
  generation: number;
  revision: number;
  busy: boolean;
  canSend: boolean;
  messages: LiveMessage[];
}
export type Receipt = "accepted" | "queued" | "unknown";
type Fetcher = (
  machine: MachineAddress,
  path: string,
  init?: MachineInit,
) => Promise<MachineResponse>;
export class LiveError extends Error {
  readonly status: number;
  readonly reason: string;
  constructor(status: number, reason: string) {
    super(reason);
    this.status = status;
    this.reason = reason;
  }
}
const bad = (): never => {
  throw new LiveError(502, "protocol");
};
function obj(x: unknown): Record<string, unknown> {
  if (!x || typeof x !== "object" || Array.isArray(x)) return bad();
  return x as Record<string, unknown>;
}
function num(x: unknown): number {
  if (typeof x !== "number" || !Number.isSafeInteger(x) || x < 0) return bad();
  return x;
}
function flag(x: unknown): boolean {
  if (typeof x !== "boolean") return bad();
  return x;
}
function str(x: unknown, limit: number): string {
  if (typeof x !== "string" || x.length > limit) return bad();
  return x;
}
function inst(x: unknown): string {
  const s = str(x, 160);
  if (!/^[a-f0-9]{32}$/.test(s)) return bad();
  return s;
}
function base(x: { instanceId: string; generation: number }): string {
  num(x.generation);
  return "/collab/live/" + inst(x.instanceId);
}
function version(o: Record<string, unknown>): void {
  if (o.version !== 1) bad();
}
function bind(
  o: Record<string, unknown>,
  s: { instanceId: string; generation: number },
): void {
  version(o);
  if (o.instanceId !== s.instanceId || o.generation !== s.generation)
    throw new LiveError(409, "stale");
}
export function ordinaryText(t: string): boolean {
  return (
    !!t.trim() &&
    t.length <= 4000 &&
    !/^[\s\u200B-\u200F\uFEFF]*[!/$]/u.test(t) &&
    !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(t)
  );
}
export function omitPublished<T extends { id: string }>(
  legacy: readonly T[],
  live: readonly LiveSession[],
): T[] {
  // These IDs come from the same authenticated machine. Never infer identity by title or cwd.
  const ids = new Set(live.map((s) => s.sessionId));
  return legacy.filter((s) => !ids.has(s.id));
}
export function createCooperativeClient(
  machine: MachineAddress,
  fetcher: Fetcher = machineFetch,
) {
  async function request(
    path: string,
    body?: unknown,
    lease?: LiveLease,
  ): Promise<Record<string, unknown>> {
    // Direct/LAN bearer access is not an authenticated per-device Noise channel.
    if (!machine.relay) throw new LiveError(403, "unpaired");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const headers: Record<string, string> = { Accept: "application/json" };
      if (body !== undefined) headers["Content-Type"] = "application/json";
      if (lease) headers["X-OMP-Collab-Grant"] = lease.grant;
      const r = await fetcher(machine, path, {
        method: body === undefined ? "GET" : "POST",
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      let data: Record<string, unknown>;
      try {
        const wire = await r.text();
        if (wire.length > 1024 * 1024) return bad();
        data = obj(JSON.parse(wire));
      } catch (e) {
        if (r.ok) throw new LiveError(502, "protocol");
        throw new LiveError(r.status, "unavailable");
      }
      if (!r.ok) {
        const reason =
          typeof data.code === "string" &&
          [
            "stale",
            "busy",
            "denied",
            "gone",
            "unavailable",
            "unknown",
            "read_only",
            "unpaired",
          ].includes(data.code)
            ? data.code
            : "unavailable";
        throw new LiveError(r.status, reason);
      }
      return data;
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    async supported() {
      if (!machine.relay) return false;
      const x = await request("/hello");
      return Array.isArray(x.features) && x.features.includes(LIVE_FEATURE);
    },
    async list(): Promise<LiveSession[]> {
      const x = await request("/collab/live");
      version(x);
      if (!Array.isArray(x.sessions) || x.sessions.length > 512) return bad();
      return x.sessions.map((s0) => {
        const s = obj(s0);
        return {
          instanceId: inst(s.instanceId),
          generation: num(s.generation),
          sessionId: str(s.sessionId, 1024),
          title: str(s.title, 1024),
          busy: flag(s.busy),
          attached: flag(s.attached),
          ...(typeof s.canSend === "boolean" ? { canSend: s.canSend } : {}),
        };
      });
    },
    async attach(
      s: LiveSession,
      access: Access = s.canSend === false ? "view" : "prompt",
    ): Promise<LiveLease> {
      const x = await request(base(s) + "/attach", {
        generation: s.generation,
        access,
      });
      bind(x, s);
      const grant = str(x.grant, 512);
      if (!/^[a-f0-9]{64}$/.test(grant)) return bad();
      return {
        instanceId: s.instanceId,
        generation: s.generation,
        grant,
        canSend: flag(x.canSend),
      };
    },
    async snapshot(l: LiveLease): Promise<LiveSnapshot> {
      const x = await request(
        base(l) + "/snapshot?generation=" + l.generation,
        undefined,
        l,
      );
      bind(x, l);
      if (!Array.isArray(x.messages) || x.messages.length > 256) return bad();
      return {
        instanceId: l.instanceId,
        generation: l.generation,
        revision: num(x.revision),
        busy: flag(x.busy),
        canSend: flag(x.canSend),
        messages: x.messages.map((m0) => {
          const m = obj(m0);
          if (m.role !== "user" && m.role !== "assistant") return bad();
          return {
            role: m.role,
            text: str(m.text, 65536),
            partial: m.partial === true,
          };
        }),
      };
    },
    async prompt(
      l: LiveLease,
      id: string,
      text: string,
    ): Promise<{ id: string; state: Receipt }> {
      if (!l.canSend) throw new LiveError(403, "read_only");
      if (
        !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id) ||
        !ordinaryText(text)
      )
        throw new LiveError(400, "invalid_prompt");
      const x = await request(
        base(l) + "/prompt",
        { generation: l.generation, id, text },
        l,
      );
      version(x);
      if (
        x.id !== id ||
        !(
          x.state === "accepted" ||
          x.state === "queued" ||
          x.state === "unknown"
        )
      )
        return bad();
      return { id, state: x.state };
    },
    async detach(l: LiveLease): Promise<void> {
      const x = await request(
        base(l) + "/detach",
        { generation: l.generation },
        l,
      );
      if (x.ok !== true) bad();
    },
  };
}
