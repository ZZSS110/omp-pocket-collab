// Mount the real fork screens and React state, substituting only native host primitives and an encrypted-transport fixture.
// Process-local, no emulator, no stored credentials, no remote service or model. React test renderer is dev-only.
const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const babel = require("@babel/core");
const React = require("react"),
  { act, create } = require("react-test-renderer");
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { createElement: h } = React;
const old = Module._load,
  oldTs = require.extensions[".ts"],
  oldTsx = require.extensions[".tsx"];
const hooks = new Set();
let markdownRenders = 0, headerRenders = 0;
const state = {
  currentState: "active",
  addEventListener: (_, cb) => {
    hooks.add(cb);
    return { remove: () => hooks.delete(cb) };
  },
};
const rn = {
  AppState: state,
  Platform: { OS: "android" },
  StyleSheet: { create: (s) => s },
  ActivityIndicator: "Indicator",
  // Simulate the initial native window; offscreen rows must not be mounted by the screen.
  FlatList: ({ data, renderItem, initialNumToRender, keyExtractor, ...props }) =>
    h("Window", { ...props, data, initialNumToRender }, ...data.slice(0, initialNumToRender)
      .map((item, index) => h(React.Fragment, { key: keyExtractor(item) }, renderItem({ item, index })))),

  Text: "Text",
  TextInput: "TextInput",
  View: "View",
  KeyboardAvoidingView: "KeyboardAvoidingView",
};
const ui = Object.fromEntries(
  ["Button", "Group", "Header", "Row", "SectionHeader", "StatusDot"].map(
    (x) => [x, x],
  ),
);
ui.Header = props => { headerRenders++; return h("Header", props); };
const stableColors = new Proxy({}, { get: () => "#000000" });
function transform(m, filename) {
  const text = babel.transformSync(fs.readFileSync(filename, "utf8"), {
    filename,
    configFile: false,
    babelrc: false,
    presets: [require.resolve("@babel/preset-typescript")],
    plugins: [
      [
        require.resolve("@babel/plugin-transform-react-jsx"),
        { runtime: "automatic" },
      ],
      require.resolve("@babel/plugin-transform-modules-commonjs"),
    ],
  });
  m._compile(text.code, filename);
}
async function settle(fn) {
  await act(async () => {
    await fn();
    await new Promise((r) => setImmediate(r));
  });
}
function cButton(root, key) {
  return root.findAllByType("Button").find((n) => n.props.label === key);
}
const instance = "a".repeat(32),
  grant = "c".repeat(64);
