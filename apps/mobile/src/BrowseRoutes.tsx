import type { TrackSummary } from '@squirmy/contracts';
import { Stack, useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { useNavigation, useNavigationState, useRoute } from 'expo-router/react-navigation';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, memo, use, useCallback, useEffect, useLayoutEffect, useState, type PropsWithChildren } from 'react';
import { Platform, StyleSheet, useWindowDimensions, View } from 'react-native';
import { SafeAreaInsetsContext, useSafeAreaInsets } from 'react-native-safe-area-context';
import { HomeScreen, LibraryPlaceholder, LibraryScreen, SearchPlaceholder, SearchScreen } from './Library';
import { pageHref, type Page, type Tab } from './library/links';
import { takeZoom, zoomPageId, ZoomPageContext } from './library/zoomHandoff';
import { frontScreen, keepsCollectionOrder } from './frontScreen';
import { useChromeFront } from './material/MaterialTheme';
import { AlbumScreen, ArtistScreen, GenreScreen, PlaylistScreen, ReleasesScreen, SongsScreen } from './library/Pages';
import { PhoneSceneActive } from './phoneScene';
import { createScreenShown, forgetScreen, ScreenKeyContext, ScreenShownContext, setScreenShown, showScreen } from './screenVisibility';
import { noScrollEdgeEffects } from './scrollEdgeEffects';
import { usesNativeTabs, useTabChrome } from './tabChrome';
import { useColors } from './theme';

/** Whether this tab is the selected one. Split from mounted so tab switches do not re-render BrowseIndex. */
const TabVisibleContext = createContext(true);
/** Whether this tab's root screen has mounted. */
const TabMountedContext = createContext(true);

function useTabEverVisible(): boolean {
  const visible = use(TabVisibleContext);
  const [ever, setEver] = useState(visible);
  if (visible && !ever) setEver(true);
  return ever;
}

/**
 * Stagger-mount inactive iOS tabs right after launch interactions settle so switching to Library
 * or Search is instantaneous on the first tap without penalizing Home's initial frame.
 */
const iosTabWarmupMs: Record<string, number> = { '(library)': 120, '(search)': 200 };

function useTabMounted(visible: boolean, routeName: string): boolean {
  const [mounted, setMounted] = useState(visible);
  if (visible && !mounted) setMounted(true);
  useEffect(() => {
    if (mounted || !iosPlaceholder) return;
    const delay = iosTabWarmupMs[routeName];
    if (delay === undefined) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => setMounted(true), delay);
    });
    return () => {
      cancelAnimationFrame(frame);
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [mounted, routeName]);
  return mounted;
}

type StackState = { index: number; routes: readonly { key: string }[] };
const isFront = (state: StackState, key: string | undefined) => state.routes[state.index]?.key === key;

/**
 * Keep Home and Library's roots rendered for interactive back gestures. On iOS, each tab's front
 * screen stays unfrozen across tab switches so UIKit never reveals a suspended/hidden view before
 * JS catches up; screens buried underneath a pushed route still freeze.
 */
export function BrowseStack() {
  const colors = useColors();
  const route = useRoute();
  const visible = useNavigationState(state => isFront(state, route.key));
  // Read from the state being rendered: `navigation.getState()` while the stack renders a push is
  // the stack before it, which froze the page just pushed (front, but not yet in that state) after
  // its first frame, so nothing it drew later (its songs, the answer it waited for) ever showed.
  const front = useNavigationState(state => frontScreen(state, route.key));
  const mounted = useTabMounted(visible, route.name);
  const thawed = useThawOnSchemeChange(colors.background);
  const left = useJustLeft(front);
  // On iOS, keep each tab's front screen unfrozen regardless of `visible`, which also keeps
  // `screenOptions` referentially stable across tab switches.
  const frontNeedsVisible = Platform.OS !== 'ios';
  const keepVisible = frontNeedsVisible ? visible : true;
  const screenOptions = useCallback(({ route: screen, navigation }: { route: { key?: string; name: string }; navigation: { getState: () => StackState } }) => ({
    headerShown: false,
    contentStyle: { backgroundColor: colors.background },
    // The app draws its own edges (modules/scroll-edges hides the system's); keep the stack from showing them again.
    scrollEdgeEffects: noScrollEdgeEffects,
    // expo-router's native stack turns freezing off; a tab's first screen freezes only once it has drawn.
    unstable_nativeProps: {
      freezeOnBlur: true,
      shouldFreeze: mounted && !keepsCollectionOrder(route.name, screen.name) && !thawed && screen.key !== left
        && !(keepVisible && (front === undefined ? isFront(navigation.getState(), screen.key) : screen.key === front)),
    },
  }), [colors.background, front, keepVisible, left, mounted, route.name, thawed]);
  const stack = (
    <TabVisibleContext value={visible}>
      <TabMountedContext value={mounted}>
        <Stack screenOptions={screenOptions} />
      </TabMountedContext>
    </TabVisibleContext>
  );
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
  const visible = use(TabVisibleContext);
  const shown = front && visible;
  // CarPlay can keep the socket active while the phone is locked. Queries shared with
  // the car have their own owner outside this stack and still refresh immediately.
  const queriesShown = use(PhoneSceneActive) !== false && shown;
  // On iOS each tab's front screen stays unfrozen so switching tabs never shows stale local state
  // that snaps into place after `onTabSelected`.
  const subscribed = Platform.OS === 'ios' ? front : shown;
  const [screenShown] = useState(() => createScreenShown(subscribed));
  useLayoutEffect(() => {
    showScreen(queryClient, route.key, queriesShown);
    setScreenShown(screenShown, subscribed);
  }, [queryClient, route.key, screenShown, queriesShown, subscribed]);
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
  const mounted = use(TabMountedContext);
  if (!mounted) {
    if (!iosPlaceholder) return null;
    return tab === 'library' ? <LibraryIndexPlaceholder /> : tab === 'search' ? <SearchPlaceholder /> : null;
  }
  return <InFront><BrowseTab tab={tab} /></InFront>;
}

/** iOS draws the Library's and Search's tops in their places until they are first shown. */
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
    case 'search': return <SearchTab {...props} />;
  }
});

function SearchTab(props: ReturnType<typeof useBrowseProps>) {
  const everVisible = useTabEverVisible();
  return <SearchScreen {...props} fetchGenres={everVisible} />;
}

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

const styles = StyleSheet.create({ page: { flex: 1 } });

