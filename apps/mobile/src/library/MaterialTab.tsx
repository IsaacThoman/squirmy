import { useEffect, useImperativeHandle, useRef, useState, type ComponentRef, type ReactNode, type Ref } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, useWindowDimensions, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, {
  interpolate, interpolateColor, useAnimatedStyle, useSharedValue, withSpring, type SharedValue,
} from 'react-native-reanimated';
import { useIsFocused, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAccount } from '../account/AccountProvider';
import { useRealtime } from '../data/realtime';
import { displayFontScale } from '../fontScale';
import {
  AppBarTitle, Chip, Dialog, DropdownMenu, IconButton, LinearProgress, LoadingIndicator, SearchBar, SectionHeader, Text, TopAppBar, appBar, gutter, haptics, minTouchTarget, motion, state,
  useM3Colors, withAlpha, type MenuEntry,
} from '../material';
import { SystemBack } from '../systemBack';
import type { SearchHandle } from './BrowseControls';

/*
 * Android's tab chrome: Material 3 Expressive's large flexible top app bar, filter chips, the
 * search view and the page's FAB. Library.tsx draws these where `materialTabs` is true; on iOS
 * (`MaterialTab.ios.tsx`) every piece is nothing and the iOS title rows draw instead.
 */

/** Whether the tabs draw Material's chrome (Android) rather than the iOS title rows. */
export const materialTabs = true;

export { LoadingIndicator as MaterialLoadingIndicator };

/** The tabs' side margin: Material's 16 dp. */
export const tabGutter = gutter;

/** The scroll position a tab's top app bar follows, written by its list on the UI thread. */
export function useTabScroll(): SharedValue<number> | undefined {
  return useSharedValue(0);
}

export type TabAction = { icon: string; label: string; onPress: () => void; selected?: boolean };

/**
 * A tab's pinned top app bar: transparent over the page at the top, `surfaceContainer` once
 * content scrolls under it, with the small title fading in as the large one (`TabTitle`, the
 * first thing in the list) scrolls away. `onBack` gives a pushed page its back arrow.
 *
 * A tab's own page (no `onBack`) has its large title on the bar's row, beside the actions
 * (`TabTitle inline`), so the page starts with its content rather than an empty band: the bar
 * fills as soon as the list moves and its small title takes over in place.
 */
const noActions: readonly TabAction[] = [];

/** How far a tab's list scrolls before the bar over an inline title has filled. */
const inlineCollapse = 16;

/** The room the bar's actions and avatar take over an inline title. */
export function tabBarEnd(actions: number, account: boolean): number {
  return appBar.padding + (actions + (account ? 1 : 0)) * minTouchTarget + (account ? 4 : 0);
}

/** Keep the label, even on a narrow phone with Back, Like, Download and More in the bar.
 * The bar edges, title padding and chip margins take 8 dp each. "Offline" in labelLarge
 * is 45 dp at 1×, rounded up a little for Android's pixel rounding. */
function offlineChipLayout(width: number, fontScale: number) {
  const room = width - 4 * minTouchTarget - 24;
  const maxFontSizeMultiplier = Math.max(1, Math.min(2, (room - 18) / 46));
  const label = Math.ceil(46 * Math.min(fontScale, maxFontSizeMultiplier));
  // Padding and border take 18 dp on a compact chip. Drop the icon and gap last.
  const compact = fontScale > displayFontScale || label + 52 > room;
  const icon = label + 40 <= room ? 'wifi.slash' : undefined;
  return { compact, icon, maxFontSizeMultiplier, width: label + (icon ? compact ? 40 : 52 : 18) };
}

/** The large title scrolls separately from the pinned actions. Give it a row of its own
 * when even "Library" would have to break inside a word beside them. */
function useTitleEnd(endRoom: number) {
  const { offline } = useRealtime();
  const { width, fontScale } = useWindowDimensions();
  if (!offline) return endRoom;
  // Allow for the larger end margin when the chip is last in the bar, plus an 8 dp gap.
  const end = endRoom + offlineChipLayout(width, fontScale).width + (gutter - appBar.padding) + 8;
  return width - gutter - end >= 128 * Math.min(fontScale, displayFontScale) ? end : null;
}

