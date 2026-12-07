import { Link, type Href } from 'expo-router';
import { createContext, use, useCallback, useId, useMemo, type ReactElement, type ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { handOff, type PagePreview } from '../data/handoff';
import { prefetchPage } from '../data/queries';
import { hrefKey, markZoom, zoomSourceId, ZoomPageContext, zoomTargetId } from './zoomHandoff';

/** The link a `ZoomSource` sits in: the key its page finds it by, and what a finger landing on it does. */
const LinkContext = createContext<{ key: string; touchStart?: () => void } | null>(null);

/**
 * Android: pushes `href`, the page growing out of the `ZoomSource` inside `children` (Material's
 * container transform, drawn natively: `ScreenStackZoom.kt` in the react-native-screens patch)
 * and going back into it when it is dismissed, as long as the source still shows. `children` is
 * one button element, and the link hands it `onPress`. iOS has its own (`ZoomLink.ios.tsx`).
 *
 * With `preview`, the page draws its header from it on its first frame (`handOff`), and its
 * data starts loading as soon as a finger lands on the cover, before the tap ends.
 */
export function ZoomLink({ href, preview, children }: { href: Href; preview?: PagePreview; children: ReactElement }) {
  const kind = preview?.kind;
  const id = preview?.summary.id;
  // The route as well as the instance: a recycled tile showing another collection is another source.
  const key = `${useId()}${hrefKey(href)}`;
  const touchStart = useMemo(() => kind && id ? () => prefetchPage(kind, id) : undefined, [kind, id]);
  const onPress = useCallback(() => {
    if (preview) handOff(preview);
    markZoom(key, href);
  }, [href, key, preview]);
  const link = useMemo(() => ({ key, touchStart }), [key, touchStart]);
  return <LinkContext value={link}>
    <Link href={href} push asChild onPress={onPress}>{children}</Link>
  </LinkContext>;
}

/**
 * The view a `ZoomLink`'s page grows out of: the tile's cover, whose corner `radius` the page's
 * clip starts from. It must sit inside that `ZoomLink`.
 */
export function ZoomSource({ style, radius = 0, children }: { style?: StyleProp<ViewStyle>; radius?: number; children: ReactNode }) {
  const link = use(LinkContext);
  return <View nativeID={link ? zoomSourceId(link.key, radius) : undefined} collapsable={false} style={StyleSheet.flatten(style)}
    onTouchStart={link?.touchStart}>{children}</View>;
}

/**
 * Where the zoom source lands on the opened page: the page grows from this view laid over the
 * tile's cover, so the artwork carries straight from the tile into the header and back.
 */
export function ZoomTarget({ style, children }: { style?: StyleProp<ViewStyle>; children: ReactNode }) {
  const key = use(ZoomPageContext);
  return <View nativeID={key ? zoomTargetId(key) : undefined} collapsable={false} style={style}>{children}</View>;
}
