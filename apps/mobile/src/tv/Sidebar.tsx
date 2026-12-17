import { useIsFocused, useRouter, useSegments, type Href } from 'expo-router';
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { BackHandler, Pressable, StyleSheet, Text, TVEventControl, TVFocusGuideView, View } from 'react-native';
import { useAccount } from '../account/AccountProvider';
import { useListeningNow } from '../account/accountSheetModel';
import { Icon } from '../ui';
import { Focusable, focusClock, focusMemory } from './Focusable';
import { GlassPanel, GlassPill } from './GlassSurface';
import { MiniPlayerPill } from './MiniPlayerPill';
import { sidebarMenuPress, sidebarPillLabel } from './sidebarModel';
import { colors, tv } from './theme';

/** The tabs, in the sidebar's order, with their symbols. Route names are the folders in `tv-app/(tabs)`. */
export const sidebarTabs = [
  { route: '(search)', label: 'Search', icon: 'magnifyingglass' },
  { route: '(home)', label: 'Home', icon: 'house.fill' },
  { route: '(library)', label: 'Library', icon: 'music.note.square.stack.fill' },
  { route: 'now-playing', label: 'Now Playing', icon: 'play.circle.fill' },
  { route: 'settings', label: 'Settings', icon: 'gearshape.fill' },
] as const;

type Chrome = {
  /** A tab's first page scrolled away from its top: Menu scrolls it back before it opens the sidebar. */
  scrolled: boolean;
  setScrolled: (scrolled: boolean) => void;
  /** The page on screen, which Menu scrolls back to its top. */
  setScrollToTop: (scroll: (() => void) | null) => void;
  /** A screen that handles Menu itself for now (an open panel), so the sidebar leaves it alone. */
  setMenuOwner: (owned: boolean) => void;
  /** Whether the sidebar is open. */
  isOpen: boolean;
  setOpen: (open: boolean) => void;
  /** The sidebar has just closed: the pill takes no focus for a moment, so focus goes on into the page. */
  settling: boolean;
};

const ChromeContext = createContext<Chrome | null>(null);
const HasMiniPlayer = createContext(false);

/**
 * Focus back on what had it on the page before the sidebar opened, once the sidebar's tabs are
 * gone. Something that has left the page meanwhile is left to the focus engine.
 */
function returnFocus() {
  const target = focusMemory.last;
  requestAnimationFrame(() => {
    try {
      target?.requestTVFocus?.();
    } catch {
      // Gone from the screen: the focus engine picks the page's first item instead.
    }
  });
}

/** What a tab's screens tell the sidebar, and how they open it. */
export function useSidebarChrome(): Chrome | null {
  return useContext(ChromeContext);
}

/** The tab on screen, from the route: `(tabs)/(home)/…`. */
function useCurrentSidebarTab() {
  const segments: readonly string[] = useSegments();
  return {
    tab: sidebarTabs.find(item => item.route === segments[1]) ?? sidebarTabs[1],
    // Not a page pushed over the tab's first one, such as (tabs)/(home)/album/[id], nor a modal over the tabs.
    atRoot: segments[0] === '(tabs)' && (segments.length <= 2 || segments[2] === 'index'),
  };
}

/**
 * The sidebar's state for the tabs, and Menu on a tab's first page (`sidebarMenuPress`): it
 * scrolls the page back to its top, then opens the sidebar; with the sidebar open it collapses
 * it and gives focus back to what had it on the page. The pill and the panel themselves are drawn
 * by each tab's first screen (`TabRoot`): the focus engine only reaches what lies inside the screen on show.
 */
export function SidebarProvider({ children }: { children: ReactNode }) {
  const { atRoot } = useCurrentSidebarTab();
  const [scrolled, setScrolled] = useState(false);
  const [menuOwned, setMenuOwner] = useState(false);
  const [isOpen, setOpen] = useState(false);
  const [settling, setSettling] = useState(false);
  const scrollToTop = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (isOpen) return;
    setSettling(true);
    const timer = setTimeout(() => setSettling(false), 600);
    return () => clearTimeout(timer);
  }, [isOpen]);
  // Leaving a tab's first page (a page pushed over it, a modal) closes the sidebar.
  useEffect(() => { if (!atRoot) setOpen(false); }, [atRoot]);

  // The app keeps the Menu key on a tab's first page, open or not, and while a screen owns Menu
  // too, so a press is never the system's (which leaves the app) while the sidebar hands Menu over
  // or takes it back. It is asked for again whenever what Menu does changes, as the native side
  // may not be listening at launch.
  useEffect(() => {
    if (!atRoot) return;
    TVEventControl.enableTVMenuKey();
    return () => TVEventControl.disableTVMenuKey();
  }, [atRoot, isOpen, menuOwned, scrolled]);
  // Added again as the sidebar opens, so it is the newest listener and hears Menu before a
  // screen that owns it: an open sidebar closes before anything under it does.
  useEffect(() => {
    if (!atRoot) return;
    const listener = BackHandler.addEventListener('hardwareBackPress', () => {
      switch (sidebarMenuPress({ open: isOpen, owned: menuOwned, scrolled: scrolled && scrollToTop.current !== null })) {
        case 'close':
          setOpen(false);
          returnFocus();
          return true;
        case 'owner': return false;
        case 'scrollToTop':
          scrollToTop.current?.();
          return true;
        case 'open':
          setOpen(true);
          return true;
      }
    });
    return () => listener.remove();
  }, [atRoot, isOpen, menuOwned, scrolled]);

  const chrome = useMemo<Chrome>(() => ({
    scrolled,
    setScrolled,
    setScrollToTop: scroll => { scrollToTop.current = scroll; },
    setMenuOwner,
    isOpen,
    setOpen,
    settling,
  }), [isOpen, scrolled, settling]);
  return <ChromeContext.Provider value={chrome}>{children}</ChromeContext.Provider>;
}

