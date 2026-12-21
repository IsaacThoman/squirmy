import { BlurView } from 'expo-blur';
import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import { useFocusEffect, useIsFocused, useRouter, useSegments, type Href } from 'expo-router';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { BackHandler, Pressable, StyleSheet, Text, TVFocusGuideView, useTVEventHandler, View } from 'react-native';
import { useAccount } from '../account/AccountProvider';
import { BrandMark } from '../BrandMark';
import { Icon } from '../ui';
import { Focusable, focusClock, focusMemory } from './Focusable';
import { sidebarMenuPress } from './sidebarModel';
import { colors } from './theme';
import { acquireTVMenuKey, refreshTVMenuKey } from './tvMenuKey';

/** The tabs, in the sidebar's order, with their symbols. Route names are the folders in `tv-app/(tabs)`. */
export const sidebarTabs = [
  { route: '(search)', label: 'Search', icon: 'magnifyingglass' },
  { route: '(home)', label: 'Home', icon: 'house.fill' },
  { route: '(library)', label: 'Library', icon: 'music.note.square.stack.fill' },
  { route: 'now-playing', label: 'Now Playing', icon: 'play.circle.fill' },
  { route: 'settings', label: 'Settings', icon: 'gearshape.fill' },
] as const;

type SidebarActions = {
  /** A tab's first page scrolled away from its top: Menu scrolls it back before it opens the sidebar. */
  setScrolled: (scrolled: boolean) => void;
  /** The page on screen, which Menu scrolls back to its top. */
  setScrollToTop: (scroll: (() => void) | null) => void;
  /** A screen that handles Menu itself for now (an open panel), so the sidebar leaves it alone. */
  setMenuOwner: (owned: boolean) => void;
  setOpen: (open: boolean) => void;
};

type NavTimes = { up: number; left: number };

const navGraceMs = 600;

type Chrome = SidebarActions & {
  /** Whether the sidebar is open. */
  isOpen: boolean;
  /** The sidebar has just closed: the pill takes no focus for a moment, so focus goes on into the page. */
  settling: boolean;
  /** Timestamps of the last remote directional presses that may open the sidebar. */
  lastNav: { current: NavTimes };
};

const ChromeContext = createContext<Chrome | null>(null);
const ActionsContext = createContext<SidebarActions | null>(null);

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

/** Stable sidebar callbacks that do not change when the sidebar opens or closes. */
export function useSidebarActions(): SidebarActions | null {
  return useContext(ActionsContext);
}

