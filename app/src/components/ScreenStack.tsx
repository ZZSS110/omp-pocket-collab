import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

/** A screen displayed over the shell; changing its key starts a fresh screen. */
export interface Layer {
  key: string;
  node: ReactNode;
}

interface Props {
  base: ReactNode;
  top: Layer | null;
}

/**
 * Route changes are explicit: this container never handles a drag. The session
 * keeps horizontal touches for its code blocks and image viewer. The underlying
 * list stays mounted and laid out so that Back restores its position immediately.
 */
export function ScreenStack({ base, top }: Props): ReactNode {
  const covered = top !== null;
  return (
    <View style={styles.fill}>
      <View
        style={covered ? styles.covered : styles.fill}
        importantForAccessibility={covered ? "no-hide-descendants" : "auto"}
        accessibilityElementsHidden={covered}
        pointerEvents={covered ? "none" : "auto"}
      >
        {base}
      </View>
      {top !== null ? (
        <View key={top.key} style={StyleSheet.absoluteFill}>
          {top.node}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  covered: { flex: 1, opacity: 0 },
});
