// SPDX-License-Identifier: Apache-2.0
// Run: node app/bench/transcript.mjs (Node 24+; no network or device).
// CPU microbenchmark, not an Android frame-time or UI-speed measurement.
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { createChatProjection } from "../src/chatProjection.ts";
import { galleryOf } from "../src/gallery.ts";
import { createStreamingMarkdown, parseBlocks } from "../src/markdown.ts";
import { layoutRows } from "../src/rows.ts";

const turns = 300, frames = 240;
const message = (role, id, text, extra = {}) => ({ kind: "message", role, id, text, ...extra });
const transcript = [];
for (let i = 0; i < turns; i++) {
  transcript.push(message("user", "u" + i, "Look at file " + i));
  transcript.push({ kind: "tool", id: "t" + i, name: "read", status: "done", args: { path: "sample.ts" } });
  const extra = i % 20 === 0 ? { images: [{ data: "blob:sha256:image" + i, mimeType: "image/png" }] } : {};
  transcript.push(message("assistant", "a" + i, "Done with file " + i, extra));
}
const history = [...transcript, message("user", "current", "Summarize the results")];
let streamed = "";
const snapshots = Array.from({ length: frames }, (_, i) => {
  streamed += " " + i;
  return [...history, message("assistant", "in-progress", streamed, { streaming: true, open: true })];
});
const replies = [];
let prose = "";
for (let i = 0; i < frames; i++) {
  prose += i % 4 === 0 ? "\n\n### Section " + i + "\n\n" : ("The measured delta in batch " + i + " was **in range**. ");
  replies.push(prose);
}

const full = (items) => {
  const rows = layoutRows(items, true).reverse();
  return { rows, gallery: galleryOf(rows).reverse() };
};
const shared = createChatProjection();
for (const i of [0, 1, 2, frames - 1]) assert.deepEqual(shared(snapshots[i], true), full(snapshots[i]));
const parser = createStreamingMarkdown();
for (const r of replies) assert.deepEqual(parser.parse(r), parseBlocks(r));

function timed(fn) {
  const start = performance.now();
  const value = fn();
  return [performance.now() - start, value];
}
function compare(label, a, b) {
  const [u, v] = [[], []];
  assert.equal(a(), b(), "both paths must consume identical outputs");
  // Interleave and reverse order over samples; compare medians, not a single timed race.
  for (let i = 0; i < 7; i++) {
    if (i % 2) { v.push(timed(b)[0]); u.push(timed(a)[0]); }
    else { u.push(timed(a)[0]); v.push(timed(b)[0]); }
  }
  const median = vector => vector.sort((x, y) => x - y)[3];
  console.log(label + ": full " + median(u).toFixed(2) + " ms -> incremental " + median(v).toFixed(2) + " ms (median total across " + frames + " updates)");
}
function projectWith(make) {
  const project = make();
  let checksum = 0;
  for (const s of snapshots) {
    const { rows, gallery } = project(s, true);
    checksum += rows.length + gallery.length + rows[0].item.text.length;
  }
  return checksum;
}
function parseWith(make) {
  const parse = make();
  let checksum = 0;
  for (const r of replies) {
    const blocks = parse(r);
    checksum += blocks.length + (blocks.at(-1).text || "").length;
  }
  return checksum;
}
console.log("Node " + process.version + "; " + turns + " closed turns; " + frames + " growing reply snapshots.");
compare("Rows and gallery", () => projectWith(() => full), () => projectWith(createChatProjection));
compare("Markdown blocks", () => parseWith(() => parseBlocks), () => parseWith(() => {
  const stream = createStreamingMarkdown(); return s => stream.parse(s);
}));
const share = p => {
  const x = p(snapshots[0], true).rows, y = p(snapshots[1], true).rows;
  return [x.filter((row, i) => row === y[i]).length, y.length];
};
console.log("Shared row objects across live updates: full " + share(full).join("/") + ", incremental " + share(createChatProjection()).join("/") + ".");
