import type { TrackSummary } from '@squirmy/contracts';
import { Stack, useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { useNavigation, useNavigationState, useRoute } from 'expo-router/react-navigation';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, memo, use, useCallback, useEffect, useLayoutEffect, useMemo, useState, type PropsWithChildren } from 'react';
import { Platform, StyleSheet, useWindowDimensions, View } from 'react-native';
import { SafeAreaInsetsContext, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSharedPagePrefetch } from './data/queries';
import { useAvailabilityFlags } from './downloads/DownloadsProvider';
import { HomeScreen, LibraryPlaceholder, LibraryScreen, SearchScreen } from './Library';
import { pageHref, type Page, type Tab } from './library/links';
import { searchHeaderOptions } from './library/SystemSearchBar';
import { takeZoom, zoomPageId, ZoomPageContext } from './library/zoomHandoff';
import { frontScreen, keepsCollectionOrder } from './frontScreen';
import { useChromeFront } from './material/MaterialTheme';
import { AlbumScreen, ArtistScreen, GenreScreen, PlaylistScreen, ReleasesScreen, SongsScreen } from './library/Pages';
import { createScreenShown, forgetScreen, ScreenKeyContext, ScreenShownContext, setScreenShown, showScreen } from './screenVisibility';
import { noScrollEdgeEffects } from './scrollEdgeEffects';
import { useSidebarInset, usesNativeTabs, useTabChrome } from './tabChrome';
import { ContentWidth } from './library/contentWidth';
import { useColors } from './theme';

/** `visible`: this tab is the selected one. `mounted`: it has been shown, so its first screen draws. */
const TabContext = createContext({ visible: true, mounted: true });

/**
 * Library and Search draw their first screen when first shown, not at launch, where they cost
 * Home half its renders and mounts. Drawing them later, once the app had been idle a while,
 * put that work in whatever the user was doing then (a scroll, a return to the app).
 */
function useTabMounted(visible: boolean): boolean {
  const [mounted, setMounted] = useState(visible);
  if (visible && !mounted) setMounted(true);
  return mounted;
}

type StackState = { index: number; routes: readonly { key: string }[] };
const isFront = (state: StackState, key: string | undefined) => state.routes[state.index]?.key === key;

/**
 * Keep Home and Library's roots rendered for interactive back gestures. A local play can
 * change the list behind a detail before the gesture reveals it. Other screens can freeze.
 */
export function BrowseStack() {
  const colors = useColors();
  // Tiles start loading their page as a finger lands on them (`ZoomLink`).
  useSharedPagePrefetch(useAvailabilityFlags());
  const route = useRoute();
  const visible = useNavigationState(state => isFront(state, route.key));
  // Read from the state being rendered: `navigation.getState()` while the stack renders a push is
  // the stack before it, which froze the page just pushed (front, but not yet in that state) after
  // its first frame, so nothing it drew later (its songs, the answer it waited for) ever showed.
  const front = useNavigationState(state => frontScreen(state, route.key));
  const mounted = useTabMounted(visible);
  // Search's root has the system's navigation bar and search field on iOS (`SystemSearchBar`).
  const searchRoot = Platform.OS === 'ios' && !Platform.isTV && route.name === '(search)';
  const thawed = useThawOnSchemeChange(colors.background);
  const left = useJustLeft(front);
  const screenOptions = useCallback(({ route: screen, navigation }: { route: { key?: string; name: string }; navigation: { getState: () => StackState } }) => ({
    headerShown: false,
    ...searchRoot && screen.name === 'index' ? searchHeaderOptions(colors.text) : {},
    contentStyle: { backgroundColor: colors.background },
    // The app draws its own edges (modules/scroll-edges hides the system's); keep the stack from showing them again.
    scrollEdgeEffects: noScrollEdgeEffects,
    // expo-router's native stack turns freezing off; a tab's first screen freezes only once it has drawn.
    unstable_nativeProps: {
      freezeOnBlur: true,
      shouldFreeze: mounted && !keepsCollectionOrder(route.name, screen.name) && !thawed && screen.key !== left
        && !(visible && (front === undefined ? isFront(navigation.getState(), screen.key) : screen.key === front)),
    },
  }), [colors.background, colors.text, front, left, mounted, route.name, searchRoot, thawed, visible]);
  const tab = useMemo(() => ({ visible, mounted }), [mounted, visible]);
  const content = <Stack screenOptions={screenOptions} />;
  const stack = <TabContext value={tab}>{Platform.OS === 'ios' && Platform.isPad && usesNativeTabs() ? <SidebarClearance>{content}</SidebarClearance> : content}</TabContext>;
  return usesNativeTabs() ? <SteadyTabInsets>{stack}</SteadyTabInsets> : stack;
}

