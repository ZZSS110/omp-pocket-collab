import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ActivityIndicator,
  AppState,
  KeyboardAvoidingView,
  Platform,
  FlatList,
  type ListRenderItem,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { randomUUID } from "expo-crypto";
import {
  createCooperativeClient,
  LiveError,
  ordinaryText,
  type LiveLease,
  type LiveSession,
  type LiveSnapshot,
} from "../cooperative.ts";
import { createLivePoller, reconcileFeed, type FeedMessage } from "../cooperativeFeed.ts";
import { Markdown } from "../components/Markdown";
import {
  Button,
  Group,
  Header,
  Row,
  SectionHeader,
  StatusDot,
} from "../components/ui";
import { t } from "../i18n/index.ts";
import { useLanguage } from "../i18n/native.ts";
import { useColors } from "../theme";
import type { Machine } from "../types";

type Directory = {
  kind: "loading" | "ready" | "unsupported" | "unpaired" | "offline";
  rows: LiveSession[];
};
const EMPTY_DIRECTORY: Directory = { kind: "loading", rows: [] };
function sameRows(a: LiveSession[], b: LiveSession[]) {
  return a === b || (a.length === b.length && a.every((x, i) => {
    const y = b[i]!;
    return x.instanceId === y.instanceId && x.generation === y.generation &&
      x.sessionId === y.sessionId && x.title === y.title && x.busy === y.busy &&
      x.attached === y.attached && x.canSend === y.canSend;
  }));
}
function useClient(machine: Machine) {
  // Probe timestamps update the Machine object even though the authenticated endpoint is unchanged.
  return useMemo(
    () => createCooperativeClient(machine),
    [
      machine.id,
      machine.url,
      machine.token,
      machine.relay?.serverUrl,
      machine.relay?.hostDeviceId,
      machine.relay?.account,
    ],
  );
}
export function useLiveDirectory(machine: Machine, active: boolean) {
  const client = useClient(machine);
  const [n, setN] = useState(0),
    [directory, save] = useState(() => ({ client, dir: EMPTY_DIRECTORY }));
  const dir = directory.client === client ? directory.dir : EMPTY_DIRECTORY;
  const retry = useCallback(() => setN((i) => i + 1), []);
  useEffect(() => {
    if (!active) return;
    let gone = false,
      enabled = false,
      checking = false,
      timer: ReturnType<typeof setTimeout> | undefined;
    function publish(kind: Directory["kind"], rows?: LiveSession[]) {
      if (gone) return;
      save(current => {
        const previous = current.client === client ? current.dir : EMPTY_DIRECTORY;
        const keep = rows === undefined || sameRows(previous.rows, rows);
        if (current.client === client && previous.kind === kind && keep) return current;
        return { client, dir: { kind, rows: keep ? previous.rows : rows! } };
      });
    }
    async function update() {
      if (gone || checking || AppState.currentState === "background") return;
      checking = true;
      try {
        if (!machine.relay) {
          publish("unpaired", []);
          return;
        }
        if (!enabled && !(await client.supported())) {
          publish("unsupported", []);
          return;
        }
        enabled = true;
        const rows = await client.list();
        publish("ready", rows);
      } catch {
        publish("offline");
      } finally {
        checking = false;
        if (!gone) timer = setTimeout(() => void update(), 6500);
      }
    }
    void update();
    const sub = AppState.addEventListener("change", (state) => {
      if (timer) clearTimeout(timer);
      if (state === "active") void update();
    });
    return () => {
      gone = true;
      if (timer) clearTimeout(timer);
      sub.remove();
    };
  }, [active, client, n]);
  return { dir, retry };
}
export function LiveDirectory({
  dir,
  retry,
  open,
}: {
  dir: Directory;
  retry: () => void;
  open: (s: LiveSession) => void;
}): ReactNode {
  useLanguage();
  const c = useColors();
  let body: ReactNode;
  if (dir.kind === "ready" && dir.rows.length)
    body = dir.rows.map((s, i) => (
      <Row
        key={s.instanceId + ":" + s.generation}
        title={s.title || t("coop.untitled")}
        detail={
          s.busy
            ? t("coop.busy")
            : s.canSend === false
              ? t("coop.readonly")
              : t("coop.joinHint")
        }
        leading={
          <StatusDot size={8} color={s.busy ? c.sysOrange : c.sysGreen} />
        }
        last={i === dir.rows.length - 1}
        onPress={() => open(s)}
        accessibilityLabel={t("coop.joinNamed", {
          name: s.title || t("coop.untitled"),
        })}
      />
    ));
  else {
    const key =
      dir.kind === "unsupported"
        ? "coop.unsupported"
        : dir.kind === "unpaired"
          ? "coop.unpaired"
          : dir.kind === "offline"
            ? "coop.offline"
            : dir.kind === "loading"
              ? "coop.discovering"
              : "coop.empty";
    body = (
      <Row
        title={t(key)}
        detail={dir.kind === "ready" ? t("coop.publishHint") : undefined}
        last
        onPress={
          dir.kind === "offline" || dir.kind === "unsupported"
            ? retry
            : undefined
        }
        chevron={false}
      />
    );
  }
  return (
    <View style={styles.directory}>
      <SectionHeader
        title={t("coop.title")}
        meta={dir.kind === "ready" ? String(dir.rows.length) : undefined}
      />
      <Group>{body}</Group>
    </View>
  );
}
type RoomSnapshot = Omit<LiveSnapshot, "messages"> & { messages: readonly FeedMessage[] };
const NO_MESSAGES: readonly FeedMessage[] = [];
const keepReadingPosition = { minIndexForVisible: 0, autoscrollToTopThreshold: 64 };

