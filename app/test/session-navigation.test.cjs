// Mount the production App router and ScreenStack. Replace native hosts, services and leaf screens,
// not the route callbacks: a swipe must not pop a regular chat or detach a live room.
const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const React = require("react");
const { act, create } = require("react-test-renderer");
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const h = React.createElement;
const noop = () => {};
const settle = (action) => act(async () => { action(); await new Promise(setImmediate); });
const tabs = ["sessions", "computers", "settings"];
const machine = { id: "local", name: "fixture", url: "no-network", token: "" };
const settings = { language: "system", appearance: "system", notifications: false, lastMachineId: machine.id };

// Scoped TSX loader: only the selected module sees the supplied doubles.
function subject(file, mocks) {
  const filename = path.resolve(__dirname, file);
  const compiled = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  });
  const mod = new Module(filename, module);
  mod.require = (id) => Object.hasOwn(mocks, id) ? mocks[id] : require(id);
  mod._compile(compiled.outputText, filename);
  return mod.exports;
}

function mountableApp({ storedMachines = [machine], onProbe = noop } = {}) {
  let onSystemBack;
  const inertListener = () => ({ remove: noop });
  const rn = {
    View: "View", ActivityIndicator: "ActivityIndicator", StyleSheet: { create: (v) => v, absoluteFill: { position: "absolute" } },
    Appearance: { setColorScheme: noop }, useColorScheme: () => "dark", useWindowDimensions: () => ({ width: 360, height: 740, fontScale: 1 }),
    Platform: { OS: "android", Version: 32 }, Linking: { getInitialURL: async () => null, addEventListener: inertListener },
    AppState: { currentState: "active", addEventListener: inertListener },
    BackHandler: { addEventListener: (event, listener) => {
      assert.equal(event, "hardwareBackPress"); onSystemBack = listener;
      return { remove: () => { if (onSystemBack === listener) onSystemBack = undefined; } };
    } },
  };
  const native = { "react-native": rn, "react-native-gesture-handler": { GestureHandlerRootView: "GesturesRoot" } };
  const screens = Object.fromEntries(["HomeScreen", "MachinesScreen", "ChatScreen", "CooperativeScreen", "SettingsScreen", "PairScanner"]
    .map((n) => [`./src/screens/${n}`, { [n]: n }]));
  const parts = Object.fromEntries(["AttentionBanner", "MachineSwitcher", "SessionSwitcher", "TabPager", "UpdateSheet"]
    .map((n) => [`./src/components/${n}`, { [n]: n }]));
  const { default: App } = subject("../App.tsx", {
    ...native, ...screens, ...parts, "./src/components/ScreenStack": subject("../src/components/ScreenStack.tsx", native),
    "expo": { requireOptionalNativeModule: () => null }, "expo-status-bar": { StatusBar: "StatusBar" },
    "react-native-keyboard-controller": { KeyboardProvider: "KeyboardProvider" },
    "react-native-safe-area-context": { SafeAreaProvider: "SafeAreaProvider", SafeAreaView: "SafeAreaView" },
    "react-native-reanimated": { useSharedValue: (v) => React.useRef({ value: v }).current },
    "./app.json": require("../app.json"), "./modules/omp-glass/src": { GlassTarget: "View" },
    "./modules/omp-attention/src": { setMachines: noop, setEnabled: noop, setStrings: noop, isSupported: () => false,
      isBatteryRestricted: () => false, takePendingOpen: () => null, onOpenSession: () => noop, onAttention: () => noop },
    "./src/components/TabBar": { TAB_ORDER: tabs, TabBar: "TabBar" }, "./src/components/Portal": { PortalProvider: "PortalProvider" },
    "./src/components/brand": { MotionScope: "MotionScope" }, "./src/drafts": { loadDrafts: async () => {} },
    "./src/i18n/index.ts": { setLanguage: noop, resolveLanguage: () => "en" },
    "./src/i18n/native.ts": { nativeStrings: () => ({}), systemLocale: () => "en", useLanguage: () => "en" },
    "./src/probe": { probeMachine: async (host) => { onProbe(host.id); return { state: "unreachable" }; } }, "./src/relay/hosts": { selectAccountRelay: noop },
    "./src/storage": { DEFAULT_SETTINGS: settings, loadMachines: async () => storedMachines, loadSettings: async () => settings, saveSettings: noop },
    "./src/theme": { palette: () => ({ bg: "#000", dark: true }) }, "./src/useApkUpdate": { useApkUpdate: () => ({ sheet: null }) },
    "./src/relay/attention": {}, "./src/transcripts": {}, "./src/pairing": {},
  });
  return { App, systemBack: () => onSystemBack() };
}