const machine = {
  id: "a",
  url: "no-network",
  name: "Research Linux",
  token: "",
  relay: { serverUrl: "https://fixture.invalid", hostDeviceId: "lab" },
};
const row = {
  instanceId: instance,
  generation: 2,
  sessionId: "existing",
  title: "Terminal already open",
  busy: false,
  attached: false,
  canSend: true,
};
test("real Home live-row / CooperativeScreen hooks: native join, send, uncertain response, background and leave without takeover", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const tick = ms => settle(() => t.mock.timers.tick(ms));
  const paths = [],
    received = [],
    snapTexts = [...Array.from({ length: 23 }, (_, i) => "history " + i), "from the desktop"];
  let accepted = true,
    proposal,
    view = false, busy = false, tailPartial = false, edits = 0, gate = null;
  const published = [];
  let tree;
  try {
    require.extensions[".ts"] = require.extensions[".tsx"] = transform;
    Module._load = function (id, parent, isMain) {
      if (id === "react-native") return rn;
      if (id === "react-native-safe-area-context")
        return {
          useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
        };
      if (id === "expo-crypto")
        return { randomUUID: require("node:crypto").randomUUID };
      if (id === "../components/Markdown") return { Markdown: (props) => { markdownRenders++; return h("Markdown", props); } };
      if (id === "../components/ui") return ui;
      if (id === "../i18n/index.ts") return { t: (key) => key };
      if (id === "../i18n/native.ts") return { useLanguage: () => "en" };
      if (id === "../theme") return { useColors: () => stableColors };
      return old.call(this, id, parent, isMain);
    };
    const { installRelayTransport } = require("../src/link.ts");
    installRelayTransport({
      async fetch(_, p, init) {
        paths.push(p);
        let data;
        if (p === "/collab/live") data = { version: 1, sessions: [row] };
        else if (p === "/hello") data = { features: ["cooperative-live-v1"] };
        else if (p.endsWith("/attach")) {
          view = JSON.parse(init.body).access === "view";
          data = {
            version: 1,
            instanceId: instance,
            generation: 2,
            grant,
            canSend: !view,
          };
        } else {
          assert.equal(init.headers["X-OMP-Collab-Grant"], grant);
          assert(!p.includes(grant));
          if (p.includes("/snapshot?")) {
            data = {
              version: 1,
              instanceId: instance,
              generation: 2,
              revision: snapTexts.length + edits,
              canSend: !view,
              busy,
              messages: snapTexts.map((text, i) => ({ role: "assistant", text, partial: i === snapTexts.length - 1 && tailPartial })),
            };
            const hold = gate; gate = null;
            if (hold) await hold;
          } else if (p.endsWith("/prompt")) {
            const msg = JSON.parse(init.body);
            received.push(msg);
            if (accepted) snapTexts.push(msg.text);
            data = {
              version: 1,
              id: msg.id,
              state: accepted ? "accepted" : "unknown",
            };
          } else if (p.endsWith("/detach")) data = { ok: true };
          else throw Error("Not a cooperative route");
        }
        return {
          ok: true,
          status: 200,
          json: async () => data,
          text: async () => JSON.stringify(data),
        };
      },
    });
    const {
      LiveDirectory,
      CooperativeScreen,
      useLiveDirectory,
    } = require("../src/screens/CooperativeScreen.tsx");
    function Root() {
      const [r, select] = React.useState(null);
      const { dir, retry } = useLiveDirectory(machine, !r);
      React.useEffect(() => { if (dir.kind === "ready") published.push(dir.rows); }, [dir]);
      return r
        ? h(CooperativeScreen, {
            machine,
            session: r,
            onBack: () => select(null),
          })
        : h(LiveDirectory, {
            dir,
            retry,
            open: (s) => {
              proposal = s;
              select(s);
            },
          });
    }
    await settle(() => {
      tree = create(h(Root));
    });
    await tick(6500); // same discovery result, no rerun of the host screen's dependent sort/group effects
    assert.equal(paths.filter(p => p === "/collab/live").length, 2);
    assert.equal(published.length, 1);
    const entry = tree.root
      .findAllByType("Row")
      .find((n) => n.props.title === row.title);
    assert(entry);
    await settle(() => entry.props.onPress());
    assert.equal(proposal.sessionId, "existing");
    assert(
      tree.root
        .findAllByType("Markdown")
        .some((n) => n.props.text === "from the desktop"),
    );
    const window = tree.root.findByType("Window");
    assert.equal(window.props.inverted, true);
    assert.equal(window.props.data[0].text, "from the desktop");
    assert.equal(window.props.data.length, 24);
    assert.equal(tree.root.findAllByType("Markdown").length, window.props.initialNumToRender);
    const draft = () => tree.root.findByType("TextInput");
    const beforeTyping = markdownRenders, beforeHeader = headerRenders;
    for (const text of ["p", "phone", "phone → same OMP"])
      await settle(() => draft().props.onChangeText(text));
    assert.equal(headerRenders, beforeHeader, "keystrokes stay in the composer, not the room heading");
    assert.equal(markdownRenders, beforeTyping, "typing must not rerender the transcript");
    await settle(() => cButton(tree.root, "coop.send").props.onPress());
    assert.equal(received.length, 1);
    assert.equal(received[0].text, "phone → same OMP");
    assert.equal(draft().props.value, "");
    assert.equal(tree.root.findByType("Window").props.data[0].text, received[0].text, "accepted send updated without advancing poll clock");

    // Three snapshots of a growing reply: zero rich Markdown builds until it commits.
    const oldKey = tree.root.findByType("Window").props.data[0].key;
    busy = true; tailPartial = true; snapTexts.push("**stream");
    const beforePartial = markdownRenders;
    await tick(1100);
    const streamKey = tree.root.findByType("Window").props.data[0].key;
    for (const piece of ["ed", " reply**"]) {
      snapTexts[snapTexts.length - 1] += piece; edits++;
      await tick(450);
      const props = tree.root.findByType("Window").props;
      assert.equal(props.data[0].key, streamKey);
      assert.equal(props.data[1].key, oldKey);
      assert.deepEqual(props.maintainVisibleContentPosition, { minIndexForVisible: 0, autoscrollToTopThreshold: 64 });
      assert(tree.root.findAllByType("Text").some(n => n.props.selectable && n.props.children === snapTexts.at(-1)));
    }
    assert.equal(markdownRenders, beforePartial);
    busy = false; tailPartial = false; edits++;
    await tick(450);
    assert.equal(markdownRenders, beforePartial + 1);
    assert(tree.root.findAllByType("Markdown").some(n => n.props.text === snapTexts.at(-1)));
    accepted = false;
    await settle(() => draft().props.onChangeText("ambiguous"));
    let finishOld;
    gate = new Promise(r => { finishOld = r; }); // next receipt-triggered read is in flight across background/rejoin
    await settle(() => cButton(tree.root, "coop.send").props.onPress());
    assert.equal(received.length, 2);
    assert.equal(draft().props.value, "ambiguous");
    await settle(() => {
      state.currentState = "background";
      for (const cb of hooks) cb("background");
    });
    assert(
      !tree.root
        .findAllByType("Button")
        .some((n) => n.props.label === "coop.send"),
    );
    await settle(() => {
      state.currentState = "active";
      for (const cb of hooks) cb("active");
    });
    assert.equal(paths.filter((p) => p.endsWith("/attach")).length, 1); // nothing is replayed, not even a join
    snapTexts.push("new grant content");
    await settle(() => cButton(tree.root, "coop.rejoin").props.onPress());
    await settle(() => finishOld());
    assert.equal(tree.root.findByType("Window").props.data[0].text, "new grant content", "late old read cannot overwrite the new lease");
    const nReads = paths.filter(p => p.includes("/snapshot?")).length;
    await tick(1100);
    assert.equal(paths.filter(p => p.includes("/snapshot?")).length, nReads + 1, "only the new lease kept a timer");
    await settle(() => cButton(tree.root, "coop.leave").props.onPress());
    assert.equal(paths.filter((p) => p.endsWith("/detach")).length, 2);
    assert.equal(received.length, 2);
    assert(
      !paths.some(
        (p) =>
          p.startsWith("/sessions") ||
          p.includes("takeover") ||
          p.includes("/ws"),
      ),
    );
    assert(
      tree.root.findAllByType("Row").some((n) => n.props.title === row.title),
    ); // back at live list
  } finally {
    if (tree) await settle(() => tree.unmount());
    state.currentState = "active";
    Module._load = old;
    if (oldTs) require.extensions[".ts"] = oldTs;
    else delete require.extensions[".ts"];
    if (oldTsx) require.extensions[".tsx"] = oldTsx;
    else delete require.extensions[".tsx"];
  }
});