const MessageBubble = memo(function MessageBubble({ message }: { message: FeedMessage }): ReactNode {
  const c = useColors();
  useLanguage();
  const user = message.role === "user";
  return (
    <View style={[styles.msg, user && styles.user, { backgroundColor: user ? c.userBubble : c.group }]}>
      <Text style={[styles.speaker, { color: user ? c.fgOnUser : c.tint }]}>{user ? t("coop.you") : message.partial ? t("coop.writing") : "OMP"}</Text>
      {/* A growing response is cheap selectable text; parse rich Markdown once it settles. */}
      {user || message.partial ? <Text selectable style={[styles.body, { color: user ? c.fgOnUser : c.fg }]}>{message.text}</Text> : <Markdown text={message.text} />}
    </View>
  );
});
const renderMessage: ListRenderItem<FeedMessage> = ({ item }) => <MessageBubble message={item} />;
const keyOfMessage = (item: FeedMessage) => item.key;
const itemGap = () => <View style={styles.itemGap} />;

/** Latest message is at native offset zero. No scroll-to-end passes or Markdown repaint on each keystroke. */
const LiveFeed = memo(function LiveFeed({ messages, joining, online }: {
  messages: readonly FeedMessage[]; joining: boolean; online: boolean;
}): ReactNode {
  const c = useColors();
  useLanguage();
  const newestFirst = useMemo(() => [...messages].reverse(), [messages]);
  if (!newestFirst.length) return <View style={[styles.feed, styles.pad]}>
    {joining ? <ActivityIndicator color={c.tint} /> : online ? <Text style={{ color: c.fgFaint }}>{t("coop.noMessages")}</Text> : null}
  </View>;
  return <FlatList inverted data={newestFirst} renderItem={renderMessage} keyExtractor={keyOfMessage}
    style={styles.feed} contentContainerStyle={styles.pad} ItemSeparatorComponent={itemGap}
    initialNumToRender={6} maxToRenderPerBatch={6} windowSize={5}
    scrollsChildToFocus={false} maintainVisibleContentPosition={keepReadingPosition}
    keyboardShouldPersistTaps="handled" />;
});

type RoomPhase = "joining" | "online" | "lost" | "gone" | "denied" | "paused";
type SendReceipt = "accepted" | "queued" | "unknown" | "invalid" | "busy" | "failed" | null;

