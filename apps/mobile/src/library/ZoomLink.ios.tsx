import { Link, type Href } from 'expo-router';
import { createContext, useCallback, useContext, useMemo, type ReactElement, type ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { handOff, previewTargetId, type PagePreview } from '../data/handoff';
import { prefetchPage } from '../data/queries';

/** What a finger landing on a `ZoomLink`'s cover does: starts loading the page it opens. */
const TouchStart = createContext<(() => void) | undefined>(undefined);

/**
 * Pushes `href` with the iOS zoom transition. The page grows out of the `ZoomSource` inside
 * `children` and shrinks back into it when it is dismissed. `children` is one button element,
 * and the link hands it `onPress`. Elsewhere this is an ordinary push.
 *
 * With `preview`, the page draws its header from it on its first frame (`handOff`), and its
 * data starts loading as soon as a finger lands on the cover, before the tap ends.
 */
export function ZoomLink({ href, preview, children }: { href: Href; preview?: PagePreview; children: ReactElement }) {
  const kind = preview?.kind;
  const id = preview ? previewTargetId(preview) : null;
  const touchStart = useMemo(() => kind && id ? () => prefetchPage(kind, id) : undefined, [kind, id]);
  const onPress = useCallback(() => {
    if (preview) handOff(preview);
  }, [preview]);
  return <TouchStart.Provider value={touchStart}>
    <Link href={href} push asChild onPress={onPress}>{children}</Link>
  </TouchStart.Provider>;
}

/**
 * The view a `ZoomLink`'s page grows out of. It must sit inside that `ZoomLink`. `radius` is
 * Android's (`ZoomLink.tsx`): the iOS zoom takes the source's own shape.
 */
export function ZoomSource({ style, children }: { style?: StyleProp<ViewStyle>; radius?: number; children: ReactNode }) {
  const touchStart = useContext(TouchStart);
  // The zoom source hands its child to a Slot, which drops style arrays. The cover is a React
  // Native view inside the native button, so React Native sees the touch begin too.
  return <Link.AppleZoom><View collapsable={false} style={StyleSheet.flatten(style)} onTouchStart={touchStart}>{children}</View></Link.AppleZoom>;
}

/**
 * Where the zoom source lands on the opened page. The transition lines the source up with this
 * view, so the artwork carries straight from the tile into the header and back.
 */
export function ZoomTarget({ style, children }: { style?: StyleProp<ViewStyle>; children: ReactNode }) {
  return <Link.AppleZoomTarget><View collapsable={false} style={style}>{children}</View></Link.AppleZoomTarget>;
}
