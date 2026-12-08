// SPDX-License-Identifier: Apache-2.0
import type { SessionGroup } from "./sessionGroups";
import type { SearchResult, SessionSummary } from "./types";

type Asking = SessionSummary & { request: NonNullable<SessionSummary["request"]> };
export type HomeRow =
  | { kind: "approval"; key: string; session: Asking }
  | { kind: "heading"; key: string; group: SessionGroup["key"]; title: string; count: number }
  | {
      kind: "session"; key: string; session: SessionSummary; first: boolean; last: boolean;
      snippet?: string; at?: number; search?: true;
    };

/** Build descriptors, not views: each session (not each entire group) is one virtual cell. */
export function homeRows(
  asking: readonly Asking[],
  groups: readonly SessionGroup[],
  results: readonly SearchResult[] | null,
): HomeRow[] {
  const rows: HomeRow[] = asking.map((session) => ({
    kind: "approval", key: `a:${session.id}:${session.request.id}`, session,
  }));
  if (results !== null) {
    results.forEach(({ session, match }, index) => {
      rows.push({
        kind: "session", key: `r:${session.id}`, session, search: true, first: index === 0, last: index === results.length - 1,
        ...(match.kind === "message" ? { snippet: match.snippet, at: match.timestamp } : {}),
      });
    });
    return rows;
  }
  for (const { key, title, sessions } of groups) {
    rows.push({ kind: "heading", key: `g:${key}`, group: key, title, count: sessions.length });
    sessions.forEach((session, index) => rows.push({
      kind: "session", key: `s:${session.id}`, session, first: index === 0, last: index === sessions.length - 1,
    }));
  }
  return rows;
}