function assertNoNavigationRecognizer(screen) {
  // A recognizer or responder wrapping a session can take a rightward drag from nested code and images.
  for (let node = screen; node; node = node.parent) {
    assert.notEqual(node.type, "GestureDetector");
    assert(!Object.keys(node.props).some((k) => /^(onSwipeBack|on(?:Move|Start)ShouldSetResponder|onResponder|onPan|onTouch|onPointer)/.test(k)),
      "unexpected navigation recognizer on an ancestor of the session");
  }
}

test("session navigation: App opens chat and cooperative routes without a swipe recognizer; button/system Back restore the list", async () => {
  const { App, systemBack } = mountableApp();
  let tree;
  try {
    await settle(() => { tree = create(h(App)); });
    const home = tree.root.findByType("HomeScreen");
    const chat = { id: "chat", title: "chat" };
    const live = { instanceId: "instance", generation: 1, sessionId: "live", title: "live" };
    for (const [kind, open] of [["ChatScreen", () => home.props.onOpen(machine, chat)], ["CooperativeScreen", () => home.props.onJoinLive(machine, live)]]) {
      for (const exit of ["button", "system"]) {
        await settle(open);
        const screen = tree.root.findByType(kind);
        assertNoNavigationRecognizer(screen);
        assert.equal(home.props.active, false);
        const hidden = tree.root.findAll((n) => n.type === "View" && n.props.pointerEvents === "none" && n.props.importantForAccessibility === "no-hide-descendants");
        assert.equal(hidden.length, 1);
        assert.equal(hidden[0].findByType("HomeScreen"), home);
        await settle(() => {
          if (exit === "button") screen.props.onBack();
          else assert.equal(systemBack(), true);
        });
        assert.equal(tree.root.findAllByType(kind).length, 0);
        assert.equal(tree.root.findByType("HomeScreen"), home);
        assert.equal(home.props.active, true);
        assert.equal(systemBack(), false); // At the root, return control to Android.
      }
    }
  } finally { if (tree) await settle(() => tree.unmount()); }
});

test("host polling follows the visible route: selected host on home, all in Computers, none in Settings or a pushed session", async (t) => {
  const other = { ...machine, id: "other", name: "other", url: "other" };
  const probes = [];
  const { App } = mountableApp({ storedMachines: [machine, other], onProbe: id => probes.push(id) });
  const timers = new Set();
  t.mock.method(global, "setInterval", (callback, delay) => {
    assert.equal(delay, 15_000); timers.add(callback); return callback;
  });
  t.mock.method(global, "clearInterval", (token) => timers.delete(token));
  const nextInterval = () => settle(() => { for (const fn of timers) fn(); });
  let tree;
  try {
    await settle(() => { tree = create(h(App)); });
    assert.deepEqual(probes.splice(0), [machine.id]);
    await nextInterval();
    assert.deepEqual(probes.splice(0), [machine.id]);
    const tab = name => settle(() => tree.root.findByType("TabBar").props.onSelect(name));
    await tab("computers");
    assert.deepEqual(probes.splice(0).sort(), [machine.id, other.id].sort());
    await nextInterval();
    assert.deepEqual(probes.splice(0).sort(), [machine.id, other.id].sort());
    await tab("settings");
    assert.equal(timers.size, 0);
    await nextInterval();
    assert.deepEqual(probes, []);
    await tab("sessions");
    assert.deepEqual(probes.splice(0), [machine.id]);
    await settle(() => tree.root.findByType("HomeScreen").props.onOpen(machine, { id: "chat", title: "chat" }));
    assert.equal(timers.size, 0);
    await nextInterval();
    assert.deepEqual(probes, []);
  } finally { if (tree) await settle(() => tree.unmount()); }
});
