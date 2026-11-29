import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { TabBarEdge } from './TabBarEdge';

const EdgeColorContext = createContext<(color: string | null) => void>(() => {});

/**
 * One page of a tab with the soft edge under the tab bar and the mini-player drawn over its
 * bottom (`TabBarEdge`). The edge is the page's own, inside the screen the stack moves, so it
 * pushes, zooms and goes back with its page; one edge for the whole tab changed colour on its
 * own clock, out of step with the pages moving under it. A page whose background is not the
 * app's says its colour with `useClaimEdgeColor`, such as an album page its backdrop's.
 */
export function PageWithEdge({ height, children }: { height: number; children: ReactNode }) {
  const [color, setColor] = useState<string | null>(null);
  return <EdgeColorContext.Provider value={setColor}>
    <View style={styles.page}>
      {/* First, so the native stack still finds the page's scroll view through the first child. */}
      {children}
      <TabBarEdge height={height} color={color} />
    </View>
  </EdgeColorContext.Provider>;
}

/** Gives this page's bottom edge `color` (`#RRGGBB`); null for the app's background. */
export function useClaimEdgeColor(color: string | null) {
  const set = useContext(EdgeColorContext);
  useEffect(() => {
    set(color);
    return () => set(null);
  }, [color, set]);
}

const styles = StyleSheet.create({ page: { flex: 1 } });
