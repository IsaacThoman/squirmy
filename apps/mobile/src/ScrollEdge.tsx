import { StyleSheet, View } from 'react-native';
import type { SharedValue } from 'react-native-reanimated';
import { EdgeFade } from './edgeFade';

export type ScrollEdgeProps = {
  /** Fully on down to here, usually the status bar's height. */
  solid: number;
  /** Then fading out over this much. */
  fade: number;
  /** Keep the iOS blur clear until scrolling brings content up behind it. */
  scrollOffset?: SharedValue<number>;
  /** Space from the status bar to the scroll content when at rest. */
  contentGap?: number;
  /**
   * The page's colour under the edge, when it is not the app's background: an album's backdrop at the top.
   * Only the fades take it (Reduce Transparency, a pinned header's edge); the status bar's blur is the same on every page.
   */
  color?: string;
};

/** A soft top edge for content scrolling under the status bar. Without the blur, a fade of the page colour. */
export function ScrollEdge({ solid, fade, color }: ScrollEdgeProps) {
  return <View pointerEvents="none" style={[styles.edge, { height: solid + fade }]}><EdgeFade solid={solid} fade={fade} color={color} /></View>;
}

const styles = StyleSheet.create({ edge: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 1 } });
