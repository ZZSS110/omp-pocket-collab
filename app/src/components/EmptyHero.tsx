import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { MONO, SANS, useColors, useStyles, type Palette } from "../theme";
import { t } from "../i18n/index.ts";
import { BrandMark } from "./brand";

/** A still, compact landing state; the composer is immediately usable. */
export function EmptyHero({ cwd, waiting }: { cwd: string; waiting: boolean }): ReactNode {
  const c = useColors();
  const styles = useStyles(createStyles);
  return (
    <View style={styles.root} pointerEvents="none">
      <View style={styles.mark}><BrandMark size={32} color={waiting ? c.fgFaint : c.tint} /></View>
      <Text style={styles.title}>{t("chat.emptyPrompt")}</Text>
      <Text style={styles.cwd} numberOfLines={1} ellipsizeMode="middle">{cwd}</Text>
    </View>
  );
}
function createStyles(c: Palette) {
  return {
    root: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center", paddingHorizontal: 32 },
    mark: { width: 60, height: 60, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: c.group, borderColor: c.separator, borderWidth: StyleSheet.hairlineWidth },
    title: { marginTop: 16, fontFamily: SANS, fontSize: 23, lineHeight: 30, fontWeight: "600", color: c.fg, textAlign: "center" },
    cwd: { marginTop: 6, fontFamily: MONO, fontSize: 12, lineHeight: 17, color: c.fgFaint, textAlign: "center" },
  } as const;
}
