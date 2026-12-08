// Render the real toolbar, action and status text with native primitives stubbed.
// No simulator or display timing is implied by these component tests.
const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const babel = require("@babel/core");
const Module = require("node:module");
const React = require("react");
const { act, create } = require("react-test-renderer");

test("solid chrome in light and dark: opaque bars, accessible tabs/actions, still status", async () => {
  const oldLoad = Module._load;
  const oldTs = require.extensions[".ts"], oldTsx = require.extensions[".tsx"];
  const rn = {
    View: "View", Text: "Text", Pressable: "Pressable",
    ActivityIndicator: "ActivityIndicator",
    Easing: { bezier: () => null },
    useColorScheme: () => scheme,
    StyleSheet: { create: rules => rules, hairlineWidth: 1 },
  };
  const uiLabels = { "common.settings": "设置", "home.tab.sessions": "会话", "home.tab.computers": "电脑" };
  const h = React.createElement;
  let scheme = "light";
  let tree;
  const beforeAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  try {
    require.extensions[".ts"] = require.extensions[".tsx"] = (m, filename) =>
      m._compile(babel.transformSync(fs.readFileSync(filename, "utf8"), {
        filename, configFile: false, babelrc: false,
        presets: [require.resolve("@babel/preset-typescript")],
        plugins: [[require.resolve("@babel/plugin-transform-react-jsx"), { runtime: "automatic" }], require.resolve("@babel/plugin-transform-modules-commonjs")],
      }).code, filename);
    Module._load = function (id, parent, main) {
      if (id === "react-native") return rn;
      if (id === "react-native-safe-area-context") return { useSafeAreaInsets: () => ({ bottom: 12 }) };
      if (id === "react-native-svg") return { __esModule: true, default: "Svg", Path: "Path", Stop: "Stop" };
      if (id === "../i18n/index.ts") return { t: k => uiLabels[k] };
      if (id === "./icons") return { ChatGlyph: "ChatGlyph", ComputerGlyph: "ComputerGlyph", SettingsGlyph: "SettingsGlyph" };
      if (/omp-glass|reanimated/.test(id)) throw Error("Static chrome must not import capture/animation engines");
      return oldLoad.call(this, id, parent, main);
    };
    const { TabBar } = require("../src/components/TabBar.tsx");
    const { Panel, SurfaceButton, BarBackground } = require("../src/components/Surface.tsx");
    const { StatusText } = require("../src/components/brand.tsx");
    const { palette } = require("../src/theme.ts");
    let chosen, back = 0;
    const app = () => h(React.Fragment, {},
      h(TabBar, { current: "sessions", badge: 2, onSelect: tab => chosen = tab }),
      h(Panel, { radius: 12, testID: "panel" }),
      h(BarBackground, { edge: "bottom", height: 60 }),
      h(SurfaceButton, { label: "返回", onPress: () => back++ }, h("Icon")),
      h(StatusText, { text: "正在响应 OMP", style: {} }));
    const flat = style => Object.assign({}, ...[style].flat(Infinity));
    for (scheme of ["light", "dark"]) {
      await act(async () => { tree = create(app()); });
      const c = palette(scheme);
      const bar = tree.root.findByProps({ accessibilityRole: "tablist" });
      assert.equal(flat(bar.props.style).backgroundColor, c.group);
      assert.match(flat(bar.props.style).backgroundColor, /^#[0-9a-f]{6}$/i, "bar is opaque");
      assert.equal(flat(tree.root.findAllByType(Panel).find(node => node.props.testID === "panel").findByType("View").props.style).backgroundColor, c.group);
      const edge = tree.root.findByType(BarBackground).findByType("View");
      assert.equal(flat(edge.props.style).backgroundColor, c.bg);
      assert.equal(flat(edge.props.style).height, 60, "solid strip is not taller than its measured bar");
      const tabs = tree.root.findAllByType("Pressable").filter(node => node.props.accessibilityRole === "tab");
      assert.deepEqual(tabs.map(node => node.props.accessibilityLabel), ["会话", "电脑", "设置"]);
      assert.equal(tabs[0].props.accessibilityState.selected, true);
      await act(async () => tabs[1].props.onPress());
      assert.equal(chosen, "computers");
      await act(async () => tree.root.findAllByType("Pressable").find(node => node.props.accessibilityLabel === "返回").props.onPress());
      const status = tree.root.findByType(StatusText);
      assert.equal(status.findAllByType("Text").length, 1, "one label, not one animated view per glyph");
      assert.deepEqual(status.findByType("Text").children, ["正在响应 OMP"]);
      await act(async () => tree.unmount()); tree = null;
    }
    assert.equal(back, 2);
  } finally {
    if (tree) await act(async () => tree.unmount());
    Module._load = oldLoad;
    if (oldTs) require.extensions[".ts"] = oldTs; else delete require.extensions[".ts"];
    if (oldTsx) require.extensions[".tsx"] = oldTsx; else delete require.extensions[".tsx"];
    globalThis.IS_REACT_ACT_ENVIRONMENT = beforeAct;
  }
});
