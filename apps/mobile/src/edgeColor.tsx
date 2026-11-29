import { useFocusEffect } from 'expo-router';
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

type EdgeColor = { color: string | null; set: (color: string | null) => void };
const EdgeColorContext = createContext<EdgeColor>({ color: null, set: () => {} });

/**
 * The colour the soft edge under the tab bar and the mini-player fades into. It is drawn once
 * for the whole tab (`BrowseStack`), over every page, so the page in front says its colour
 * here: an album page its backdrop's, everything else the app's background (null).
 */
export function EdgeColorProvider({ children }: { children: ReactNode }) {
  const [color, set] = useState<string | null>(null);
  const value = useMemo(() => ({ color, set }), [color]);
  return <EdgeColorContext.Provider value={value}>{children}</EdgeColorContext.Provider>;
}

export function useEdgeColor(): string | null {
  return useContext(EdgeColorContext).color;
}

/** Gives the tab's bottom edge `color` while this page is in front. */
export function useClaimEdgeColor(color: string | null) {
  const { set } = useContext(EdgeColorContext);
  useFocusEffect(useCallback(() => {
    set(color);
    return () => set(null);
  }, [color, set]));
}
