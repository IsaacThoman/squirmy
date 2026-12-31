import type { Artwork } from '@squirmy/contracts';
import { useCallback, useMemo, useRef, type ComponentRef, type ReactNode } from 'react';
import { ActivityIndicator, FlatList, ScrollView, StyleSheet, Text, useWindowDimensions, View, type FlatListProps, type ScrollViewProps } from 'react-native';
import { loadFailureMessage } from '../data/errors';
import { ArtworkBackdrop } from './ArtworkBackdrop';
import { Button } from './Button';
import { ArtworkSurface } from './ink';
import { OfflineMark } from './OfflineMark';
import { focusAfterScroll, useTabScroll, type FocusView } from './screens/useTabScroll';
import { SidebarEdgeTrigger, SidebarPanel, SidebarPill, usePushedPageTop } from './Sidebar';
import { colors, tv, type } from './theme';

/** The backdrop every page sits on but a collection's: the system's flat neutral dark. */
export function Backdrop() {
  return <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.flat]} />;
}

type PageProps = {
  children: ReactNode;
  /**
   * A collection's cover: the page sits on its colours (`ArtworkBackdrop`), which stay put as it
   * scrolls, and what it draws takes the artwork ink. Null is a collection without one, on the
   * backdrop's own colour; undefined, the plain page.
   */
  backdrop?: Artwork | null;
  /** Where the content starts: under the sidebar's pill on a tab's first page, higher on pages pushed over it. */
  top?: number;
  contentStyle?: ScrollViewProps['contentContainerStyle'];
} & Omit<ScrollViewProps, 'children'>;

/**
 * A page that scrolls as focus moves down it, over its backdrop. While it is on screen it tells
 * the sidebar whether it has left its top, so Menu scrolls it back before opening the sidebar.
 */
export function Page({ children, backdrop, top = tv.top, contentStyle, onScroll, ...props }: PageProps) {
  const list = useRef<ComponentRef<typeof ScrollView>>(null);
  const isTabRoot = top === tv.top;
  const pushedTop = usePushedPageTop();
  const first = useRef<FocusView>(null);
  const focusTop = useCallback(() => focusAfterScroll(first), []);
  const reportScroll = useTabScroll(list, isTabRoot, focusTop);
  const onArtwork = backdrop !== undefined;
  const content = onArtwork ? <ArtworkSurface>{children}</ArtworkSurface> : children;
  return <View style={styles.page}>
    {onArtwork ? <ArtworkBackdrop artwork={backdrop} /> : <Backdrop />}
    <ScrollView {...props} ref={list} style={styles.scroll} contentContainerStyle={[styles.content, { paddingTop: top === tv.pushedTop ? pushedTop : top }, contentStyle]}
      showsVerticalScrollIndicator={false} scrollEventThrottle={100}
      onScroll={event => {
        reportScroll(event);
        onScroll?.(event);
      }}>
      {/* A tab's first page carries the sidebar's pill at its top, and it scrolls away with it. */}
      {isTabRoot && <SidebarPill />}
      {isTabRoot ? <View ref={first} collapsable={false}>{content}</View> : content}
    </ScrollView>
    {onArtwork ? <ArtworkSurface><OfflineMark /></ArtworkSurface> : <OfflineMark />}
    {isTabRoot && <SidebarEdgeTrigger />}
    {isTabRoot && <SidebarPanel />}
  </View>;
}

type ListPageProps<T> = {
  backdrop?: Artwork | null;
  top?: number;
  contentStyle?: FlatListProps<T>['contentContainerStyle'];
  focusTop?: () => void;
} & Omit<FlatListProps<T>, 'style' | 'contentContainerStyle'>;

/**
 * A virtualized page backed by a vertical `FlatList` (such as Home's shelves) with the same
 * backdrop, sidebar pill, scroll-to-top handling, and offline indicator as `Page`.
 */
export function ListPage<T>({ backdrop, top = tv.top, contentStyle, ListHeaderComponent, onScroll, focusTop, renderItem, ...props }: ListPageProps<T>) {
  const { height } = useWindowDimensions();
  const list = useRef<FlatList<T>>(null);
  const isTabRoot = top === tv.top;
  const first = useRef<FocusView>(null);
  const focusFirst = useCallback(() => focusAfterScroll(first), []);
  const reportScroll = useTabScroll(list, isTabRoot, focusTop ?? focusFirst);
  const renderRow = useCallback<NonNullable<FlatListProps<T>['renderItem']>>(info => {
    const row = renderItem?.(info) ?? null;
    return info.index === 0 ? <View ref={first} collapsable={false}>{row}</View> : row;
  }, [renderItem]);
  const onArtwork = backdrop !== undefined;
  const header = useMemo(() => <View style={[styles.listHeader, { paddingTop: top }]}>
    {top === tv.top && <SidebarPill />}
    {typeof ListHeaderComponent === 'function' ? <ListHeaderComponent /> : ListHeaderComponent}
  </View>, [ListHeaderComponent, top]);
  const content = <FlatList
    {...props}
    ref={list}
    renderItem={isTabRoot && !focusTop && renderItem ? renderRow : renderItem}
    // The TV focus guide around FlatList has no intrinsic height for flex to fill.
    style={{ height, overflow: 'visible' }}
    contentContainerStyle={[styles.content, contentStyle]}
    ListHeaderComponent={header}
    showsVerticalScrollIndicator={false}
    scrollEventThrottle={100}
    removeClippedSubviews={false}
    onScroll={event => {
      reportScroll(event);
      onScroll?.(event);
    }}
  />;
  return <View style={styles.page}>
    {onArtwork ? <ArtworkBackdrop artwork={backdrop} /> : <Backdrop />}
    {onArtwork ? <ArtworkSurface>{content}</ArtworkSurface> : content}
    {onArtwork ? <ArtworkSurface><OfflineMark /></ArtworkSurface> : <OfflineMark />}
    {isTabRoot && <SidebarEdgeTrigger />}
    {isTabRoot && <SidebarPanel />}
  </View>;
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
  scroll: { flex: 1, overflow: 'visible' },
  listHeader: { zIndex: 1, overflow: 'visible' },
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
