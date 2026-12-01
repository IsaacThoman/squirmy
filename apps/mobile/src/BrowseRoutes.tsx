import type { TrackSummary } from '@squirmy/contracts';
import { Stack, useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { useNavigationState, useRoute } from 'expo-router/react-navigation';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, use, useCallback, useEffect, useLayoutEffect, useMemo, useState, type PropsWithChildren } from 'react';
import { HomeScreen, LibraryScreen, SearchScreen } from './Library';
import { pageHref, type Page, type Tab } from './library/links';
import { AlbumScreen, ArtistScreen, GenreScreen, PlaylistScreen, ReleasesScreen, SongsScreen } from './library/Pages';
import { forgetScreen, ScreenKeyContext, showScreen } from './screenVisibility';
import { noScrollEdgeEffects } from './scrollEdgeEffects';
import { useTabChrome } from './tabChrome';
import { useColors } from './theme';

/** `visible`: this tab is the selected one. `mounted`: its first screen may draw (see `useTabMounted`). */
const TabContext = createContext({ visible: true, mounted: true });

/**
 * When a tab not shown at launch draws its first screen, after launch: Library, then Search,
 * once the app has been idle a while, so the first switch to either finds it drawn without
 * Home's launch paying for them. Visiting one draws it at once.
 */
const tabPrewarmMs: Record<string, number> = { '(library)': 2500, '(search)': 4000 };

function useTabMounted(name: string, visible: boolean): boolean {
  const [mounted, setMounted] = useState(visible);
  if (visible && !mounted) setMounted(true);
  const delay = tabPrewarmMs[name];
  useEffect(() => {
    if (mounted || delay === undefined) return;
    let idle: ReturnType<typeof requestIdleCallback> | undefined;
    const timer = setTimeout(() => {
      idle = requestIdleCallback(() => setMounted(true), { timeout: 2000 });
    }, delay);
    return () => {
      clearTimeout(timer);
      if (idle !== undefined) cancelIdleCallback(idle);
    };
  }, [delay, mounted]);
  return mounted;
}

type StackState = { index: number; routes: readonly { key: string }[] };
const isFront = (state: StackState, key: string | undefined) => state.routes[state.index]?.key === key;

/**
 * A tab's stack. Only its front screen in the selected tab runs: the others are frozen
 * (react-native-screens keeps showing their last frame, so the swipe back and the zoom back
 * still show them) and do not render until they are in front again. Store changes, query
 * answers and the clock reach only what is on screen; a screen catches up as it comes back.
 */
export function BrowseStack() {
  const colors = useColors();
  const route = useRoute();
  const visible = useNavigationState(state => isFront(state, route.key));
  const mounted = useTabMounted(route.name, visible);
  const screenOptions = useCallback(({ route: screen, navigation }: { route: { key?: string }; navigation: { getState: () => StackState } }) => ({
    headerShown: false,
    contentStyle: { backgroundColor: colors.background },
    // The app draws its own edges (modules/scroll-edges hides the system's); keep the stack from showing them again.
    scrollEdgeEffects: noScrollEdgeEffects,
    // expo-router's native stack turns freezing off; a tab's first screen freezes only once it has drawn.
    unstable_nativeProps: { freezeOnBlur: true, shouldFreeze: mounted && !(visible && isFront(navigation.getState(), screen.key)) },
  }), [colors.background, mounted, visible]);
  const tab = useMemo(() => ({ visible, mounted }), [mounted, visible]);
  return <TabContext value={tab}><Stack screenOptions={screenOptions} /></TabContext>;
}

/**
 * Names the screen to its queries (`useScreenQueries`) and says when it is in front, so
 * realtime changes refetch only what is on screen and the screen catches up as it comes back.
 * Only this re-renders when the screen moves: the screen's own components do not.
 */
function InFront({ children }: PropsWithChildren) {
  const queryClient = useQueryClient();
  const route = useRoute();
  const front = useNavigationState(state => isFront(state, route.key));
  const { visible } = use(TabContext);
  const shown = front && visible;
  useLayoutEffect(() => showScreen(queryClient, route.key, shown), [queryClient, route.key, shown]);
  useEffect(() => () => forgetScreen(route.key), [route.key]);
  return <ScreenKeyContext value={route.key}>{children}</ScreenKeyContext>;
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
    onOpenDevices: () => router.push('/devices'),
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
  return <InFront><BrowseTab tab={tab} /></InFront>;
}

function BrowseTab({ tab }: { tab: Tab }) {
  const props = useBrowseProps(tab);
  switch (tab) {
    case 'home': return <HomeScreen {...props} />;
    case 'library': return <LibraryScreen {...props} />;
    case 'search': return <SearchScreen {...props} />;
  }
}

const pages = {
  album: AlbumScreen, artist: ArtistScreen, playlist: PlaylistScreen, genre: GenreScreen, releases: ReleasesScreen, songs: SongsScreen,
} as const;

export function PageRoute({ tab, page }: { tab: Tab; page: Page }) {
  const props = useBrowseProps(tab);
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const Screen = pages[page];
  return <InFront><Screen key={id} id={id} onBack={() => router.back()} {...props} /></InFront>;
}