/** The tab on screen, from the route: `(tabs)/(home)/…`. */
export function useCurrentSidebarTab() {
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
  const wasOpen = useRef(false);
  const scrollToTop = useRef<(() => void) | null>(null);
  const lastNav = useRef<NavTimes>({ up: 0, left: 0 });
  // Only open the sidebar on pill/edge focus after an actual directional key press so background
  // refetches or layout updates on launch can never pop the sidebar open on their own.
  useTVEventHandler(event => {
    if (event.eventType === 'up') lastNav.current.up = Date.now();
    else if (event.eventType === 'left') lastNav.current.left = Date.now();
  });
  useEffect(() => {
    if (isOpen) {
      wasOpen.current = true;
      setSettling(false);
      return;
    }
    if (!wasOpen.current) return;
    wasOpen.current = false;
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
    return acquireTVMenuKey();
  }, [atRoot]);
  useEffect(() => {
    if (atRoot) refreshTVMenuKey();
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

  const actions = useMemo<SidebarActions>(() => ({
    setScrolled,
    setScrollToTop: scroll => { scrollToTop.current = scroll; },
    setMenuOwner,
    setOpen,
  }), []);
  const chrome = useMemo<Chrome>(() => ({ ...actions, isOpen, settling, lastNav }), [actions, isOpen, settling]);
  return <ActionsContext.Provider value={actions}>
    <ChromeContext.Provider value={chrome}>{children}</ChromeContext.Provider>
  </ActionsContext.Provider>;
}

/**
 * A tab's first screen: its content, the sidebar's pill at the top left (`pill={false}` for a
 * screen that places it itself, such as a page that scrolls it away, or has none, like Now
 * Playing), and the sidebar's panel over it while open.
 */
export function TabRoot({ children, pill = true }: { children: ReactNode; pill?: boolean }) {
  return <View style={styles.root}>
    {children}
    {pill && <SidebarPill fixed />}
    <SidebarPanel />
  </View>;
}

/** Ignore UIKit's initial focus, background refetches, and focus left over from the previous tab. */
function useSidebarEntry(edge: 'up' | 'left' | 'both') {
  const chrome = useSidebarChrome();
  const onScreen = useIsFocused();
  const shownAt = useRef(Infinity);
  useFocusEffect(useCallback(() => {
    shownAt.current = Date.now();
    return () => { shownAt.current = Infinity; };
  }, []));
  const enabled = Boolean(onScreen && chrome && !chrome.isOpen && !chrome.settling);
  const openOnFocus = () => {
    if (!enabled || !(focusClock.previous > shownAt.current) || !focusMemory.last) return false;
    const now = Date.now();
    const nav = chrome!.lastNav.current;
    const recentUp = now - nav.up < navGraceMs;
    const recentLeft = now - nav.left < navGraceMs;
    const deliberate = edge === 'left' ? recentLeft : edge === 'up' ? recentUp : recentUp || recentLeft;
    if (!deliberate) return false;
    chrome?.setOpen(true);
    return true;
  };
  return { chrome, enabled, openOnFocus };
}

/** A scrolling pill can be off screen. Left from a shelf goes directly to the panel. */
export function SidebarEdgeTrigger({ hidden = false }: { hidden?: boolean }) {
  const { chrome, enabled, openOnFocus } = useSidebarEntry('left');
  if (!enabled || hidden) return null;
  const onFocus = () => {
    if (!openOnFocus()) returnFocus();
  };
  return <Focusable accessible={false} remember={false} shadow={false} scale={1} style={styles.leftGuide}
    onFocus={onFocus} onPress={() => chrome?.setOpen(true)}>{null}</Focusable>;
}

/**
 * The collapsed sidebar: a small glass pill naming the tab, at the top left of a tab's first
 * screen; moving up onto it opens the sidebar. A page that scrolls puts it in its scroll view,
 * so it scrolls away with the page as the system's does.
 */
export function SidebarPill({ hidden = false, fixed = false }: { hidden?: boolean; fixed?: boolean }) {
  const { chrome, enabled, openOnFocus } = useSidebarEntry(fixed ? 'both' : 'up');
  const { tab } = useCurrentSidebarTab();
  const [pill, setPill] = useState<ComponentRef<typeof Pressable> | null>(null);
  const [pillFocused, setPillFocused] = useState(false);
  const visible = !hidden && chrome && !chrome.isOpen;
  useEffect(() => {
    if (!visible || !enabled) setPillFocused(false);
  }, [visible, enabled]);
  if (!visible) return null;
  // Moving onto the pill opens the sidebar; landing on it first, on a page with nothing else to
  // focus (an empty Home), does not, and a click opens it there.
  return <>
    {pill && !pillFocused && enabled && <>
      <TVFocusGuideView destinations={[pill]} style={styles.upGuide} />
      {fixed && <TVFocusGuideView destinations={[pill]} style={styles.leftGuide} />}
    </>}
    <View style={styles.pillLayer}>
    <Focusable ref={setPill} accessibilityLabel={`${tab.label}, open the sidebar`} scale={1.06} focusable={!chrome.settling} remember={false}
      onFocusChange={setPillFocused} onFocus={openOnFocus} onPress={() => chrome.setOpen(true)}
      liftStyle={({ focused }) => [styles.pill, focused && styles.itemFocused]}>
      {({ focused }) => <>
        <Icon name="chevron.left" size={20} color={focused ? colors.onFocused : colors.secondary} />
        <Icon name={tab.icon} size={26} color={focused ? colors.onFocused : colors.text} />
        <Text style={[styles.label, focused && styles.labelFocused]}>{tab.label}</Text>
      </>}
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
  const { state: account } = useAccount();
  const { tab } = useCurrentSidebarTab();
  const router = useRouter();
  const inside = useRef(0);
  const leaving = useRef<ReturnType<typeof setTimeout> | null>(null);
  const visible = Boolean(chrome?.isOpen && focusedScreen);
  useEffect(() => {
    if (visible) return;
    inside.current = 0;
    if (leaving.current) {
      clearTimeout(leaving.current);
      leaving.current = null;
    }
  }, [visible]);
  useEffect(() => () => { if (leaving.current) clearTimeout(leaving.current); }, []);
  // Keep Right inside the panel until we can restore the page's actual focus. Otherwise
  // UIKit can first land on a different cover behind the panel, overwriting focusMemory.
  useTVEventHandler(event => {
    if (visible && event.eventType === 'right') {
      chrome?.setOpen(false);
      returnFocus();
    }
  });
  if (!chrome || !visible) return null;

  // Also close if UIKit transfers focus out of the panel independently of the remote.
  const entered = () => {
    inside.current += 1;
    if (leaving.current) {
      clearTimeout(leaving.current);
      leaving.current = null;
    }
  };
  const left = () => {
    inside.current = Math.max(0, inside.current - 1);
    if (leaving.current) clearTimeout(leaving.current);
    leaving.current = setTimeout(() => {
      leaving.current = null;
      if (inside.current === 0) chrome.setOpen(false);
    }, 80);
  };
  const choose = (name: string) => {
    inside.current = 0;
    if (leaving.current) {
      clearTimeout(leaving.current);
      leaving.current = null;
    }
    chrome.setOpen(false);
    if (name === tab.route) returnFocus();
    else router.navigate(`/(tabs)/${name}` as Href);
  };
  const user = account.status === 'signedIn' ? account.user : null;
  return <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
    <View pointerEvents="none" style={styles.dim} />
    <Glass style={styles.panel}>
      <TVFocusGuideView autoFocus trapFocusUp trapFocusDown trapFocusLeft trapFocusRight style={styles.items}>
        <View style={styles.header}>
          <View style={styles.avatar}><BrandMark size={50} /></View>
          <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75} style={styles.name}>{user?.displayName || user?.username || 'Squirmy'}</Text>
          <Clock />
        </View>
        {sidebarTabs.map(item => {
          const current = item.route === tab.route;
          return <Focusable key={item.route} accessibilityLabel={item.label} accessibilityState={{ selected: current }}
            hasTVPreferredFocus={current} scale={1.025} remember={false} onFocus={entered} onBlur={left} onPress={() => choose(item.route)}
            liftStyle={({ focused }) => [styles.item, current && styles.itemCurrent, focused && styles.itemFocused]}>
            {({ focused }) => <>
              <View style={styles.itemIcon}><Icon name={item.icon} size={26} color={focused ? colors.onFocused : colors.text} /></View>
              <Text style={[styles.itemLabel, focused && styles.labelFocused]}>{item.label}</Text>
            </>}
          </Focusable>;
        })}
      </TVFocusGuideView>
    </Glass>
  </View>;
}

/**
 * The system's Liquid Glass where tvOS has it (26 and later): its own material, rim and corner,
 * nothing drawn over or clipped from it. A dark blur with a hairline rim before.
 */
function Glass({ style, children }: { style: object; children: ReactNode }) {
  if (isLiquidGlassAvailable()) return <GlassView glassEffectStyle="regular" style={style}>{children}</GlassView>;
  return <BlurView intensity={80} tint="dark" style={[style, styles.blurFallback]}>{children}</BlurView>;
}

function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(timer);
  }, []);
  return <Text style={styles.clock}>{now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</Text>;
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  upGuide: { position: 'absolute', top: 50, left: 240, right: 0, height: 42 },
  leftGuide: { position: 'absolute', top: 140, bottom: 0, left: 0, width: 16 },
  pillLayer: { position: 'absolute', top: 60, left: 37, zIndex: 1 },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 12, height: 52, paddingHorizontal: 22, borderRadius: 26, backgroundColor: 'rgba(255,255,255,0.10)' },
  dim: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.5)' },
  // The system's sidebar: 355 wide, 37 from the corner, a 40 pt corner.
  panel: { position: 'absolute', top: 37, left: 37, width: 355, borderRadius: 40 },
  blurFallback: { overflow: 'hidden', borderWidth: 1, borderColor: 'rgba(255,255,255,0.14)', backgroundColor: 'rgba(36,36,38,0.55)' },
  items: { paddingHorizontal: 19, paddingTop: 23, paddingBottom: 26, gap: 2 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 9, height: 76, paddingHorizontal: 4, marginBottom: 14 },
  avatar: { width: 50, height: 50, borderRadius: 25, overflow: 'hidden' },
  name: { flex: 1, flexShrink: 1, fontSize: 25, fontWeight: '500', color: colors.text },
  clock: { fontSize: 20, color: colors.secondary },
  item: { flexDirection: 'row', alignItems: 'center', height: 74, borderRadius: 37, paddingHorizontal: 24, gap: 13 },
  itemCurrent: { backgroundColor: 'rgba(255,255,255,0.15)' },
  itemFocused: { backgroundColor: colors.focused },
  // The system's rows: a 26 pt symbol at 74, the label at 113, 25 pt medium.
  itemIcon: { width: 26, alignItems: 'center' },
  itemLabel: { fontSize: 25, fontWeight: '500', color: colors.text },
  label: { fontSize: 27, fontWeight: '600', color: colors.text },
  labelFocused: { color: colors.onFocused },
});
