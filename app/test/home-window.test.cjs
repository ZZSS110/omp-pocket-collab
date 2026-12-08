// Exercise the actual HomeScreen, groups and RN VirtualizedList window engine.
// Native views and transport are inert. These are mount/interaction counts, not device FPS.
const assert = require("node:assert/strict");
const test = require("node:test");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const babel = require("@babel/core");
const React = require("react");
const { act, create } = require("react-test-renderer");
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const h = React.createElement;
const noop = () => {};
const settle = (action) => act(async () => { action(); await new Promise(setImmediate); });
const rn = {
  AppState: { currentState: "active", addEventListener: () => ({ remove: noop }) },
  ActivityIndicator: "ActivityIndicator", Pressable: "Pressable", Text: "Text", TextInput: "TextInput", View: "View",
  ScrollView: "ScrollView", RefreshControl: "RefreshControl", I18nManager: { isRTL: false }, Platform: { OS: "android" },
  StyleSheet: { create: (x) => x, compose: (a, b) => [a, b], flatten: (x) => x, hairlineWidth: 1 },
};
const theme = { useStyles: () => ({}), useColors: () => ({}), radius: {} };
const translation = { t: (key, vars) => key === "common.pair" ? vars.label : key };
const language = { useLanguage: () => "en" };
const machine = { id: "fixture", url: "fixture", token: "", name: "workstation" };
const marks = { seen: new Map(), pinned: new Set() };
const types = (...names) => Object.fromEntries(names.map((name) => [name, name]));

function subject(relative, mocks) {
  const file = path.resolve(__dirname, relative);
  const mod = new Module(file, module);
  mod.require = (id) => Object.hasOwn(mocks, id) ? mocks[id] : require(id);
  mod._compile(ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText, file);
  return mod.exports;
}

// Reanimated delegates to RN FlatList/VirtualizedList. Load the installed window
// engine (which ships as Flow) with only its platform bindings mocked.
function nativeWindow() {
  const cache = new Map();
  const flags = { fixVirtualizeListCollapseWindowSize: () => true, deferFlatListFocusChangeRenderUpdate: () => false };
  const load = (file) => {
    if (cache.has(file)) return cache.get(file).exports;
    const mod = new Module(file, module);
    const from = Module.createRequire(file);
    cache.set(file, mod);
    mod.require = (id) => {
      if (id === "react-native") return rn;
      if (id.endsWith("/ReactNativeFeatureFlags")) return flags;
      return id.startsWith(".") ? load(from.resolve(id)) : from(id);
    };
    const transformed = babel.transformFileSync(file, {
      babelrc: false, configFile: false, presets: [require.resolve("@react-native/babel-preset")],
    });
    mod._compile("const __DEV__ = false;\n" + transformed.code, file);
    return mod.exports;
  };
  const List = load(require.resolve("@react-native/virtualized-lists/Lists/VirtualizedList")).default;
  const getItem = (data, index) => data[index];
  const getItemCount = (data) => data.length;
  return function NativeWindow(props) { return h(List, { ...props, getItem, getItemCount }); };
}

const groups = subject("../src/sessionGroups.ts", { "./i18n/index.ts": translation });
const rows = subject("../src/homeRows.ts", {});
const cooperative = subject("../src/cooperative.ts", { "./link.ts": {} });
const baseListMocks = {
  "react-native": rn, "../api": {}, "../sessionGroups": groups, "../theme": theme, "../takeover": {}, "../sync": {},
  "../transcripts": {}, "../i18n/index.ts": translation, "../i18n/native.ts": language, "./ui": { PressableScale: "SessionButton" },
  "./icons": types("CheckGlyph", "PinGlyph"), "./brand": types("RunningMark", "Spinner"),
};
const list = subject("../src/components/SessionList.tsx", baseListMocks);
const empty = [];
const now = new Date().setHours(12, 0, 0, 0);
const sessions = Array.from({ length: 501 }, (_, i) => ({
  id: "s" + i, title: "Session " + i, cwd: "/projects/work", status: "idle", origin: "omp", updatedAt: now - i, createdAt: now - 500,
}));
const published = { sessionId: "s498", instanceId: "c498", generation: 1 };
const live = { kind: "ready", rows: [published] };

