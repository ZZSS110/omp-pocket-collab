import assert from "node:assert/strict";
import { test } from "node:test";
import { createChatProjection } from "../src/chatProjection.ts";
import { createStreamingMarkdown, parseBlocks, sameBlock } from "../src/markdown.ts";
import { layoutRows, rowAt } from "../src/rows.ts";
import { galleryOf } from "../src/gallery.ts";
import { applyEventBatch, applyEvent } from "../src/messages.ts";

const msg = (id, role, text, extra = {}) => ({ kind:"message", id, role, text, ...extra });
const step = (id, name = "edit") => ({ kind:"tool", id, name, status:"done", args:{} });

test("closed chat turns survive live chunks by identity; replacement, prepend, search and gallery match full layout", () => {
  const image = { data:"blob:sha256:img", mimeType:"image/png" };
  const older = [msg("u", "user", "run", { createdAt:1, images:[image] }), step("tool"), msg("a","assistant","answer")];
  const ask = msg("u2","user","next",{createdAt:6});
  const project = createChatProjection();
  const reference = (items, streaming) => {
    const rows = layoutRows(items, streaming).reverse();
    const out = project(items, streaming);
    assert.deepEqual(out.rows, rows);
    assert.deepEqual(out.gallery, galleryOf(rows).reverse());
    assert.equal(rowAt(out.rows, 6), rowAt(rows,6), "search preserves the native anchor");
    return out;
  };
  const first = reference([...older,ask],true);
  const arr=[...older, ask, msg("m","assistant","hello",{streaming:true})];
  const second=reference(arr,true);
  for (const row of first.rows.filter(r => !["u2","turn:u2"].includes(r.id))) {
    assert.equal(second.rows.find(r => r.id === row.id),row);
  }
  assert.equal(first.gallery, second.gallery);
  reference([...arr,msg("m2","assistant","image!",{images:[image]})],false);
  reference([msg("x","user","prev"),...arr],true);
  reference([older[0],{...older[1],status:"error"},...arr.slice(2)],true);
  for(const items of [[],[msg("q","assistant","orphan")],[{kind:"notice",id:"s",level:"info",text:"x"},ask],[...arr, msg("x","user","last")]]) {
    reference(items,false); reference(items,true);
  }
});

test("incremental Markdown has exact block semantics for growing / corrected prose, lists, fences, tables and CRLF", () => {
  const fixture=["# 回复", "", "- a\n\n  b\n  - c\n\n- d", "", "plain", "", "> body\n> \n> - a", "",
    "x | y", "---|:---:", "1 | 2", "", "```js", "some\n\ncode;\t42", "```", "",
    "title", "======", "", "final *bold* 🚀 [x](https://example.com)", ""].join("\n");
  const stream=createStreamingMarkdown();
  for(const source of [fixture,fixture.replaceAll("\n","\r\n"),fixture.replace("plain","- e"),
    fixture.replace("> body","  - indented"),"\n- 1\n\n- 2\n\n\n- 3\n",fixture]) {
    for(let n=0;n<=source.length;n++) assert.deepEqual(stream.parse(source.slice(0,n)),parseBlocks(source.slice(0,n)));
  }
  const a=stream.parse("A\n\nB\nC"), b=stream.parse("A\n\nB\nCD");
  assert.equal(a[0],b[0],"completed node reused");
  // The prior list may consume new bullets even if the same blank separator remains.
  stream.parse("- one\n\nplain\n");
  assert.deepEqual(stream.parse("- one\n\n- two\n"),parseBlocks("- one\n\n- two\n"));
  const blocks=parseBlocks(fixture);
  for(const x of blocks) for(const y of [...blocks,structuredClone(x)]) assert.equal(sameBlock(x,y),JSON.stringify(x)===JSON.stringify(y));
});

test("frame coalescing retains event order, partial text, new tools, and leaves the published input immutable", () => {
  const original = [Object.freeze(msg("m","assistant","",{streaming:true,open:true}))];
  Object.freeze(original);
  const delta = d=>({type:"message_update",message:{role:"assistant",id:"m"},assistantMessageEvent:{type:"text_delta",delta:d}});
  const events=[delta("abc"),delta("def"),{type:"tool_execution_start",toolCallId:"t",toolName:"edit",args:{}},
    delta("ghi"),{type:"message_end",message:{id:"m",role:"assistant",content:"abcdefghi",stopReason:"stop"}}];
  const originalNow=Date.now;
  try {
    Date.now=()=>1700000000000;
    const expected=events.reduce(applyEvent,original);
    assert.deepEqual(applyEventBatch(original,events),expected);
    assert.equal(original[0].text,"");
    assert.equal(applyEventBatch(original,[{type:"ignored"}]),original);
  } finally { Date.now=originalNow; }
});
