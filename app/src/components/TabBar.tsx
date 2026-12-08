import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { t } from "../i18n/index.ts";
import { SANS, useColors, useStyles, type Palette } from "../theme";
import { ChatGlyph, ComputerGlyph, SettingsGlyph } from "./icons";

export type Tab = "sessions" | "computers" | "settings";
export const TAB_ORDER: readonly Tab[] = ["sessions", "computers", "settings"];
export const TAB_BAR_HEIGHT = 62;

const TABS: readonly { tab: Tab; label: () => string; icon: (color: string, on: boolean) => ReactNode }[] = [
  { tab: "sessions", label: () => t("home.tab.sessions"), icon: (color, on) => <ChatGlyph size={22} color={color} filled={on} /> },
  { tab: "computers", label: () => t("home.tab.computers"), icon: (color, on) => <ComputerGlyph size={22} color={color} filled={on} /> },
  { tab: "settings", label: () => t("common.settings"), icon: (color, on) => <SettingsGlyph size={22} color={color} filled={on} /> },
];

/** Three labeled touch targets on an opaque surface. No lens or continuously sampled page behind the bar. */
export function TabBar({ current, badge, onSelect }: {
  current: Tab; badge: number; onSelect: (tab: Tab) => void;
}): ReactNode {
  const styles = useStyles(createStyles);
  const c = useColors();
  const inset = useSafeAreaInsets().bottom;
  return (
    <View style={[styles.bar, { paddingBottom: inset }]} accessibilityRole="tablist">
      {TABS.map(({ tab, label, icon }) => {
        const selected = current === tab;
        const title = label();
        const color = selected ? c.tint : c.fgMuted;
        return (
          <Pressable key={tab} onPress={() => onSelect(tab)} style={({ pressed }) => [styles.tab, pressed && styles.pressed]}
            accessibilityRole="tab" accessibilityLabel={title} accessibilityState={{ selected }}>
            <View style={styles.icon}>
              {icon(color, selected)}
              {tab === "sessions" && badge > 0 ? (
                <View style={styles.badge}><Text style={styles.badgeText}>{badge > 99 ? "99+" : badge}</Text></View>
              ) : null}
            </View>
            <Text style={[styles.label, { color, fontWeight: selected ? "600" : "400" }]} numberOfLines={1} maxFontSizeMultiplier={1.2}>{title}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function createStyles(c: Palette) {
  return {
    bar: { position: "absolute", left: 0, right: 0, bottom: 0, flexDirection: "row", backgroundColor: c.group,
      borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.separator },
    tab: { flex: 1, minHeight: TAB_BAR_HEIGHT, alignItems: "center", justifyContent: "center", gap: 3 },
    pressed: { backgroundColor: c.selected },
    icon: { width: 30, height: 25, alignItems: "center", justifyContent: "center" },
    label: { fontFamily: SANS, fontSize: 12, lineHeight: 16 },
    badge: { position: "absolute", left: 19, top: -3, minWidth: 15, height: 15, paddingHorizontal: 3, borderRadius: 8,
      alignItems: "center", justifyContent: "center", backgroundColor: c.badge },
    badgeText: { fontFamily: SANS, color: "#fff", fontSize: 9, lineHeight: 12, fontWeight: "600" },
  } as const;
}
