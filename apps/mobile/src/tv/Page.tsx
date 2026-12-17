import type { Artwork } from '@squirmy/contracts';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { createContext, useContext, useRef, type ComponentRef, type ReactNode } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View, type ScrollViewProps } from 'react-native';
import { pageBackdrop } from '../backdrop';
import { loadFailureMessage } from '../data/errors';
import { usePlaybackState } from '../playback';
import { useBackgroundBlurSetting, useTvAccessibility } from './appearance';
import { ArtworkBackdrop } from './ArtworkBackdrop';
import { Button } from './Button';
import { ArtworkSurface } from './ink';
import { OfflineMark } from './OfflineMark';
import { useTabScroll } from './screens/useTabScroll';
import { SidebarPill, TabRoot } from './Sidebar';
import { colors, tv, type } from './theme';

// The sign-in and root error screens share Backdrop, even outside PlaybackProvider.
const PlayingArtwork = createContext<Artwork | null>(null);

export function BrowseArtworkProvider({ children }: { children: ReactNode }) {
  const { track } = usePlaybackState();
  return <PlayingArtwork.Provider value={track?.album?.artwork ?? null}>{children}</PlayingArtwork.Provider>;
}

export function Backdrop({ artwork }: { artwork?: Artwork | null }) {
  const playing = useContext(PlayingArtwork);
  const [blur] = useBackgroundBlurSetting();
  const { reduceTransparency, reduceMotion, increaseContrast } = useTvAccessibility();
  const source = artwork ?? playing;
  if (!blur || reduceTransparency) return <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.flat]} />;
  if (!source) return <LinearGradient pointerEvents="none" colors={['#12121B', '#06060A', colors.background]} style={StyleSheet.absoluteFill} />;
  const { color, uri } = pageBackdrop(source, 'dark', increaseContrast);
  return <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.flat]}>
    <View style={[StyleSheet.absoluteFill, { backgroundColor: color, opacity: artwork ? 0.62 : 0.42 }]}>
      {uri && <Image source={{ uri }} contentFit="cover" transition={reduceMotion ? 0 : 450} style={StyleSheet.absoluteFill} accessible={false} />}
    </View>
    <View style={styles.vignette} />
    <LinearGradient colors={['rgba(0,0,0,0.04)', 'rgba(0,0,0,0.22)', colors.background]} style={StyleSheet.absoluteFill} />
  </View>;
}

type PageProps = {
  children: ReactNode;
  /**
   * A collection's cover: the page sits on its colours (`ArtworkBackdrop`), which stay put as it
   * scrolls, and what it draws takes the artwork ink. Null is a collection without one, on the
   * backdrop's own colour; undefined, the plain page.
   */
  backdrop?: Artwork | null;
  /** Browse lighting follows this cover while a tile has focus. */
  artwork?: Artwork | null;
  hideMiniPlayer?: boolean;
  /** Where the content starts: under the sidebar's pill on a tab's first page, higher on pages pushed over it. */
  top?: number;
  contentStyle?: ScrollViewProps['contentContainerStyle'];
} & Omit<ScrollViewProps, 'children'>;

/**
 * A page that scrolls as focus moves down it, over its backdrop. While it is on screen it tells
 * the sidebar whether it has left its top, so Menu scrolls it back before opening the sidebar.
 */