export function TabAppBar({ title, scrollY, actions = noActions, account, onBack, onLocalBack }: {
  title: string;
  scrollY: SharedValue<number> | undefined;
  actions?: readonly TabAction[];
  /** The signed-in user's avatar at the end, opening the account sheet. */
  account?: () => void;
  onBack?: () => void;
  /** A search field or folder is open inside this page. Back dismisses it before leaving. */
  onLocalBack?: () => void;
}) {
  const titleEnd = useTitleEnd(tabBarEnd(actions.length, Boolean(account)));
  return <>
    {onLocalBack && <TabBack onBack={onLocalBack} />}
    <TopAppBar title={title} variant="large" scrollY={scrollY} collapseAt={onBack || titleEnd === null ? undefined : inlineCollapse}
      navigation={onBack ? { accessibilityLabel: 'Back', onPress: onLocalBack ?? onBack } : undefined}
      actions={actions.map(action => ({ icon: action.icon, accessibilityLabel: action.label, onPress: action.onPress, selected: action.selected }))}
      trailing={<><OfflineMark labelled last={!account} />{account ? <AccountButton onPress={account} /> : null}</>} />
  </>;
}

/** A hidden tab or a page under a pushed detail must leave Back to the visible screen. */
function TabBack({ onBack }: { onBack: () => void }) {
  const focused = useIsFocused();
  return <SystemBack enabled={focused} onBack={onBack} />;
}

/**
 * Says the server cannot be reached, among the app bar's actions. `labelled`, in every page's
 * app bar, it is an "Offline" assist chip, as iOS says it in words; where there is no room for
 * it (Now Playing's top row) it is the symbol alone. Pressed, either explains in a dialog, with the way to the music that still plays.
 * `last` in its bar (nothing after it), the chip keeps the gutter from the screen's edge that a
 * button's own touch target gives it, rather than sitting against the edge.
 */
export function OfflineMark({ color, style, labelled = false, last = false }: { color?: string; style?: StyleProp<ViewStyle>; labelled?: boolean; last?: boolean } = {}) {
  const colors = useM3Colors();
  const router = useRouter();
  const { offline } = useRealtime();
  const { width, fontScale } = useWindowDimensions();
  const [open, setOpen] = useState(false);
  if (!offline) return null;
  const close = () => setOpen(false);
  const { compact, icon, maxFontSizeMultiplier } = offlineChipLayout(width, fontScale);
  return <>
    {labelled
      ? <Chip kind="assist" icon={icon} label="Offline" compact={compact} maxFontSizeMultiplier={maxFontSizeMultiplier}
        onPress={() => setOpen(true)} style={[styles.offlineChip, last && styles.offlineChipLast, style]} />
      : <IconButton icon="wifi.slash" accessibilityLabel="Offline" accessibilityHint="Says what plays without the server"
        color={color ?? colors.onSurfaceVariant} onPress={() => setOpen(true)} style={style} />}
    <Dialog visible={open} icon="wifi.slash" title="You're offline"
      text="Squirmy can't reach your server. Downloaded songs are saved for offline listening. Cached songs play now, but your phone may clear them to make space. The rest need a connection."
      actions={[{ label: 'Downloads', onPress: () => { close(); router.push('/downloads'); } }]}
      confirm={{ label: 'OK', onPress: close }}
      onDismiss={close} />
  </>;
}

/** A section's title in a tab (titleLarge, emphasized), with a text button at its end. */
export function TabSection({ title, actionLabel, onAction }: { title: string; actionLabel?: string; onAction?: () => void }) {
  return <SectionHeader title={title} actionLabel={actionLabel} onAction={onAction} />;
}

