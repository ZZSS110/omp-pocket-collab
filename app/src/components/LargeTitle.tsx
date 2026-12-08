import { type ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import Animated, {
  Extrapolation,
  interpolate,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  type SharedValue,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { SCALE, type as typeScale, useStyles, type Palette } from "../theme";
import { ACTION_SIZE, Panel } from "./Surface";
import { PressableScale } from "./ui";

/** The top bar's height under the status bar: the large title's page starts below it. */
export const BAR_HEIGHT = 44;
/** The large title fades out as it passes under the bar; the inline title fades in as it finishes. */
const LARGE_FADE: readonly [number, number] = [6, 38];
const INLINE_FADE: readonly [number, number] = [30, 48];
/** Pulled down past the top the large title grows toward 1.04, never reaching it: resistance, not a stop. */
const PULL_GROWTH = 0.04;
const PULL_HALF = 80;

/** Only the heading tracks scroll; the solid bar never measures or redraws a backdrop. */
export function usePageScroll() {
  const y = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler((event) => { y.set(event.contentOffset.y); });
  return { y, props: { onScroll, scrollEventThrottle: 16 } };
}

/** How far a large-title page's content starts below the screen's top: the status bar and the bar. */
export function usePageTop(): number {
  return useSafeAreaInsets().top + BAR_HEIGHT;
}

/** An opaque navigation bar with the collapsed page title. */
export function PageBar({
  y,
  title,
  left,
  right,
}: {
  y: SharedValue<number>;
  title: string;
  left?: ReactNode;
  right?: ReactNode;
}): ReactNode {
  const styles = useStyles(createStyles);
  const insets = useSafeAreaInsets();
  const inline = useAnimatedStyle(() => ({ opacity: interpolate(y.get(), INLINE_FADE, [0, 1], Extrapolation.CLAMP) }));
  return (
    <View pointerEvents="box-none" style={[styles.bar, { height: insets.top + BAR_HEIGHT, paddingTop: insets.top }]}>
      <View style={styles.side}>{left === undefined ? null : <Panel radius={ACTION_SIZE / 2}><View style={styles.actions}>{left}</View></Panel>}</View>
      {/* The large title is the heading; this copy is only its collapsed form. */}
      <Animated.Text
        style={[styles.inline, inline]}
        numberOfLines={1}
        maxFontSizeMultiplier={SCALE.ui}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        {title}
      </Animated.Text>
      <View style={[styles.side, styles.sideEnd]}>
        {right === undefined ? null : <Panel radius={ACTION_SIZE / 2}><View style={styles.actions}>{right}</View></Panel>}
      </View>
    </View>
  );
}

/**
 * A page's large title, first in its scroll content: it scrolls up under the
 * bar and fades as it goes. Pulled down past the top (where the platform
 * reports overscroll) it grows a little from its left edge, with resistance;
 * under reduced motion it only tracks the scroll, without growing.
 */
export function LargeTitle({
  y,
  title,
  accessory,
  children,
  onPress,
  accessibilityLabel,
}: {
  y: SharedValue<number>;
  title: string;
  /** Beside the title: the computer switcher's chevron. */
  accessory?: ReactNode;
  /** Under the title: a status line. */
  children?: ReactNode;
  onPress?: () => void;
  accessibilityLabel?: string;
}): ReactNode {
  const styles = useStyles(createStyles);
  const reduced = useReducedMotion();
  const collapse = useAnimatedStyle(() => {
    const at = y.get();
    const pull = Math.max(0, -at);
    const scale = reduced ? 1 : 1 + (PULL_GROWTH * pull) / (pull + PULL_HALF);
    return { opacity: interpolate(at, LARGE_FADE, [1, 0], Extrapolation.CLAMP), transform: [{ scale }] };
  });
  const row = (
    <View style={styles.row}>
      <Text style={styles.large} numberOfLines={1} maxFontSizeMultiplier={SCALE.heading} accessibilityRole="header">
        {title}
      </Text>
      {accessory}
    </View>
  );
  return (
    <Animated.View style={[styles.block, collapse]}>
      {onPress !== undefined ? (
        <PressableScale onPress={onPress} scale={0.985} style={styles.press} accessibilityRole="button" accessibilityLabel={accessibilityLabel}>
          {row}
          {children}
        </PressableScale>
      ) : (
        <>
          {row}
          {children}
        </>
      )}
    </Animated.View>
  );
}

function createStyles(c: Palette) {
  return {
    bar: { backgroundColor: c.bg, borderBottomColor: c.separator, borderBottomWidth: StyleSheet.hairlineWidth, position: "absolute", top: 0, left: 0, right: 0, flexDirection: "row", alignItems: "center" },
    // Equal sides keep the inline title centred on the screen whatever the actions.
    side: { width: 100, flexDirection: "row", alignItems: "center", paddingHorizontal: 12 },
    sideEnd: { justifyContent: "flex-end" },
    actions: { flexDirection: "row", alignItems: "center", height: ACTION_SIZE },
    inline: { flex: 1, ...typeScale.inlineTitle, color: c.fg, textAlign: "center" },
    block: { alignSelf: "flex-start", maxWidth: "100%", paddingHorizontal: 20, paddingTop: 2, paddingBottom: 14, transformOrigin: "left center" },
    press: { alignSelf: "flex-start", maxWidth: "100%" },
    row: { flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "100%" },
    large: { flexShrink: 1, ...typeScale.largeTitle, color: c.fg },
  } as const;
}
