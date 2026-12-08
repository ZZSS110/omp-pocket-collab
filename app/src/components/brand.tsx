import { createContext, useContext, type ReactNode } from "react";
import { ActivityIndicator, StyleSheet, Text, View, type TextStyle } from "react-native";
import Svg, { Path, Stop } from "react-native-svg";
import { MONO, SANS, radius, useColors, useStyles, type Palette } from "../theme";

export function stops(c: Palette) {
  return [
    <Stop key="a" offset="0" stopColor={c.accentA} />,
    <Stop key="v" offset="0.5" stopColor={c.accentV} />,
    <Stop key="b" offset="1" stopColor={c.accentB} />,
  ];
}

/** OMP's π, as omp.sh draws it in a 64-unit box. */
export const PI_PATH = "M10 14h44v9H43v33h-9V23h-9v22h-9V23H10z";


const MotionOn = createContext(true);
export function MotionScope({ on, children }: { on: boolean; children: ReactNode }): ReactNode {
  return <MotionOn.Provider value={on}>{children}</MotionOn.Provider>;
}

export function BrandMark({ size = 22, color }: { size?: number; color?: string }): ReactNode {
  const c = useColors();
  return <Svg width={size} height={size} viewBox="8 12 48 46"><Path d={PI_PATH} fill={color ?? c.tint} /></Svg>;
}

/** `[mark] omp / {app}`: the brand line of a root screen. */
export function Wordmark({ app }: { app?: string }): ReactNode {
  const styles = useStyles(createStyles);
  return (
    <View style={styles.wordmark} accessible accessibilityRole="header" accessibilityLabel={app ?? "omp"}>
      <BrandMark size={24} />
      <Text style={styles.wordmarkText}>omp</Text>
      {app !== undefined ? (
        <>
          <Text style={styles.wordmarkSlash}>/</Text>
          <Text style={styles.wordmarkApp} numberOfLines={1}>
            {app}
          </Text>
        </>
      ) : null}
    </View>
  );
}


export function LiveDot({ color, size = 8 }: { color: string; size?: number }): ReactNode {
  return <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color }} />;
}

export function AccentDot({ size = 8 }: { size?: number }): ReactNode {
  const c = useColors();
  return <LiveDot color={c.tint} size={size} />;
}

export function RunningMark({ label, style }: { label: string; style: TextStyle }): ReactNode {
  const c = useColors();
  return <View style={{ flexDirection: "row", gap: 5, alignItems: "center" }} accessible accessibilityLabel={label}>
    <LiveDot size={7} color={c.tint} /><Text style={[style, { color: c.tint }]} numberOfLines={1}>{label}</Text>
  </View>;
}

/** An actual pending action has native progress feedback; decorative marks have no clocks. */
export function Spinner({ size = 10, color }: { size?: number; color?: string }): ReactNode {
  const c = useColors();
  const visible = useContext(MotionOn);
  return visible ? <ActivityIndicator size={size} color={color ?? c.tint} /> : <View style={{ width: size, height: size }} />;
}

export function IconTile({ size = 56, children }: { size?: number; children: ReactNode }): ReactNode {
  const c = useColors();
  return <View style={{ width: size, height: size, borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.separator, backgroundColor: c.group, alignItems: "center", justifyContent: "center" }}>{children}</View>;
}

export function StatusText({ text, style, maxFontSizeMultiplier }: {
  text: string; style: TextStyle; maxFontSizeMultiplier?: number;
}): ReactNode {
  return <Text style={style} maxFontSizeMultiplier={maxFontSizeMultiplier} numberOfLines={1}>{text}</Text>;
}
function createStyles(c: Palette) {
  return {
    wordmark: { flexDirection: "row", alignItems: "center", gap: 10, minWidth: 0 },
    wordmarkText: { fontFamily: SANS, fontSize: 26, lineHeight: 32, fontWeight: "600", letterSpacing: -0.8, color: c.fg },
    wordmarkSlash: { fontFamily: SANS, fontSize: 22, lineHeight: 32, fontWeight: "400", color: c.fgGhost },
    wordmarkApp: { flexShrink: 1, fontFamily: MONO, fontSize: 13, lineHeight: 32, fontWeight: "400", color: c.fgFaint },
  } as const;
}