/**
 * The large title a tab's list starts with. Under a pushed page's bar (with its back arrow) it
 * is the large flexible bar's expanded title; on a tab's own page (`inline`) it sits on the bar's
 * row, clear of the bar's buttons at its end (`endRoom`, from `tabBarEnd`).
 */
export function TabTitle({ title, inline = false, endRoom = 0 }: { title: string; inline?: boolean; endRoom?: number }) {
  const { top } = useSafeAreaInsets();
  const titleEnd = useTitleEnd(endRoom);
  if (!inline) return <AppBarTitle title={title} variant="large" style={styles.title} />;
  const barBottom = top + appBar.small;
  return <View style={[styles.inlineTitle, { paddingTop: titleEnd === null ? barBottom : top, minHeight: barBottom, paddingEnd: titleEnd ?? gutter }]}>
    <Text variant="displaySmallEmphasized" accessibilityRole="header" maxFontSizeMultiplier={displayFontScale} numberOfLines={2} style={styles.tabTitle}>{title}</Text>
  </View>;
}

/** The signed-in user's initial in a `primaryContainer` circle, as Google's apps put the account at the top end. */
function AccountButton({ onPress }: { onPress: () => void }) {
  const colors = useM3Colors();
  const { state: account } = useAccount();
  const name = account.status === 'signedIn' ? (account.user.displayName?.trim() || account.user.username.trim()) : '';
  return <Pressable accessibilityRole="button" accessibilityLabel="Account" onPress={onPress} hitSlop={4}
    android_ripple={{ color: withAlpha(colors.onSurface, state.pressed * 1.6), borderless: true, radius: 24 }}
    style={styles.account}>
    <View style={[styles.avatar, { backgroundColor: colors.primaryContainer }]}>
      <Text variant="titleSmallEmphasized" color={colors.onPrimaryContainer} allowFontScaling={false}>{[...name][0]?.toUpperCase() ?? '?'}</Text>
    </View>
  </Pressable>;
}

/** A group of filter chips; with a `title`, it is a second row under the first, its title (labelLarge) before its chips. */
export type ChipGroup<T extends string> = { title?: string; options: readonly T[] };

/**
 * A row of filter chips that scrolls sideways: at most one selected, and pressing the
 * selected one again clears it (`onChange(null)`), as YouTube Music's library filters do. The
 * selected chip is scrolled fully into view whenever it changes or the row appears, so the
 * row never hides what is in force behind its edge. A titled group (Search's "Words in songs":
 * Lyrics, Credits) is a row of its own under it, led by its title, rather than a label wedged
 * into the scrolling row where it read as a disabled chip.
 */