const RoomComposer = memo(function RoomComposer({ phase, canSend, busy, sending, receipt, access, send, leave, rejoin, asViewer }: {
  phase: RoomPhase; canSend: boolean; busy: boolean; sending: boolean;
  receipt: SendReceipt; access: "view" | "prompt"; send: (text: string) => Promise<boolean>;
  leave: () => void; rejoin: () => void; asViewer: () => void;
}): ReactNode {
  useLanguage();
  const c = useColors(), [draft, setDraft] = useState("");
  async function sendDraft() {
    const text = draft.trim();
    if (await send(text)) setDraft(current => current.trim() === text ? "" : current);
  }
  return (
      <View style={styles.compose}>
        {receipt ? (
          <Text accessibilityLiveRegion="polite" style={{ color: c.fgMuted }}>
            {t(`coop.${receipt}` as const)}
          </Text>
        ) : null}
        {phase === "online" ? (
          <>
            <TextInput
              placeholder={
                canSend ? t("coop.hint") : t("coop.readonly")
              }
              placeholderTextColor={c.fgFaint}
              style={[styles.input, { color: c.fg, backgroundColor: c.search }]}
              value={draft}
              multiline
              maxLength={4000}
              editable={!!canSend}
              autoComplete="off"
              importantForAutofill="no"
              onChangeText={setDraft}
            />
            <Button
              label={busy ? t("coop.busy") : t("coop.send")}
              onPress={() => void sendDraft()}
              disabled={!canSend || busy || sending || !draft.trim()}
              busy={sending}
            />
          </>
        ) : phase !== "joining" && phase !== "gone" ? (
          <Button
            label={t("coop.rejoin")}
            onPress={rejoin}
          />
        ) : null}
        {phase === "denied" && access === "prompt" ? (
          <Button
            label={t("coop.asViewer")}
            kind="plain"
            onPress={asViewer}
          />
        ) : null}
        <Button label={t("coop.leave")} onPress={leave} kind="plain" />
      </View>
  );
});

