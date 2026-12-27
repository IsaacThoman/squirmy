import { Link, type Href } from 'expo-router';
import { cloneElement, createContext, use, useCallback, useId, useMemo, useRef, type ReactElement, type ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { handOff, previewTargetId, type PagePreview } from '../data/handoff';
import { prefetchPage } from '../data/queries';
import { prepareContentScheme } from '../material';
import { mosaicCovers } from './mosaic';
import { hrefKey, markZoom, zoomSourceId, ZoomPageContext, zoomTargetId } from './zoomHandoff';

/** The link a `ZoomSource` sits in: the key its page finds it by. */
const LinkContext = createContext<{ key: string } | null>(null);

/**
 * Android: pushes `href`, the page growing out of the `ZoomSource` inside `children` (Material's
 * container transform, drawn natively: `ScreenStackZoom.kt` in the react-native-screens patch)
 * and going back into it when it is dismissed, as long as the source still shows. `children` is
 * one button element, and the link hands it `onPress` and `onTouchStart`. iOS has its own (`ZoomLink.ios.tsx`).
 *
 * With `preview`, the page draws its header from it on its first frame (`handOff`), and its
 * data starts loading, and its cover's colours are worked out, as soon as a finger lands on the
 * cover, before the tap ends.
 */
export function ZoomLink({ href, preview, children }: { href: Href; preview?: PagePreview; children: ReactElement }) {
  const kind = preview?.kind;
  const id = preview ? previewTargetId(preview) : null;
  // The route as well as the instance: a recycled tile showing another collection is another source.
  const key = `${useId()}${hrefKey(href)}`;
  // The latest preview, read when a finger lands: a tile's preview is a new object on every render.
  const latest = useRef(preview);
  latest.current = preview;
  const touchStart = useMemo(() => kind && id ? () => {
    prefetchPage(kind, id);
    if (latest.current) prepareContentScheme(previewBackdrop(latest.current), { mesh: latest.current.kind !== 'artist' });
  } : undefined, [kind, id]);
  const onPress = useCallback(() => {
    if (preview) handOff(preview);
    markZoom(key, href);
  }, [href, key, preview]);
  const link = useMemo(() => ({ key }), [key]);
  // The button hears a finger landing anywhere on the tile, not only on its cover.
  const button = touchStart ? cloneElement(children as ReactElement<{ onTouchStart?: () => void }>, { onTouchStart: touchStart }) : children;
  return <LinkContext value={link}>
    <Link href={href} push asChild onPress={onPress}>{button}</Link>
  </LinkContext>;
}

/**
 * The view a `ZoomLink`'s page grows out of: the tile's cover, whose corner `radius` the page's
 * clip starts from. It must sit inside that `ZoomLink`.
 */
export function ZoomSource({ style, radius = 0, children }: { style?: StyleProp<ViewStyle>; radius?: number; children: ReactNode }) {
  const link = use(LinkContext);
  return <View nativeID={link ? zoomSourceId(link.key, radius) : undefined} collapsable={false} style={StyleSheet.flatten(style)}>{children}</View>;
}

/**
 * Where the zoom source lands on the opened page: the page grows from this view laid over the
 * tile's cover, so the artwork carries straight from the tile into the header and back.
 */
export function ZoomTarget({ style, children }: { style?: StyleProp<ViewStyle>; children: ReactNode }) {
  const key = use(ZoomPageContext);
  return <View nativeID={key ? zoomTargetId(key) : undefined} collapsable={false} style={style}>{children}</View>;
}

/** The cover a page opened from `preview` takes its colours from (`collectionBackdrop` for a playlist's mosaic). */
function previewBackdrop(preview: PagePreview) {
  switch (preview.kind) {
    case 'album': return preview.summary.artwork;
    case 'artist': return preview.summary.image;
    case 'playlist': return mosaicCovers(preview.summary.artworks)[0];
    case 'mix': return mosaicCovers(preview.summary.artworks)[0];
  }
}