export function FilterChips<T extends string>({ groups, value, onChange, label = String, style }: {
  groups: readonly ChipGroup<T>[];
  value: T | null;
  onChange: (option: T | null) => void;
  label?: (option: T) => string;
  style?: object;
}): ReactNode {
  const colors = useM3Colors();
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  // Where each group and chip sits (a chip's x is within its group), and the row's own width and scroll.
  const groupX = useRef(new Map<number, number>());
  const chips = useRef(new Map<T, { group: number; x: number; width: number }>());
  const rowFrame = useRef({ width: 0, x: 0, content: 0 });
  // Which edges have chips beyond them: only those fade (React Native's fading edge is otherwise
  // drawn at full strength at both ends, over the first chip at rest and the last at the end).
  const [beyond, setBeyond] = useState({ start: false, end: false });
  const measureEdges = () => {
    const { width, x, content } = rowFrame.current;
    const start = x > 1;
    const end = content - width - x > 1;
    setBeyond(edges => edges.start === start && edges.end === end ? edges : { start, end });
  };
  const reveal = (animated: boolean) => {
    const chip = value === null ? undefined : chips.current.get(value);
    const start = chip && groupX.current.get(chip.group);
    if (!chip || start === undefined || !rowFrame.current.width) return;
    const left = start + chip.x - gutter;
    const right = start + chip.x + chip.width + gutter;
    const { x, width } = rowFrame.current;
    if (left < x) scroller.current?.scrollTo({ x: Math.max(0, left), animated });
    else if (right > x + width) {
      // Scrolled just far enough, the row would cut a chip at its start ("ylists"): go on to
      // the next chip's start instead, so the row starts on a whole chip, its gutter before it.
      const edges = [...chips.current.values()].map(other => (groupX.current.get(other.group) ?? 0) + other.x - gutter).sort((a, b) => a - b);
      const whole = edges.find(edge => edge >= right - width) ?? right - width;
      scroller.current?.scrollTo({ x: Math.min(whole, left), animated });
    }
  };
  const revealOnLayout = useRef(true);
  // Only when the choice changes, with what is known of the layout then.
  const latestReveal = useRef(reveal);
  latestReveal.current = reveal;
  useEffect(() => latestReveal.current(true), [value]);
  const laidOut = () => {
    if (!revealOnLayout.current || value === null || !chips.current.has(value)) return;
    revealOnLayout.current = false;
    reveal(false);
  };
  const renderChip = (option: T, index: number, measured: boolean) => <View key={option} style={styles.chipSlot} onLayout={measured ? event => {
    const { x, width } = event.nativeEvent.layout;
    chips.current.set(option, { group: index, x, width });
    laidOut();
  } : undefined}>
    <Chip kind="filter" compact label={label(option)} selected={option === value} onPress={() => onChange(option === value ? null : option)} />
  </View>;
  const row = <ScrollView ref={scroller} horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
    onLayout={event => { rowFrame.current.width = event.nativeEvent.layout.width; laidOut(); measureEdges(); }}
    onContentSizeChange={width => { rowFrame.current.content = width; measureEdges(); }}
    onScroll={event => { rowFrame.current.x = event.nativeEvent.contentOffset.x; measureEdges(); }} scrollEventThrottle={32}
    // A chip cut by an edge fades out over most of its width rather than stopping flat, so the row
    // reads as one that scrolls. An edge fades only while there is more beyond it: at rest the
    // first chip starts whole on the gutter, and scrolled to the end the last ends whole.
    fadingEdgeLength={{ start: beyond.start ? edgeFade : 0, end: beyond.end ? edgeFade : 0 }}
    style={style} contentContainerStyle={styles.chips}>
    {groups.map((group, index) => group.title ? null : <View key={index} style={styles.chipGroup}
      onLayout={event => { groupX.current.set(index, event.nativeEvent.layout.x); laidOut(); }}>
      {group.options.map(option => renderChip(option, index, true))}
    </View>)}
  </ScrollView>;
  if (!groups.some(group => group.title)) return row;
  return <View>
    {row}
    {groups.map((group, index) => group.title ? <View key={group.title} style={styles.titledChips}>
      <Text variant="labelLarge" color={colors.onSurfaceVariant} maxFontSizeMultiplier={displayFontScale} accessibilityRole="header">{group.title}</Text>
      {group.options.map(option => renderChip(option, index, false))}
    </View> : null)}
  </View>;
}

/**
 * One filter chip naming what is in force, opening an anchored menu of the choices under their
 * groups' headings (Material's filter chip with a menu). It is selected, in `secondaryContainer`,
 * while anything but `all` is chosen. Search's scope: a single chip never runs off the screen's
 * edge as a row of seven did, and the menu groups them as iOS's title menu does.
 */
export function ScopeChip<T extends string>({ groups, value, all, onChange, label = String, hint }: {
  groups: readonly ChipGroup<T>[];
  value: T;
  /** The choice that narrows nothing: the chip is unselected on it. */
  all: T;
  onChange: (option: T) => void;
  label?: (option: T) => string;
  hint: string;
}): ReactNode {
  const anchor = useRef<ComponentRef<typeof View>>(null);
  const [open, setOpen] = useState(false);
  const entries = groups.flatMap(group => group.options.map((option, index): MenuEntry => ({
    title: label(option), selected: option === value, heading: index === 0 ? group.title : undefined,
    onPress: () => { haptics.segmentTick(); onChange(option); },
  })));
  return <View ref={anchor} collapsable={false} style={styles.scope}>
    <Chip kind="filter" menu label={label(value)} selected={value !== all} accessibilityLabel={`${hint}, ${label(value)}`}
      onPress={() => setOpen(true)} />
    <DropdownMenu anchor={anchor} visible={open} onDismiss={() => setOpen(false)} entries={entries} />
  </View>;
}