export function CooperativeScreen({
  machine,
  session,
  onBack,
}: {
  machine: Machine;
  session: LiveSession;
  onBack: () => void;
}): ReactNode {
  useLanguage();
  const c = useColors(),
    insets = useSafeAreaInsets(),
    api = useClient(machine);
  const [access, setAccess] = useState<"prompt" | "view">(
    session.canSend === false ? "view" : "prompt",
  );
  const [attempt, again] = useState(0),
    [phase, setPhase] = useState<RoomPhase>("joining");
  const [snapshot, setSnapshot] = useState<RoomSnapshot | null>(null),
    [sending, setSending] = useState(false);
  const [receipt, setReceipt] = useState<SendReceipt>(null);
  const lease = useRef<LiveLease | null>(null),
    version = useRef(0),
    submitting = useRef(false),
    poller = useRef<ReturnType<typeof createLivePoller> | null>(null);
  const release = useCallback(() => {
    ++version.current;
    poller.current?.stop();
    poller.current = null;
    const l = lease.current;
    lease.current = null;
    submitting.current = false;
    if (l) void api.detach(l).catch(() => {}); // Expires on host even if the encrypted device channel has gone away.
  }, [api]);
  const leave = useCallback(() => { release(); onBack(); }, [release, onBack]);
  useEffect(() => {
    let done = false;
    let previous: Pick<LiveSnapshot, "revision" | "busy" | "canSend"> | undefined;
    const v = ++version.current,
      valid = () => !done && version.current === v;
    setSnapshot(null);
    setReceipt(null);
    setSending(false);
    setPhase("joining");
    const failed = (err: unknown) => {
      if (!valid()) return;
      release();
      setSnapshot(null);
      setPhase(
        err instanceof LiveError && [404, 409, 410].includes(err.status)
          ? "gone"
          : err instanceof LiveError && [401, 403].includes(err.status)
            ? "denied"
            : "lost",
      );
    };
    function receive(snap: LiveSnapshot) {
      if (!valid()) return;
      if (previous && snap.revision < previous.revision) throw new LiveError(409, "stale");
      if (previous && previous.revision === snap.revision && previous.busy === snap.busy && previous.canSend === snap.canSend) return;
      const sameMessages = previous?.revision === snap.revision;
      if (!previous) setPhase("online");
      previous = { revision: snap.revision, busy: snap.busy, canSend: snap.canSend };
      setSnapshot(s => ({ ...snap, messages: sameMessages && s ? s.messages :
        reconcileFeed(s?.messages ?? NO_MESSAGES, snap.messages) }));
    }
    async function join() {
      try {
        const l = await api.attach(session, access);
        if (!valid()) {
          void api.detach(l).catch(() => {});
          return;
        }
        lease.current = l;
        poller.current = createLivePoller(() => api.snapshot(l), receive, failed);
        poller.current.refresh();
      } catch (e) {
        failed(e);
      }
    }
    if (AppState.currentState === "background") {
      setPhase("paused");
    } else void join();
    const sub = AppState.addEventListener("change", (s) => {
      if (s !== "active" && valid()) {
        release();
        setSnapshot(null);
        setSending(false);
        setPhase("paused");
      }
    });
    return () => {
      done = true;
      sub.remove();
      release();
    };
  }, [api, session.instanceId, session.generation, access, attempt, release]);
  const canSend = snapshot?.canSend === true, busy = snapshot?.busy === true;
  const rejoin = useCallback(() => again(n => n + 1), []);
  const asViewer = useCallback(() => setAccess("view"), []);
  const send = useCallback(async (text: string) => {
    const l = lease.current,
      v = version.current;
    if (
      !l ||
      phase !== "online" ||
      !canSend ||
      busy ||
      submitting.current
    )
      return false;
    if (!ordinaryText(text)) {
      setReceipt("invalid");
      return false;
    }
    submitting.current = true;
    setSending(true);
    setReceipt(null);
    try {
      const a = await api.prompt(l, randomUUID(), text);
      if (version.current === v) {
        setReceipt(a.state);
        // A read, never a replay. If in flight, one trailing request is enough.
        poller.current?.refresh();
        return a.state !== "unknown";
      }
    } catch (e) {
      if (version.current === v)
        setReceipt(
          e instanceof LiveError && (e.reason === "busy" || e.status === 409)
            ? "busy"
            : e instanceof LiveError && (e.status === 403 || e.status === 400)
              ? "failed"
              : "unknown",
        );
    } finally {
      if (version.current === v) {
        submitting.current = false;
        setSending(false);
      }
    }
    return false;
  }, [api, phase, canSend, busy]);
  return (
    <KeyboardAvoidingView
      style={[
        styles.screen,
        {
          backgroundColor: c.bg,
          paddingTop: insets.top,
          paddingBottom: Math.max(8, insets.bottom),
        },
      ]}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <Header
        title={session.title || t("coop.untitled")}
        subtitle={machine.label || machine.name}
        onBack={leave}
      />
      <View style={styles.strip}>
        <StatusDot color={phase === "online" ? c.sysGreen : c.fgFaint} />
        <Text style={[styles.caption, { color: c.fgMuted }]}>
          {phase === "online"
            ? snapshot?.canSend
              ? t("coop.joined")
              : t("coop.readonly")
            : phase === "joining"
              ? t("coop.connecting")
              : phase === "gone"
                ? t("coop.gone")
                : phase === "denied"
                  ? t("coop.denied")
                  : phase === "paused"
                    ? t("coop.paused")
                    : t("coop.lost")}
        </Text>
      </View>
      <LiveFeed messages={snapshot?.messages ?? NO_MESSAGES} joining={phase === "joining"} online={phase === "online"} />
      <RoomComposer key={session.instanceId + ":" + session.generation}
        phase={phase} canSend={canSend} busy={busy} sending={sending} receipt={receipt} access={access}
        send={send} leave={leave} rejoin={rejoin} asViewer={asViewer} />
    </KeyboardAvoidingView>
  );
}
const styles = StyleSheet.create({
  directory: { marginVertical: 12 },
  screen: { flex: 1 },
  strip: {
    paddingHorizontal: 20,
    paddingVertical: 8,
    flexDirection: "row",
    gap: 8,
    alignItems: "center",
  },
  caption: { fontSize: 13, flexShrink: 1 },
  feed: { flex: 1 },
  pad: { paddingHorizontal: 14, paddingVertical: 10 },
  itemGap: { height: 12 },
  msg: { padding: 14, borderRadius: 16, gap: 5 },
  user: { alignSelf: "flex-end", maxWidth: "94%" },
  speaker: { fontSize: 12, fontWeight: "600" },
  body: { fontSize: 16 },
  compose: { paddingHorizontal: 14, paddingVertical: 6, gap: 6 },
  input: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 14,
    minHeight: 45,
    maxHeight: 110,
    fontSize: 16,
  },
});