/**
 * The tab's safe area without the tab bar minimizing: its bottom inset shrinks as the bar
 * minimizes and grows back as it expands, and each change re-rendered every screen in the tab's
 * stack (the native stack reads the insets) twice in a scroll. Pages make room for the bar
 * themselves (`useTabChrome`, from the window's insets), so the stack keeps the largest bottom
 * inset seen at this window size: the expanded bar's, as with a bar that never minimizes.
 */
function SteadyTabInsets({ children }: PropsWithChildren) {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [held, setHeld] = useState({ width, height, insets });
  const sameWindow = held.width === width && held.height === height;
  const bottom = sameWindow ? Math.max(insets.bottom, held.insets.bottom) : insets.bottom;
  const steady = held.insets.top === insets.top && held.insets.left === insets.left && held.insets.right === insets.right
    && held.insets.bottom === bottom;
  if (!sameWindow || !steady) setHeld({ width, height, insets: { ...insets, bottom } });
  return <SafeAreaInsetsContext value={held.insets}>{children}</SafeAreaInsetsContext>;
}

/**
 * A tab's pages start where a docked iPad sidebar ends, and lay out in the width left
 * (`useContentWidth`). The same views with no sidebar, so docking one never remounts the stack.
 */
function SidebarClearance({ children }: PropsWithChildren) {
  const sidebar = useSidebarInset();
  const { width } = useWindowDimensions();
  return <ContentWidth value={sidebar ? width - sidebar : null}>
    <View style={[styles.fill, { paddingLeft: sidebar }]}>{children}</View>
  </ContentWidth>;
}

/**
 * True for a moment after the app's scheme changes (light and dark, or the wallpaper's colours),
 * on Android: every frozen screen runs again to draw itself in the new scheme, then freezes
 * again. Frozen, the screens under a page kept the old scheme, and a predictive back's peek
 * showed them so, until they came to the front. iOS redraws them as it shows them.
 */
function useThawOnSchemeChange(scheme: string): boolean {
  const [shown, setShown] = useState(scheme);
  const [thawed, setThawed] = useState(false);
  if (Platform.OS === 'android' && shown !== scheme) {
    setShown(scheme);
    setThawed(true);
  }
  useEffect(() => {
    if (!thawed) return;
    const timer = setTimeout(() => setThawed(false), schemeThawMs);
    return () => clearTimeout(timer);
  }, [thawed, scheme]);
  return thawed;
}

/** Long enough for a thawed screen to draw itself again in the new scheme. */
const schemeThawMs = 1000;

/**
 * The screen that has just left the front, for a moment, on Android. A tap that opens a page
 * lets go of its row's ripple 130 ms later (Pressable's shortest press), and a screen frozen by
 * then has had its refs taken away, so the row never heard it: it stayed pressed underneath, and
 * the next scheme change (which draws the ripple afresh) showed it grey.
 */
function useJustLeft(front: string | undefined): string | undefined {
  const [shown, setShown] = useState(front);
  const [left, setLeft] = useState<string | undefined>(undefined);
  if (Platform.OS === 'android' && front !== undefined && shown !== front) {
    setShown(front);
    setLeft(shown);
  }
  useEffect(() => {
    if (left === undefined) return;
    const timer = setTimeout(() => setLeft(undefined), leaveThawMs);
    return () => clearTimeout(timer);
  }, [left]);
  return left;
}

/** Past a press's release (Pressable's 130 ms shortest press), with a frame or two to spare. */
const leaveThawMs = 250;

/** The native stack's transition events, which the generic navigation type leaves out. */
type StackEvents = { addListener: (type: 'transitionStart', callback: (event: { data?: { closing?: boolean } }) => void) => () => void };

/**
 * Names the screen to its queries (`useScreenQueries`) and says when it is in front, so
 * realtime changes refetch only what is on screen and the screen catches up as it comes back.
 * Its components' store subscriptions are held only while it is (`useShownSubscription`).
 * Only this re-renders when the screen moves: the screen's own components do not.
 */