/**
 * A tab's first screen: its content, the sidebar's pill at the top left (`pill={false}` for a
 * screen that places it itself, such as a page that scrolls it away, or has none, like Now
 * Playing), and the sidebar's panel over it while open.
 */
export function TabRoot({ children, pill = true, hideMiniPlayer = false }: {
  children: ReactNode; pill?: boolean; hideMiniPlayer?: boolean;
}) {
  const chrome = useSidebarChrome();
  const { tab, atRoot } = useCurrentSidebarTab();
  const focused = useIsFocused();
  const [miniFocused, setMiniFocused] = useState(false);
  const [mini, setMini] = useState<ComponentRef<typeof Pressable> | null>(null);
  useEffect(() => { if (!mini) setMiniFocused(false); }, [mini]);
  const showMini = focused && atRoot && !hideMiniPlayer && !chrome?.isOpen && !chrome?.scrolled && tab.route !== 'now-playing';
  return <View style={styles.root}>
    <HasMiniPlayer.Provider value={showMini && !!mini}>
      {children}
      {pill && <SidebarPill />}
    </HasMiniPlayer.Provider>
    {showMini && <MiniPlayerPill ref={setMini} onFocusChange={setMiniFocused} focusable={!chrome?.settling} />}
    {showMini && mini && !miniFocused && !chrome?.settling && <TVFocusGuideView destinations={[mini]} style={[styles.upGuide, styles.rightGuide]} />}
    <SidebarPanel />
  </View>;
}

/**
 * The collapsed sidebar: a small glass pill naming the tab, at the top left of a tab's first
 * screen; moving up onto it opens the sidebar. A page that scrolls puts it in its scroll view,
 * so it scrolls away with the page as the system's does.
 */
export function SidebarPill() {
  const chrome = useSidebarChrome();
  const onScreen = useIsFocused();
  const hasMini = useContext(HasMiniPlayer);
  const { tab } = useCurrentSidebarTab();
  const [pill, setPill] = useState<ComponentRef<typeof Pressable> | null>(null);
  const [shownAt] = useState(() => Date.now());
  if (!chrome || chrome.isOpen) return null;
  // Moving onto the pill opens the sidebar; landing on it first, on a page with nothing else to
  // focus (an empty Home), does not, and a click opens it there.
  // A tab left behind keeps its pill; focus that lands there while another tab shows (as the app
  // goes back to Now Playing by itself) opens nothing.
  const opened = () => {
    if (onScreen && focusClock.previous > shownAt) chrome.setOpen(true);
  };
  return <>
    {/* Split Up between the two header controls only while both can take focus. */}
    {pill && !chrome.settling && <TVFocusGuideView destinations={[pill]} style={[styles.upGuide, hasMini && styles.leftGuide]} />}
    <View style={styles.pillLayer}>
      <Focusable ref={setPill} accessibilityLabel={sidebarPillLabel(tab.label)} scale={1.06} focusable={!chrome.settling} remember={false}
        accessibilityRole="button" onFocus={opened} onPress={() => chrome.setOpen(true)}>
        {({ focused }) => <GlassPill isInteractive focused={focused} style={styles.pill}>
          <Icon name="chevron.left" size={20} color={focused ? colors.onFocused : colors.secondary} />
          <Icon name={tab.icon} size={26} color={focused ? colors.onFocused : colors.text} />
          <Text style={[styles.label, focused && styles.labelFocused]}>{tab.label}</Text>
        </GlassPill>}
      </Focusable>
    </View>
  </>;
}

/**
 * The open sidebar: a glass panel of the tabs over the dimmed screen, the current tab focused.
 * Choosing a tab switches to it; moving right goes back into the screen and closes it.
 */