export function Page({ children, backdrop, artwork, hideMiniPlayer, top = tv.top, contentStyle, onScroll, ...props }: PageProps) {
  const list = useRef<ComponentRef<typeof ScrollView>>(null);
  const reportScroll = useTabScroll(list);
  const onArtwork = backdrop !== undefined;
  const page = <View style={styles.page}>
    {onArtwork ? <ArtworkBackdrop artwork={backdrop} /> : <Backdrop artwork={artwork} />}
    <ScrollView {...props} ref={list} style={styles.scroll} contentContainerStyle={[styles.content, { paddingTop: top }, contentStyle]}
      showsVerticalScrollIndicator={false} scrollEventThrottle={100}
      onScroll={event => {
        reportScroll(event);
        onScroll?.(event);
      }}>
      {/* A tab's first page carries the sidebar's pill at its top, and it scrolls away with it. */}
      {top === tv.top && <SidebarPill />}
      {onArtwork ? <ArtworkSurface>{children}</ArtworkSurface> : children}
    </ScrollView>
    {onArtwork ? <ArtworkSurface><OfflineMark /></ArtworkSurface> : <OfflineMark />}
  </View>;
  return top === tv.top ? <TabRoot pill={false} hideMiniPlayer={hideMiniPlayer}>{page}</TabRoot> : page;
}

/**
 * Waiting for a page, or why it could not load: what (`title`, "Couldn’t load this album"), why,
 * and Try again where trying again can help.
 */
export function PageState({ loading, title, message, onRetry }: { loading?: boolean; title?: string; message?: string; onRetry?: () => void }) {
  return <View style={styles.state}>
    <Backdrop />
    {loading
      ? <ActivityIndicator size="large" color={colors.secondary} />
      : <>
        {title || message ? <View style={styles.words}>
          {title ? <Text style={type.title3}>{title}</Text> : null}
          {message ? <Text style={styles.message}>{message}</Text> : null}
        </View> : null}
        {onRetry && <Button label="Try again" icon="arrow.clockwise" onPress={onRetry} hasTVPreferredFocus />}
      </>}
  </View>;
}

type Loadable = { isError: boolean; error: unknown; refetch: () => unknown };

/** A page whose data has not arrived: loading, or the failure as the phone's `QueryState` words it. */
export function QueryPageState({ query, what }: { query: Loadable; what: string }) {
  if (!query.isError) return <PageState loading />;
  const failure = loadFailureMessage(query.error, what);
  return <PageState title={failure.title} message={failure.description} onRetry={failure.retry ? () => void query.refetch() : undefined} />;
}

/** The same failure inside a page, under its title: a list that could not load. */
export function InlineFailure({ query, what }: { query: Loadable; what: string }) {
  const failure = loadFailureMessage(query.error, what);
  return <View style={styles.inline}>
    <Text style={type.headline}>{failure.title}</Text>
    <Text style={styles.inlineMessage}>{failure.description}</Text>
    {failure.retry && <Button label="Try again" icon="arrow.clockwise" onPress={() => void query.refetch()} hasTVPreferredFocus style={styles.inlineRetry} />}
  </View>;
}

/** Nothing to show yet, with what to do about it. */
export function EmptyMessage({ icon, title, description }: { icon?: ReactNode; title: string; description?: string }) {
  return <View style={styles.empty}>
    {icon}
    <Text style={type.title3}>{title}</Text>
    {description ? <Text style={styles.emptyDescription}>{description}</Text> : null}
  </View>;
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  flat: { backgroundColor: colors.background },
  vignette: {
    ...StyleSheet.absoluteFill,
    experimental_backgroundImage: 'radial-gradient(ellipse at 65% 22%, transparent 25%, rgba(0,0,0,0.52))',
  },
  scroll: { flex: 1, overflow: 'visible' },
  content: { paddingBottom: 120 },
  state: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 36, backgroundColor: colors.background },
  words: { alignItems: 'center', gap: 14 },
  message: { ...type.body, color: colors.secondary, textAlign: 'center', maxWidth: 1100 },
  inline: { alignItems: 'flex-start', gap: 10, marginTop: 24 },
  inlineMessage: { ...type.body, color: colors.secondary },
  inlineRetry: { marginTop: 22 },
  empty: { alignItems: 'center', justifyContent: 'center', gap: 18, paddingVertical: 160, paddingHorizontal: tv.gutter },
  emptyDescription: { ...type.body, color: colors.secondary, textAlign: 'center', maxWidth: 1000 },
});