function InFront({ children }: PropsWithChildren) {
  const queryClient = useQueryClient();
  const route = useRoute();
  const front = useNavigationState(state => isFront(state, route.key));
  const root = useNavigationState(state => state.routes[0]?.key === route.key);
  const { visible } = use(TabContext);
  const shown = front && visible;
  const [screenShown] = useState(() => createScreenShown(shown));
  useLayoutEffect(() => {
    showScreen(queryClient, route.key, shown);
    setScreenShown(screenShown, shown);
  }, [queryClient, route.key, screenShown, shown]);
  useEffect(() => () => forgetScreen(route.key), [route.key]);
  // Android's bottom chrome takes the scheme of the screen in front, from the moment its
  // transition starts: a back gesture's pop reaches the state only once it has finished.
  const navigation = useNavigation() as unknown as StackEvents;
  const onAppearStart = useCallback((listener: () => void) => navigation.addListener('transitionStart', event => {
    if (!event.data?.closing) listener();
  }), [navigation]);
  useChromeFront(route.key, shown, visible, onAppearStart, root);
  return <ScreenKeyContext value={route.key}><ScreenShownContext value={screenShown}>{children}</ScreenShownContext></ScreenKeyContext>;
}

function useBrowseProps(tab: Tab) {
  const router = useRouter();
  const { contentInset } = useTabChrome();
  return {
    bottomInset: contentInset,
    link: (page: Page, id: string) => pageHref(tab, page, id),
    onOpen: (href: Href) => router.push(href),
    onTrackMenu: (track: TrackSummary, playlist?: { id: string; itemId: string }) => router.push({
      pathname: '/track-actions',
      params: { id: track.id, albumId: track.album?.id ?? '', playlistId: playlist?.id ?? '', itemId: playlist?.itemId ?? '' },
    }),
    onOpenAccount: () => router.push('/account'),
    onOpenDownloads: () => router.push('/downloads'),
  };
}

/** On this server: the server's music, from Home's New on this server and an empty Library. */
export function ServerMusicRoute({ tab }: { tab: Tab }) {
  const props = useBrowseProps(tab);
  const router = useRouter();
  return <InFront><LibraryScreen server onBack={() => router.back()} {...props} /></InFront>;
}

export function BrowseIndex({ tab }: { tab: Tab }) {
  const { mounted } = use(TabContext);
  if (!mounted) return tab === 'library' && iosPlaceholder ? <LibraryIndexPlaceholder /> : null;
  return <InFront><BrowseTab tab={tab} /></InFront>;
}

/** iOS draws the Library's top in its place until it is first shown (Search's bar is the system's, already there). */
const iosPlaceholder = Platform.OS === 'ios' && !Platform.isTV;

function LibraryIndexPlaceholder() {
  const { onOpenDownloads } = useBrowseProps('library');
  return <LibraryPlaceholder onOpenDownloads={onOpenDownloads} />;
}

/** Memoized: `BrowseIndex` re-renders when its tab is shown or hidden, the tab's screen need not. */
const BrowseTab = memo(function BrowseTab({ tab }: { tab: Tab }) {
  const props = useBrowseProps(tab);
  switch (tab) {
    case 'home': return <HomeScreen {...props} />;
    case 'library': return <LibraryScreen {...props} />;
    case 'search': return <SearchScreen {...props} />;
  }
});

const pages = {
  album: AlbumScreen, artist: ArtistScreen, playlist: PlaylistScreen, genre: GenreScreen, releases: ReleasesScreen, songs: SongsScreen,
} as const;

export function PageRoute({ tab, page }: { tab: Tab; page: Page }) {
  const props = useBrowseProps(tab);
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  // Android: opened from a tile, the page grows out of its cover (`ZoomLink`); the native
  // transition finds the page and its `ZoomTarget` by this key. iOS zooms on its own.
  const [zoom] = useState(() => Platform.OS === 'android' ? takeZoom(pageHref(tab, page, id)) : null);
  const Screen = pages[page];
  const screen = <Screen key={id} id={id} onBack={() => router.back()} {...props} />;
  if (!zoom) return <InFront>{screen}</InFront>;
  return <InFront><ZoomPageContext value={zoom}>
    <View nativeID={zoomPageId(zoom)} collapsable={false} style={styles.page}>{screen}</View>
  </ZoomPageContext></InFront>;
}

const styles = StyleSheet.create({ page: { flex: 1 }, fill: { flex: 1 } });