/** How soon after the search view closes a focus on its field is Android's, handing the cleared focus back. */
const refocusMs = 400;

/**
 * How far a chip row's cut chip fades out: three and a half gutters, most of a chip, so a chip
 * cut at either edge reads as faded rather than clipped (two gutters left its outline standing).
 */
const edgeFade = gutter * 3.5;

/**
 * Search's top: the large title over Material's search bar. Focusing the bar (or typing) opens
 * the search view: the title folds away, the bar spreads to the screen's edges as the header of
 * a full-screen view in `surfaceContainerHigh`, a back arrow leads it, and `children` (the scope
 * chips) show under it. Back, the arrow or the system back gesture, closes it and clears the
 * query. Away from it, the header tints `surfaceContainer` once results scroll under it.
 */
export function SearchViewHeader({ title, value, onChangeText, placeholder, active, onActiveChange, scrollY, inputRef, busy = false, children }: {
  title: string;
  value: string;
  onChangeText: (text: string) => void;
  placeholder: string;
  active: boolean;
  onActiveChange: (active: boolean) => void;
  scrollY: SharedValue<number> | undefined;
  inputRef?: Ref<SearchHandle>;
  /** Results are on their way: an indeterminate progress bar along the header's bottom. */
  busy?: boolean;
  children?: ReactNode;
}) {
  const colors = useM3Colors();
  const { top } = useSafeAreaInsets();
  const field = useRef<ComponentRef<typeof TextInput>>(null);
  const progress = useSharedValue(active ? 1 : 0);
  const titleHeight = useSharedValue(0);
  useEffect(() => {
    progress.value = withSpring(active ? 1 : 0, motion.spatial.default);
  }, [active, progress]);
  // While the view is open, back closes it rather than leaving the tab; not while a page pushed over Search is in front.
  const focused = useIsFocused();
  useImperativeHandle(inputRef, () => ({
    focus: () => field.current?.focus(),
    blur: () => field.current?.blur(),
    setText: onChangeText,
  }), [onChangeText]);
  // When the view closes. Out of touch mode (keys were pressed), Android hands the focus the field
  // lets go of to the first focusable view, which is the field again: that focus must not open the
  // view straight back up, or back could never close it.
  const closedAt = useRef(0);
  const close = () => {
    closedAt.current = Date.now();
    field.current?.blur();
    onChangeText('');
    onActiveChange(false);
  };
  const onFocus = () => {
    if (Date.now() - closedAt.current > refocusMs) onActiveChange(true);
  };
  // The scope and the progress bar go with what is searched: in the view, and under the collapsed
  // bar while it still holds a query (after the tab was left).
  const searched = active || value.length > 0;
  const surface = colors.surface;
  const scrolledColor = colors.surfaceContainer;
  const viewColor = colors.surfaceContainerHigh;
  const header = useAnimatedStyle(() => {
    const open = Math.min(1, Math.max(0, progress.value));
    const scrolled = interpolate(scrollY?.value ?? 0, [0, 12], [0, 1], 'clamp');
    return {
      backgroundColor: open > 0.01 ? interpolateColor(open, [0, 1], [interpolateColor(scrolled, [0, 1], [surface, scrolledColor]), viewColor])
        : interpolateColor(scrolled, [0, 1], [surface, scrolledColor]),
    };
  });
  // The bar rises over the title rather than the title's box shrinking: text laid out in a box
  // shorter than itself measures as nothing, and the title then came back blank.
  const titleBox = useAnimatedStyle(() => {
    const open = Math.min(1, Math.max(0, progress.value));
    return { marginBottom: -titleHeight.value * open, opacity: interpolate(open, [0, 0.5], [1, 0], 'clamp') };
  });
  const bar = useAnimatedStyle(() => {
    const open = Math.min(1, Math.max(0, progress.value));
    return { marginHorizontal: gutter * (1 - open), borderRadius: 28 * (1 - open), marginBottom: 8 * (1 - open) };
  });
  // Rows scrolled under the pinned header end at a divider, not a cut the tint alone hardly marks.
  const edge = useAnimatedStyle(() => {
    const open = Math.min(1, Math.max(0, progress.value));
    return { opacity: interpolate(scrollY?.value ?? 0, [0, 12], [0, 1], 'clamp') * (1 - open) };
  });
  return <Animated.View style={[styles.searchHeader, { paddingTop: top }, header]}>
    <SystemBack enabled={active && focused} onBack={close} />
    <Animated.View pointerEvents={active ? 'none' : 'auto'} importantForAccessibility={active ? 'no-hide-descendants' : 'auto'} style={titleBox}>
      <View onLayout={event => { titleHeight.value = event.nativeEvent.layout.height; }} style={styles.searchTitle}>
        <Text variant="displaySmallEmphasized" accessibilityRole="header" maxFontSizeMultiplier={displayFontScale} numberOfLines={1} style={[styles.flex, styles.tabTitle]}>{title}</Text>
        <OfflineMark labelled last />
      </View>
    </Animated.View>
    <Animated.View style={[styles.searchBar, { backgroundColor: colors.surfaceContainerHigh }, bar]}>
      <SearchBar inputRef={field} value={value} onChangeText={onChangeText} placeholder={placeholder} onBack={close} backVisible={active}
        onFocus={onFocus} autoCorrect={false} autoCapitalize="none" accessibilityLabel={placeholder}
        style={styles.transparent} />
    </Animated.View>
    {searched ? <View style={[styles.searchScopes, { borderColor: colors.outlineVariant, backgroundColor: colors.surface }]}>{children}</View> : null}
    <Animated.View pointerEvents="none" style={[styles.edge, { backgroundColor: colors.outlineVariant }, edge]} />
    {searched ? <View pointerEvents="none" style={[styles.progress, !busy && styles.hidden]}><LinearProgress progress={null} /></View> : null}
  </Animated.View>;
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  title: { paddingBottom: 12 },
  offlineChip: { alignSelf: 'center', marginHorizontal: 4 },
  offlineChipLast: { marginEnd: gutter - appBar.padding },
  // Alone at the bar's end, on the page's 16 dp keyline.
  inlineTitle: { paddingStart: gutter, paddingBottom: 8, justifyContent: 'center' },
  // Let the line follow the capped title size even when Android keeps scaling lineHeight.
  tabTitle: { lineHeight: undefined, includeFontPadding: false },
  account: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center', marginEnd: 4 },
  avatar: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  // The scroll view clips hit slop. Keep the full target below the app bar.
  chipSlot: { minHeight: minTouchTarget, justifyContent: 'center' },
  chips: { paddingHorizontal: gutter, gap: 8, alignItems: 'center' },
  chipGroup: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  titledChips: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingHorizontal: gutter, paddingTop: 8 },
  searchHeader: { overflow: 'hidden' },
  // On the row a top app bar would take, as the other tabs' titles are.
  searchTitle: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingStart: gutter, paddingEnd: appBar.padding, minHeight: appBar.small, paddingBottom: 8 },
  searchBar: { overflow: 'hidden' },
  transparent: { backgroundColor: 'transparent' },
  progress: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  edge: { position: 'absolute', left: 0, right: 0, bottom: 0, height: StyleSheet.hairlineWidth },
  hidden: { opacity: 0 },
  searchScopes: { paddingVertical: 1, borderBottomWidth: StyleSheet.hairlineWidth },
  scope: { alignSelf: 'flex-start', marginHorizontal: gutter, minHeight: minTouchTarget, justifyContent: 'center' },
});