function dashboard() {
  const hooks = {
    useMachineSessions: () => ({ sessions, loading: false, error: null, refresh: noop, setSessions: noop }),
    useTranscriptSync: noop,
    useSessionSearch: (_, query) => query ? { remote: true, results: [
      { session: sessions[498], match: { kind: "title" } },
      { session: sessions[499], match: { kind: "message", snippet: "needle", timestamp: 42 } },
    ], error: null } : { remote: false, results: null, error: null },
  };
  const ui = types("Banner","Button","Field","PressableScale");
  const sheet = ({visible, children}) => visible ? h("Sheet", null, children) : null;
  const { HomeScreen } = subject("../src/screens/HomeScreen.tsx", {
    "react-native": rn, "react-native-reanimated": { FlatList: nativeWindow() },
    "react-native-safe-area-context": { useSafeAreaInsets: () => ({ bottom: 0 }) },
    "./CooperativeScreen": {
      useLiveDirectory: () => ({ dir: live, retry: noop }), LiveDirectory: "LiveDirectory",
    },
    "../cooperative.ts": cooperative,
    "../api": { knownFeatures: () => empty, daemonFeatures: async () => empty },
    "../components/ApprovalWidget": types("ApprovalWidget"), "../components/brand": types("LiveDot"),
    "../components/icons": types("ChatGlyph","ChevronDownGlyph","PinGlyph","CloseGlyph","ForkGlyph","PlusGlyph","SearchGlyph"),
    "../components/LargeTitle": { PageBar: "PageBar", usePageScroll: () => ({ y: 0, props: {} }), usePageTop: () => 44 },
    "../components/Surface": types("Panel","SurfaceAction"), "../components/controls": types("Segmented"),
    "../components/TabBar": { TAB_BAR_HEIGHT: 56 }, "../components/SessionList": { ...list, ...hooks },
    "../machines": { machineLabel: m => m.name }, "../components/ui": { ...ui, Sheet: sheet, ConfirmSheet: sheet },
    "../probe": {}, "../homeRows": rows, "../sessionGroups": groups, "../sessionMarks": { useSessionMarks: () => marks, noteSessions: noop },
    "../theme": theme, "../transcripts": {}, "../drafts": {
      draftKeys: { newSession: () => "new", search: () => "search" }, useDraft: () => React.useState(""),
    },
    "../i18n/index.ts": translation, "../i18n/native.ts": language,
  });
  return HomeScreen;
}

test("500 sessions: home mounts a window of actual session rows; join, open, long-press and message search keep their routes", async () => {
  const calls = [], joins = [];
  let tree, baseline;
  try {
    const history = cooperative.omitPublished(sessions, live.rows); // Identical 500 eligible sessions before/after.
    await settle(() => { baseline = create(h(list.SessionGroups, { groups: groups.groupSessions(history), onPress: noop })); });
    assert.equal(baseline.root.findAllByType("SessionButton").length, 500); // Original eager group rendering.
    await settle(() => baseline.unmount()); baseline = null;

    const HomeScreen = dashboard();
    await settle(() => { tree = create(h(HomeScreen, {
      machine, machines: [machine], newRequest: 0, onPublishedLive: noop, onPickMachine: noop, onWaiting: noop, onRetry: noop,
      onOpen: (...args) => calls.push(args), onJoinLive: (...args) => joins.push(args),
    })); });
    const first = tree.root.findAllByType("SessionButton");
    assert.equal(first.length, 11, "12 initial virtual cells = one heading and 11 real SessionRows");
    assert.equal(first[0].props.accessibilityLabel, "Session 0");
    await settle(() => first[0].props.onPress());
    assert.equal(calls.at(-1)[0], machine); assert.equal(calls.at(-1)[1], sessions[0]);
    await settle(() => first[0].props.onLongPress());
    assert.ok(tree.root.findAllByType("Button").some(b => b.props.label === "home.pin"));
    await settle(() => tree.root.findByType("LiveDirectory").props.open(published));
    assert.deepEqual(joins, [[machine, published]]);
    const input = tree.root.findByType("TextInput");
    await settle(() => input.props.onChangeText("needle"));
    assert.equal(tree.root.findByType("TextInput"), input, "editing a search must not remount its input");
    const found = tree.root.findAllByType("SessionButton");
    assert.deepEqual(found.map(x => x.props.accessibilityLabel), ["Session 499"], "published sessions must not reappear as legacy history");
    assert.ok(found[0].findAllByType("Text").some(t => t.props.children === "needle"));
    await settle(() => found[0].props.onPress());
    assert.deepEqual(calls.at(-1), [machine, sessions[499], 42]);
  } finally {
    if (tree) await settle(() => tree.unmount());
    if (baseline) await settle(() => baseline.unmount());
  }
});

test("hiding the home cancels its sync pass and removes background refresh/listeners; returning re-enables them", async (t) => {
  let callback, appChange, tree;
  const shared = new Set();
  let runs = 0;
  t.mock.method(global, "setInterval", (tick) => { callback = tick; const token = {}; shared.add(token); return token; });
  t.mock.method(global, "clearInterval", (token) => { shared.delete(token); });
  const passes = [];
  const fakeState = { currentState: "active", addEventListener: (_, fn) => { appChange = fn; return { remove: () => { appChange = null; } }; } };
  const { useTranscriptSync } = subject("../src/components/SessionList.tsx", {
    ...baseListMocks, "react-native": { ...rn, AppState: fakeState },
    "../sync": { syncSessions: (_, __, allowed) => passes.push(allowed) },
  });
  const refresh = () => { runs++; };
  function Probe({ active }) { useTranscriptSync(machine, sessions, refresh, active); return null; }
  try {
    await settle(() => { tree = create(h(Probe, { active: true })); });
    assert.equal(passes.length, 1); assert.equal(passes[0](), true); assert.equal(shared.size, 1);
    callback();
    assert.equal(runs, 1);
    await settle(() => tree.update(h(Probe, { active: false })));
    assert.equal(passes[0](), false); assert.equal(shared.size, 0); assert.equal(appChange, null);
    await settle(() => tree.update(h(Probe, { active: true })));
    assert.equal(passes.length, 2); assert.equal(passes[1](), true); assert.equal(shared.size, 1);
    appChange("active"); assert.equal(runs, 2);
  } finally { if (tree) await settle(() => tree.unmount()); }
});
