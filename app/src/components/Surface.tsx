import type { ReactNode } from "react";
import { Pressable, StyleSheet, View, type StyleProp, type ViewProps, type ViewStyle } from "react-native";
import { useColors } from "../theme";

/** Flat, opaque chrome. No backdrop capture, offscreen layer or layout measurement. */
export function Panel({ radius, style, ...props }: ViewProps & { radius: number }): ReactNode {
  const c = useColors();
  return <View {...props} style={[{ backgroundColor: c.group, borderColor: c.separator, borderWidth: StyleSheet.hairlineWidth, borderRadius: radius }, style]} />;
}

export function SurfaceAction({ onPress, onLongPress, disabled, label, selected, style, children }: {
  onPress: () => void;
  onLongPress?: () => void;
  disabled?: boolean;
  label?: string;
  selected?: boolean;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}): ReactNode {
  return (
    <Pressable onPress={onPress} onLongPress={onLongPress} disabled={disabled} hitSlop={6}
      accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled, selected }}
      style={({ pressed }) => [style, (disabled || pressed) && styles.dim]}>
      {children}
    </Pressable>
  );
}

export const ACTION_SIZE = 44;

export function SurfaceButton({ onPress, disabled, label, size = ACTION_SIZE, style, children }: {
  onPress: () => void;
  disabled?: boolean;
  label: string;
  size?: number;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}): ReactNode {
  return (
    <SurfaceAction onPress={onPress} disabled={disabled} label={label} style={style}>
      <Panel radius={12} style={[styles.center, { width: size, height: size }]}>{children}</Panel>
    </SurfaceAction>
  );
}

export function BarBackground({ edge, height }: { edge: "top" | "bottom"; height: number }): ReactNode {
  const c = useColors();
  return <View pointerEvents="none" style={[styles.edge, edge === "top" ? styles.top : styles.bottom, { height, backgroundColor: c.bg, borderColor: c.separator }]} />;
}

const styles = StyleSheet.create({
  edge: { position: "absolute", left: 0, right: 0 },
  top: { top: 0, borderBottomWidth: StyleSheet.hairlineWidth },
  bottom: { bottom: 0, borderTopWidth: StyleSheet.hairlineWidth },
  center: { alignItems: "center", justifyContent: "center" },
  dim: { opacity: 0.65 },
});