export function SidebarPanel() {
  const chrome = useSidebarChrome();
  const focusedScreen = useIsFocused();
  const { tab } = useCurrentSidebarTab();
  const router = useRouter();
  const inside = useRef(0);
  const leaving = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (leaving.current) clearTimeout(leaving.current);
    inside.current = 0;
  }, [chrome?.isOpen, focusedScreen]);
  if (!chrome?.isOpen || !focusedScreen) return null;

  // The panel closes once focus has left all of its items, such as moving right into the screen.
  const entered = () => {
    inside.current += 1;
    if (leaving.current) clearTimeout(leaving.current);
  };
  const left = () => {
    inside.current = Math.max(0, inside.current - 1);
    if (leaving.current) clearTimeout(leaving.current);
    leaving.current = setTimeout(() => { if (inside.current === 0) chrome.setOpen(false); }, 80);
  };
  const choose = (name: string) => {
    chrome.setOpen(false);
    if (name !== tab.route) router.navigate(`/(tabs)/${name}` as Href);
  };
  return <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
    <View pointerEvents="none" style={styles.dim} />
    <GlassPanel style={styles.panel}>
      <TVFocusGuideView autoFocus trapFocusUp trapFocusDown trapFocusLeft style={styles.items}>
        <ProfileHeader onFocus={entered} onBlur={left} onPress={() => choose('settings')} />
        {sidebarTabs.map(item => {
          const current = item.route === tab.route;
          return <Focusable key={item.route} accessibilityLabel={item.label} accessibilityState={{ selected: current }}
            hasTVPreferredFocus={current} scale={1.04} remember={false} onFocus={entered} onBlur={left} onPress={() => choose(item.route)}
            liftStyle={({ focused }) => [styles.item, current && styles.itemCurrent, focused && styles.itemFocused]}>
            {({ focused }) => <>
              <View style={styles.itemIcon}><Icon name={item.icon} size={26} color={focused ? colors.onFocused : colors.text} /></View>
              <Text style={[styles.itemLabel, focused && styles.labelFocused]}>{item.label}</Text>
            </>}
          </Focusable>;
        })}
      </TVFocusGuideView>
    </GlassPanel>
  </View>;
}

/** Mount the activity query only while the drawer is open. */
function ProfileHeader({ onFocus, onBlur, onPress }: { onFocus: () => void; onBlur: () => void; onPress: () => void }) {
  const { state } = useAccount();
  const count = useListeningNow().length;
  if (state.status !== 'signedIn') return null;
  const name = state.user.displayName ?? state.user.username;
  const initial = Array.from(name.trim())[0]?.toLocaleUpperCase();
  const listening = count ? `${count} listening now` : null;
  return <Focusable accessibilityRole="button" accessibilityLabel={[name, state.server.name, listening, 'Settings'].filter(Boolean).join(', ')}
    scale={1.03} remember={false} onFocus={onFocus} onBlur={onBlur} onPress={onPress}
    liftStyle={({ focused }) => [styles.header, focused && styles.itemFocused]}>
    {({ focused }) => <>
      <View style={styles.avatar}><Text style={[styles.initial, focused && styles.labelFocused]}>{initial}</Text></View>
      <View style={styles.profile}>
        <Text numberOfLines={1} style={[styles.name, focused && styles.labelFocused]}>{name}</Text>
        <Text numberOfLines={1} style={[styles.detail, focused && styles.detailFocused]}>{state.server.name}</Text>
        {listening && <Text numberOfLines={1} style={[styles.listening, focused && styles.detailFocused]}>{listening}</Text>}
      </View>
      <Clock focused={focused} />
    </>}
  </Focusable>;
}

function Clock({ focused }: { focused: boolean }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(timer);
  }, []);
  return <Text style={[styles.clock, focused && styles.detailFocused]}>{now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</Text>;
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  upGuide: { position: 'absolute', top: tv.top - 12, left: 0, right: 0, height: 10 },
  leftGuide: { right: '50%' },
  rightGuide: { left: '50%' },
  pillLayer: { position: 'absolute', top: 60, left: tv.gutter, zIndex: 1 },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 12, height: 64, paddingHorizontal: 22, borderRadius: 32 },
  dim: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.5)' },
  panel: { position: 'absolute', top: 44, left: 60, width: 420 },
  items: { paddingHorizontal: 13, paddingTop: 14, paddingBottom: 22, gap: 2 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 14, height: 106, borderRadius: 24, paddingHorizontal: 14, marginBottom: 12 },
  avatar: { width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.accent + '42' },
  initial: { fontSize: 28, fontWeight: '600', color: colors.liked },
  profile: { flex: 1, gap: 1 },
  name: { fontSize: 25, fontWeight: '600', color: colors.text },
  detail: { fontSize: 20, color: colors.secondary },
  listening: { fontSize: 18, fontWeight: '500', color: colors.liked },
  detailFocused: { color: colors.onFocusedSecondary },
  clock: { fontSize: 20, color: colors.secondary, fontVariant: ['tabular-nums'] },
  item: { flexDirection: 'row', alignItems: 'center', height: 74, borderRadius: 37, paddingHorizontal: 24, gap: 13 },
  itemCurrent: { backgroundColor: 'rgba(255,255,255,0.15)' },
  itemFocused: { backgroundColor: colors.focused },
  itemIcon: { width: 26, alignItems: 'center' },
  itemLabel: { fontSize: 25, fontWeight: '500', color: colors.text },
  label: { fontSize: 27, fontWeight: '600', color: colors.text },
  labelFocused: { color: colors.onFocused },
});
