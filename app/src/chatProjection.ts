// SPDX-License-Identifier: Apache-2.0
import { galleryOf, type GalleryItem } from "./gallery.ts";
import { gapBefore, layoutRows, type Row } from "./rows.ts";
import type { ChatItem } from "./types";

/** Per-screen projection; no global transcript state. Snapshot replacements invalidate by item identity. */
export function createChatProjection() {
  let held: readonly ChatItem[] = [];
  let history: Row[] = []; // newest first, like the native inverted list
  let pictures: GalleryItem[] = []; // oldest first, like the native image viewer
  return (items: readonly ChatItem[], streaming: boolean) => {
    // A user prompt closes all preceding turns. A new token cannot change their layout
    // unless the transport actually replaced one of the history objects (reconnect, prepend, echo).
    let boundary = items.length - 1;
    while (boundary > 0) {
      const item = items[boundary];
      if (item?.kind === "message" && item.role === "user") break;
      boundary--;
    }
    boundary = Math.max(0, boundary);
    if (held.length !== boundary || !held.every((old, i) => old === items[i])) {
      held = items.slice(0, boundary);
      history = layoutRows(held, false).reverse();
      pictures = galleryOf(history).reverse();
    }
    const active = layoutRows(items.slice(boundary), streaming);
    if (history.length && active[0]) active[0].gap = gapBefore(active[0].kind, history[0]!.kind);
    active.reverse();
    const rows = active.concat(history);
    const currentPictures = galleryOf(active);
    if (currentPictures.length === 0) return { rows, gallery: pictures };
    // The original gallery took the newest occurrence of each key, including duplicates across turns.
    const keys = new Set(currentPictures.map(p => p.key));
    return { rows, gallery: pictures.filter(p => !keys.has(p.key)).concat(currentPictures.reverse()) };
  };
}
