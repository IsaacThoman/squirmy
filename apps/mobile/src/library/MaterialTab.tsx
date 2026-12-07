import { useEffect, useImperativeHandle, useRef, useState, type ComponentRef, type ReactNode, type Ref } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, {
  interpolate, interpolateColor, useAnimatedReaction, useAnimatedStyle, useSharedValue, withSpring, type SharedValue,
} from 'react-native-reanimated';
import { useIsFocused, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { useAccount } from '../account/AccountProvider';
import { useRealtime } from '../data/realtime';
import { displayFontScale } from '../fontScale';
import {
  AppBarTitle, Chip, Dialog, Fab, IconButton, LinearProgress, SearchBar, SectionHeader, Text, TopAppBar, appBar, gutter, motion, state, useM3Colors, withAlpha,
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
 */
const noActions: readonly TabAction[] = [];

export function TabAppBar({ title, scrollY, actions = noActions, account, onBack }: {
  title: string;
  scrollY: SharedValue<number> | undefined;
  actions?: readonly TabAction[];
  /** The signed-in user's avatar at the end, opening the account sheet. */
  account?: () => void;
  onBack?: () => void;
}) {
  return <TopAppBar title={title} variant="large" scrollY={scrollY}
    navigation={onBack ? { accessibilityLabel: 'Back', onPress: onBack } : undefined}
    actions={actions.map(action => ({ icon: action.icon, accessibilityLabel: action.label, onPress: action.onPress, selected: action.selected }))}
    trailing={<><OfflineMark />{account ? <AccountButton onPress={account} /> : null}</>} />;
}

/**
 * Says the server cannot be reached, among the app bar's actions. The symbol alone does not say
 * what that means, as iOS's "Offline" badge does in words, so pressed it explains in a dialog,
 * with the way to the music that still plays.
 */
export function OfflineMark({ color, style }: { color?: string; style?: StyleProp<ViewStyle> } = {}) {
  const colors = useM3Colors();
  const router = useRouter();
  const { offline } = useRealtime();
  const [open, setOpen] = useState(false);
  if (!offline) return null;
  const close = () => setOpen(false);
  return <>
    <IconButton icon="wifi.slash" accessibilityLabel="Offline" accessibilityHint="Says what plays without the server"
      color={color ?? colors.onSurfaceVariant} onPress={() => setOpen(true)} style={style} />
    <Dialog visible={open} icon="wifi.slash" title="You're offline"
      text="Squirmy can't reach your server. Music you downloaded and songs this phone kept from recent listening still play. The rest comes back when the server does."
      actions={[{ label: 'Downloads', onPress: () => { close(); router.push('/downloads'); } }]}
      confirm={{ label: 'OK', onPress: close }}
      onDismiss={close} />
  </>;
}

/** A section's title in a tab (titleLarge, emphasized), with a text button at its end. */
export function TabSection({ title, actionLabel, onAction }: { title: string; actionLabel?: string; onAction?: () => void }) {
  return <SectionHeader title={title} actionLabel={actionLabel} onAction={onAction} />;
}

/** The large title a tab's list starts with, under the room its app bar takes. */
export function TabTitle({ title }: { title: string }) {
  return <AppBarTitle title={title} variant="large" style={styles.title} />;
}

/** The signed-in user's initial in a `primaryContainer` circle, as Google's apps put the account at the top end. */
function AccountButton({ onPress }: { onPress: () => void }) {
  const colors = useM3Colors();
  const { state: account } = useAccount();
  const name = account.status === 'signedIn' ? account.user.username : '';
  return <Pressable accessibilityRole="button" accessibilityLabel="Account" onPress={onPress} hitSlop={4}
    android_ripple={{ color: withAlpha(colors.onSurface, state.pressed * 1.6), borderless: true, radius: 24 }}
    style={styles.account}>
    <View style={[styles.avatar, { backgroundColor: colors.primaryContainer }]}>
      <Text variant="titleSmallEmphasized" color={colors.onPrimaryContainer} maxFontSizeMultiplier={1}>{[...name][0]?.toUpperCase() ?? '?'}</Text>
    </View>
  </Pressable>;
}

/** A group of filter chips; with a `title`, a divider and the title come before its chips. */
export type ChipGroup<T extends string> = { title?: string; options: readonly T[] };

/**
 * One row of filter chips that scrolls sideways: at most one selected, and pressing the
 * selected one again clears it (`onChange(null)`), as YouTube Music's library filters do.
 */
export function FilterChips<T extends string>({ groups, value, onChange, label = String, style }: {
  groups: readonly ChipGroup<T>[];
  value: T | null;
  onChange: (option: T | null) => void;
  label?: (option: T) => string;
  style?: object;
}): ReactNode {
  const colors = useM3Colors();
  return <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
    style={style} contentContainerStyle={styles.chips}>
    {groups.map((group, index) => <View key={group.title ?? index} style={styles.chipGroup}>
      {group.title ? <>
        <View style={[styles.chipDivider, { backgroundColor: colors.outlineVariant }]} />
        <Text variant="labelMedium" color={colors.onSurfaceVariant} maxFontSizeMultiplier={displayFontScale} accessibilityRole="header">{group.title}</Text>
      </> : null}
      {group.options.map(option => <Chip key={option} kind="filter" label={label(option)} selected={option === value}
        onPress={() => onChange(option === value ? null : option)} />)}
    </View>)}
  </ScrollView>;
}

/**
 * The page's extended FAB, folding to its icon while the list scrolls down and unfolding as it
 * scrolls back up. The direction is read on the UI thread; React hears only when it flips.
 */
export function TabFab({ icon, label, onPress, scrollY }: { icon: string; label: string; onPress: () => void; scrollY: SharedValue<number> | undefined }) {
  const [expanded, setExpanded] = useState(true);
  const shown = useSharedValue(1);
  useAnimatedReaction(() => scrollY?.value ?? 0, (y, previous) => {
    if (previous === null) return;
    const next = y <= 24 || y < previous - 4 ? 1 : y > previous + 4 ? 0 : shown.value;
    if (next === shown.value) return;
    shown.value = next;
    scheduleOnRN(setExpanded, next === 1);
  });
  return <View pointerEvents="box-none" style={styles.fab}>
    <Fab icon={icon} label={label} accessibilityLabel={label} expanded={expanded} onPress={onPress} />
  </View>;
}

/** The room a list keeps under its last row for `TabFab`. */
export const fabClearance = 56 + 16;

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
  const close = () => {
    field.current?.blur();
    onChangeText('');
    onActiveChange(false);
  };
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
        <Text variant="displaySmallEmphasized" accessibilityRole="header" maxFontSizeMultiplier={displayFontScale} numberOfLines={1} style={styles.flex}>{title}</Text>
        <OfflineMark />
      </View>
    </Animated.View>
    <Animated.View style={[styles.searchBar, { backgroundColor: colors.surfaceContainerHigh }, bar]}>
      <SearchBar inputRef={field} value={value} onChangeText={onChangeText} placeholder={placeholder} onBack={close} backVisible={active}
        onFocus={() => onActiveChange(true)} autoCorrect={false} autoCapitalize="none" accessibilityLabel={placeholder}
        style={styles.transparent} />
    </Animated.View>
    {active ? <View style={[styles.searchScopes, { borderColor: colors.outlineVariant, backgroundColor: colors.surface }]}>{children}</View> : null}
    <Animated.View pointerEvents="none" style={[styles.edge, { backgroundColor: colors.outlineVariant }, edge]} />
    {active ? <View pointerEvents="none" style={[styles.progress, !busy && styles.hidden]}><LinearProgress progress={null} /></View> : null}
  </Animated.View>;
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  title: { paddingBottom: 12 },
  account: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center', marginEnd: 4 },
  avatar: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  chips: { paddingHorizontal: gutter, gap: 8, alignItems: 'center' },
  chipGroup: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  chipDivider: { width: 1, height: 24, marginHorizontal: 4 },
  fab: { position: 'absolute', right: 16, bottom: 16 },
  searchHeader: { overflow: 'hidden' },
  searchTitle: { flexDirection: 'row', alignItems: 'flex-end', gap: 12, paddingHorizontal: gutter, paddingTop: appBar.small, paddingBottom: 12 },
  searchBar: { overflow: 'hidden' },
  transparent: { backgroundColor: 'transparent' },
  progress: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  edge: { position: 'absolute', left: 0, right: 0, bottom: 0, height: StyleSheet.hairlineWidth },
  hidden: { opacity: 0 },
  searchScopes: { paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
});
