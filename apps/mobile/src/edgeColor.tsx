import { useFocusEffect } from 'expo-router';
import { createContext, useCallback, useContext, useId, useMemo, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';

/** The page that set the colour, so that only it clears it. */
type Claim = { owner: string; color: string };
type EdgeColor = { claim: Claim | null; set: Dispatch<SetStateAction<Claim | null>> };
const EdgeColorContext = createContext<EdgeColor>({ claim: null, set: () => {} });

/**
 * The colour the soft edge under the tab bar and the mini-player fades into. It is drawn once
 * for the whole tab (`BrowseStack`), over every page, so the page in front says its colour
 * here: an album page its backdrop's, everything else the app's background (null).
 */
export function EdgeColorProvider({ children }: { children: ReactNode }) {
  const [claim, set] = useState<Claim | null>(null);
  const value = useMemo(() => ({ claim, set }), [claim]);
  return <EdgeColorContext.Provider value={value}>{children}</EdgeColorContext.Provider>;
}

export function useEdgeColor(): string | null {
  return useContext(EdgeColorContext).claim?.color ?? null;
}

/**
 * Gives the tab's bottom edge `color` while this page is in front. A page pushed over another
 * takes focus before the one under it loses it, so a page clears only its own colour.
 */
export function useClaimEdgeColor(color: string | null) {
  const { set } = useContext(EdgeColorContext);
  const owner = useId();
  useFocusEffect(useCallback(() => {
    set(color ? { owner, color } : null);
    return () => set(claim => (claim?.owner === owner ? null : claim));
  }, [color, owner, set]));
}
