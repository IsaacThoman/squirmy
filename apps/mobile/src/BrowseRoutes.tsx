import type { TrackSummary } from '@squirmy/contracts';
import { Stack, useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { useNavigationState, useRoute } from 'expo-router/react-navigation';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, memo, use, useCallback, useEffect, useLayoutEffect, useMemo, useState, type PropsWithChildren } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { useSharedPagePrefetch } from './data/queries';
import { useAvailabilityFlags } from './downloads/DownloadsProvider';
import { HomeScreen, LibraryScreen, SearchScreen } from './Library';
import { pageHref, type Page, type Tab } from './library/links';
import { takeZoom, zoomPageId, ZoomPageContext } from './library/zoomHandoff';
import { frontScreen } from './frontScreen';
import { AlbumScreen, ArtistScreen, GenreScreen, PlaylistScreen, ReleasesScreen, SongsScreen } from './library/Pages';
import { createScreenShown, forgetScreen, ScreenKeyContext, ScreenShownContext, setScreenShown, showScreen, type ScreenMode } from './screenVisibility';
import { noScrollEdgeEffects } from './scrollEdgeEffects';
import { useTabChrome } from './tabChrome';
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
 * A tab's stack. Pushed screens behind another are frozen (react-native-screens keeps showing
 * their last frame, so swipe-back and zoom-back still show them) and do not render until they
 * are in front again. The three mounted root tab screens (`index`: Home, Library, Search) stay
 * unfrozen in `warm` mode so they sync calmly off-screen and are already current when switched to.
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
  const screenOptions = useCallback(({ route: screen, navigation }: { route: { key?: string; name?: string }; navigation: { getState: () => StackState } }) => {
    const isRoot = screen.name === 'index';
    return {
      headerShown: false,
      contentStyle: { backgroundColor: colors.background },
      // The app draws its own edges (modules/scroll-edges hides the system's); keep the stack from showing them again.
      scrollEdgeEffects: noScrollEdgeEffects,
      // expo-router's native stack turns freezing off; pushed screens freeze behind others, while
      // the mounted root tabs stay unfrozen (`warm`) so off-screen updates commit before focus.
      unstable_nativeProps: {
        freezeOnBlur: !isRoot,
        shouldFreeze: mounted && !isRoot && !(visible && (front === undefined ? isFront(navigation.getState(), screen.key) : screen.key === front)),
      },
    };
  }, [colors.background, front, mounted, visible]);
  const tab = useMemo(() => ({ visible, mounted }), [mounted, visible]);
  return <TabContext value={tab}><Stack screenOptions={screenOptions} /></TabContext>;
}

/**
 * Names the screen to its queries (`useScreenQueries`) and tracks whether it is in front,
 * warm (a hidden root tab syncing calmly in the background), or frozen (a covered detail page).
 * Its components' store subscriptions follow that mode (`useShownSubscription`).
 * Only this re-renders when the screen moves: the screen's own components do not.
 */
function InFront({ warm = false, children }: PropsWithChildren<{ warm?: boolean }>) {
  const queryClient = useQueryClient();
  const route = useRoute();
  const front = useNavigationState(state => isFront(state, route.key));
  const { visible } = use(TabContext);
  const shown = front && visible;
  const mode: ScreenMode = shown ? 'front' : warm ? 'warm' : 'frozen';
  const [screenShown] = useState(() => createScreenShown(shown, mode));
  useLayoutEffect(() => {
    showScreen(queryClient, route.key, mode);
    setScreenShown(screenShown, shown, mode);
  }, [mode, queryClient, route.key, screenShown, shown]);
  useEffect(() => () => forgetScreen(route.key), [route.key]);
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
  if (!mounted) return null;
  return <InFront warm><BrowseTab tab={tab} /></InFront>;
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

const styles = StyleSheet.create({ page: { flex: 1 } });

