import type { LiveMessage } from "./cooperative.ts";

export interface FeedMessage extends LiveMessage { key: string }

function equal(a: LiveMessage, b: LiveMessage): boolean {
  return a.role === b.role && a.text === b.text && a.partial === b.partial;
}

/**
 * V1 sends a sliding window, not permanent message IDs. Keep the IDs and object
 * references of retained rows across snapshots (including the streaming tail).
 * A fresh immutable row is created only for a changed or new message. Identical
 * messages remain separate rows. State stays local to this mounted room.
 */
export function reconcileFeed(previous: readonly FeedMessage[], incoming: readonly LiveMessage[]): readonly FeedMessage[] {
  let start = 0;
  while (start < previous.length) {
    const retained = previous.length - start;
    if (retained <= incoming.length && previous.slice(start).every((old, i) =>
      equal(old, incoming[i]!) || (old.partial && i === retained - 1 && old.role === incoming[i]!.role),
    )) break;
    start++;
  }
  let next = Number(previous[previous.length - 1]?.key ?? 0) + 1;
  let changed = start !== 0 || incoming.length !== previous.length;
  const result = incoming.map((item, i) => {
    const old = previous[start + i];
    if (old && equal(old, item)) return old;
    changed = true;
    return { ...item, key: old?.key ?? String(next++) };
  });
  return changed ? result : previous;
}

type Snapshot = import("./cooperative.ts").LiveSnapshot;
type Clock = { now(): number; after(ms: number, f: () => void): () => void };
const realClock: Clock = {
  now: Date.now,
  after(ms, f) {
    const task = setTimeout(f, ms);
    return () => clearTimeout(task);
  },
};
const NORMAL = 1100;
const FAST = 450;

/**
 * V1's host serves a bounded full snapshot, not a stream. Refresh immediately
 * on admission, never fire concurrent reads for one lease, and don't hammer
 * slow links or a busy model that has stopped producing text.
 */
export function createLivePoller(
  read: () => Promise<Snapshot>,
  receive: (s: Snapshot) => void,
  failed: (error: unknown) => void,
  clock: Clock = realClock,
) {
  let active = true, inFlight = false, again = false;
  let cancel: (() => void) | undefined;
  let lastRevision = -1, lastBusy = false, quiet = 0;
  function schedule(ms: number) {
    cancel?.();
    cancel = clock.after(ms, () => { cancel = undefined; void run(); });
  }
  async function run() {
    if (!active) return;
    if (inFlight) { again = true; return; }
    inFlight = true;
    const start = clock.now();
    try {
      const s = await read();
      if (!active) return;
      receive(s);
      if (!active) return;
      quiet = lastRevision === s.revision && lastBusy === s.busy ? quiet + 1 : 0;
      lastRevision = s.revision;
      lastBusy = s.busy;
      let fast = (s.busy || s.messages.at(-1)?.partial === true)
        && quiet < 2 && clock.now() - start <= FAST;
      // Snapshot lengths are UTF-16 code units, a cheap proxy to avoid fast
      // polling for large histories. No repeated stringify/encode pass.
      if (fast) {
        let size = 0;
        for (const m of s.messages) {
          size += m.text.length;
          if (size > 12 * 1024) { fast = false; break; }
        }
      }
      if (again) { again = false; schedule(0); }
      else schedule(fast ? FAST : NORMAL);
    } catch (error) {
      if (active) { active = false; failed(error); }
    } finally { inFlight = false; }
  }
  return {
    refresh() {
      if (!active) return;
      cancel?.();
      cancel = undefined;
      void run();
    },
    stop() {
      active = false;
      cancel?.();
      cancel = undefined;
      // An already authorized read is allowed to finish, but can neither paint
      // nor schedule another read, even if a different room has since opened.
    },
  };
}
