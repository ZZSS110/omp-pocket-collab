// Mount the regular session's real reply row and rich Markdown renderer; only hosts/services are stubbed.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const ts = require("typescript");
const fs = require("node:fs"), path = require("node:path"), Module = require("node:module");
const React = require("react"), { act, create } = require("react-test-renderer");
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement;

function component(file, mocks) {
  const filename = path.resolve(__dirname, file);
  const js = ts.transpileModule(fs.readFileSync(filename, "utf8"), { compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
  } }).outputText;
  const mod = new Module(filename, module);
  mod.require = id => Object.hasOwn(mocks, id) ? mocks[id] : id.startsWith(".") ? {} : require(id);
  mod._compile(js, filename);
  return mod.exports;
}

test("regular reply row: a selected code scroller survives token updates and completion; history is not reparsed", async () => {
  const { createChatProjection } = await import("../src/chatProjection.ts");
  const md = await import("../src/markdown.ts");
  const parsed = { permanent: [], live: [], inline: [] };
  const styles = new Map();
  const palette = { dark: false };
  const common = {
    "react-native": { Text: "Text", View: "View", ScrollView: "ScrollView", Pressable: "Pressable",
      StyleSheet: { create: x => x, hairlineWidth: 1 }, PixelRatio: { getFontScale: () => 1 } },
    "../theme": { radius: { sm: 4 }, SCALE: { body: 1, code: 1, ui: 1 }, useColors: () => palette,
      useStyles: factory => { if (!styles.has(factory)) styles.set(factory, factory(palette)); return styles.get(factory); } },
    "../i18n/index.ts": { t: x => x }, "../i18n/native.ts": { useLanguage: () => "en" },
    "./icons": { CheckGlyph: "Check", WrapGlyph: "Wrap", CopyGlyph: "Copy" },
  };
  const { Markdown } = component("../src/components/Markdown.tsx", { ...common, "react-native-svg": {}, "expo-clipboard": {},
    "../markdown": { ...md, parseMarkdown: s => (parsed.permanent.push(s), md.parseMarkdown(s)),
      parseInline: s => (parsed.inline.push(s), md.parseInline(s)), createStreamingMarkdown: () => {
        const parser = md.createStreamingMarkdown();
        return { reset: () => parser.reset(), parse: s => (parsed.live.push(s), parser.parse(s)) };
      } },
  });
  const { TranscriptRow, TranscriptFolds } = component("../src/components/Transcript.tsx", { ...common,
    "./Markdown": { Markdown }, "./ImageViewer": { partsGallery: () => [], useOpenInGallery: () => () => false },
    "react-native-reanimated": { ReduceMotion: {} }, "react-native-worklets": {},
  });
  const { applyEventBatch } = await import("../src/messages.ts");
  const project = createChatProjection();
  const machine = { id: "fixture" }, noop = () => {};
  const code = "raw bytes";
  const first = "# Stable heading\n\n```txt\n" + code + "\n```\n\nstream\n";
  const history = [
    { kind: "message", id: "u", role: "user", text: "past prompt" },
    { kind: "message", id: "a", role: "assistant", text: "previous reply" },
    { kind: "message", id: "v", role: "user", text: "current prompt" },
  ];
  let items = applyEventBatch(history, [{ type:"message_start", message:{ id:"b", role:"assistant", content:"", timestamp:1 } }]);
  const delta = delta => ({ type:"message_update", message:{id:"b",role:"assistant"},assistantMessageEvent:{type:"text_delta",delta} });
  const seen = [];
  const render = busy => h(TranscriptFolds, { onRowTouch: id => seen.push(id) }, ...project(items, busy).rows.filter(r => r.kind === "reply")
    .map(row => h(TranscriptRow, { key: row.id, row, machine, cwd:"", animate:false, onOpenStep:noop })));
  const text = json => typeof json === "string" ? json : Array.isArray(json)
    ? json.map(text).join("") : (json.children ?? []).map(text).join("");
  let tree;
  try {
    items = applyEventBatch(items, [delta(first)]);
    await act(() => { tree = create(render(true)); });
    const toggle = tree.root.findByProps({ accessibilityRole:"switch" });
    await act(() => toggle.props.onPress());
    const scroller = tree.root.findByType("ScrollView");
    assert.equal(scroller.props.horizontal, true);
    assert(text(tree.toJSON()).includes(code));
    assert(text(tree.toJSON()).includes("▍"));
    const touch = tree.root.findAll(n => n.type === "View" && n.props.onTouchStart)[0];
    touch.props.onTouchStart();
    assert.deepEqual(seen,["b"]);
    items = applyEventBatch(items, [delta("more"),delta(" output")]);
    await act(() => tree.update(render(true)));
    assert.equal(tree.root.findByType("ScrollView"),scroller, "reading position/unwrap state kept");
    assert.deepEqual(parsed.live,[first, first + "more output"]);
    assert.deepEqual(parsed.permanent,["previous reply"]);
    assert.equal(parsed.inline.filter(x => x === "Stable heading").length,1);
    items = applyEventBatch(items, [{type:"message_end", message:{id:"b",role:"assistant",content:first+"more output",stopReason:"stop"}}]);
    await act(() => tree.update(render(false)));
    assert.equal(tree.root.findByType("ScrollView"),scroller);
    assert(!text(tree.toJSON()).includes("▍"));
    assert(text(tree.toJSON()).includes("more output"));
    assert.deepEqual(parsed.permanent,["previous reply", first + "more output"]);
  } finally { if (tree) await act(() => tree.unmount()); }
});
