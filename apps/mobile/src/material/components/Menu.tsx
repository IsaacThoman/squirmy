import { useEffect, useRef, useState, type ComponentRef, type ReactNode, type RefObject } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';

type ViewType = ComponentRef<typeof View>;
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon } from '../../ui';
import { useM3Colors } from '../MaterialTheme';
import { withAlpha } from '../scheme';
import { elevation, gutter, motion, shape, state } from '../tokens';
import { BottomSheet, type ModalBottomSheetRef } from './Compose';
import { ListItem } from './ListItem';
import { Text } from './Text';

/**
 * One entry of a menu: `icon` an SF Symbol name; `destructive` draws it in `error`. `heading`
 * starts a group: an anchored menu draws a divider and the heading (labelLarge,
 * `onSurfaceVariant`) above the entry, as Material's grouped menus do.
 */
export type MenuEntry = { title: string; subtitle?: string; icon?: string; destructive?: boolean; selected?: boolean; heading?: string; onPress: () => void };

/**
 * A menu of any length as a modal bottom sheet (Compose's, with the drag handle and predictive
 * back): a title, an optional message, then one list item per entry. The sheet closes before
 * the entry's action runs, so an action that opens something else is not under it. This is
 * what `useMenuSheet` (src/MenuSheet.tsx) shows on Android: a song's or album's actions, a
 * sort order.
 */
export function MenuSheet({ title, message, entries, onClose }: { title: string; message?: string; entries: readonly MenuEntry[]; onClose: () => void }) {
  const colors = useM3Colors();
  const { height } = useWindowDimensions();
  const sheet = useRef<ModalBottomSheetRef>(null);
  const done = useRef(false);
  // The sheet animates away first; what was chosen runs once it has gone.
  const finish = (entry?: MenuEntry) => {
    if (done.current) return;
    done.current = true;
    onClose();
    entry?.onPress();
  };
  return <BottomSheet sheetRef={sheet} onDismiss={() => finish()}>
    <View style={styles.header}>
      <Text variant="titleMediumEmphasized" numberOfLines={2} accessibilityRole="header">{title}</Text>
      {message ? <Text variant="bodyMedium" color={colors.onSurfaceVariant}>{message}</Text> : null}
    </View>
    <ScrollView style={{ maxHeight: height * 0.6 }} contentContainerStyle={styles.rows}>
      {entries.map(entry => {
        const tone = entry.destructive ? colors.error : undefined;
        return <ListItem key={`${entry.title}\n${entry.subtitle ?? ''}`} headline={entry.title} supporting={entry.subtitle}
          headlineColor={tone} selected={entry.selected}
          leading={entry.icon ? { icon: entry.icon, color: tone ?? colors.onSurfaceVariant } : undefined}
          onPress={() => {
            const hiding = sheet.current?.hide();
            if (hiding) hiding.then(() => finish(entry), () => finish(entry));
            else finish(entry);
          }} />;
      })}
    </ScrollView>
  </BottomSheet>;
}

/**
 * An anchored menu (Expressive): a `surfaceContainerLow` panel with 16 dp corners and a level 2
 * shadow, 44 dp items with 20 dp icons, the selected item in `tertiaryContainer`. It opens from
 * its anchor on the fast spatial spring and fades out. For short choices tied to a control: a
 * sort order, a filter, a ⋯ button in a toolbar. Longer menus and song menus use `MenuSheet`.
 */
export function DropdownMenu({ anchor, visible, onDismiss, entries }: {
  /** The view it opens from (a `ref` on the button's wrapping `View`, `collapsable={false}`). */
  anchor: RefObject<ViewType | null>;
  visible: boolean;
  onDismiss: () => void;
  entries: readonly MenuEntry[];
}) {
  const colors = useM3Colors();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const [frame, setFrame] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
  const shown = useSharedValue(0);
  useEffect(() => {
    if (!visible) {
      setFrame(null);
      return;
    }
    anchor.current?.measureInWindow((x, y, width, height) => setFrame({ x, y, width, height }));
  }, [anchor, visible]);
  useEffect(() => {
    if (frame) shown.value = withSpring(1, motion.spatial.fast);
    else shown.value = 0;
  }, [frame, shown]);
  const panel = useAnimatedStyle(() => ({
    opacity: Math.min(1, shown.value * 2),
    transform: [{ scaleY: 0.6 + 0.4 * shown.value }],
  }));
  const close = (then?: () => void) => {
    shown.value = withTiming(0, { duration: motion.duration.short2 });
    onDismiss();
    then?.();
  };
  if (!visible || !frame) return null;
  const width = 224;
  const below = frame.y + frame.height + 4;
  const estimated = entries.length * 44 + 8 + entries.filter(entry => entry.heading).length * 49;
  const opensUp = below + estimated > window.height - insets.bottom - 48;
  // Start-aligned with the anchor; end-aligned when that would run off the screen.
  const fitsStart = frame.x + width <= window.width - gutter / 2;
  const left = Math.max(gutter / 2, fitsStart ? frame.x : frame.x + frame.width - width);
  const position = opensUp ? { bottom: window.height - frame.y + 4 } : { top: below };
  return <Modal transparent visible animationType="none" onRequestClose={() => close()} statusBarTranslucent navigationBarTranslucent>
    <Pressable style={StyleSheet.absoluteFill} accessibilityLabel="Close menu" onPress={() => close()} />
    <Animated.View style={[styles.menu, { left, width, backgroundColor: colors.surfaceContainerLow, transformOrigin: opensUp ? 'bottom' : 'top' }, position, panel]}>
      {entries.map((entry, index) => {
        const tone = entry.destructive ? colors.error : entry.selected ? colors.onTertiaryContainer : colors.onSurface;
        const item = <Pressable key={`${entry.title}${index}`} onPress={() => close(entry.onPress)} accessibilityRole="menuitem"
          accessibilityState={{ selected: entry.selected }}
          android_ripple={{ color: withAlpha(colors.onSurface, state.pressed * 1.6), foreground: true }}
          style={[styles.item, entry.selected && { backgroundColor: colors.tertiaryContainer, borderRadius: shape.medium }]}>
          {entry.icon ? <Icon name={entry.icon} size={20} color={entry.destructive ? colors.error : entry.selected ? colors.onTertiaryContainer : colors.onSurfaceVariant} filled={entry.selected} /> : null}
          <Text variant="bodyLarge" color={tone} numberOfLines={1} style={styles.itemText}>{entry.title}</Text>
          {entry.selected ? <Icon name="checkmark" size={20} color={colors.onTertiaryContainer} /> : null}
        </Pressable>;
        if (!entry.heading) return item;
        return <View key={`${entry.heading}${index}`}>
          <View style={[styles.divider, { backgroundColor: colors.outlineVariant }]} />
          <Text variant="labelLarge" color={colors.onSurfaceVariant} accessibilityRole="header" numberOfLines={1} style={styles.heading}>{entry.heading}</Text>
          {item}
        </View>;
      })}
    </Animated.View>
  </Modal>;
}

/** A trigger wrapper for `DropdownMenu`: a view the menu can measure. */
export function MenuAnchor({ anchorRef, children }: { anchorRef: RefObject<ViewType | null>; children: ReactNode }) {
  return <View ref={anchorRef} collapsable={false}>{children}</View>;
}

const styles = StyleSheet.create({
  header: { paddingHorizontal: 24, paddingBottom: 12, gap: 4 },
  rows: { paddingBottom: 8 },
  menu: { position: 'absolute', borderRadius: shape.large, paddingVertical: 4, paddingHorizontal: 4, elevation: elevation.level2, overflow: 'hidden' },
  item: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, overflow: 'hidden', borderRadius: shape.extraSmall },
  itemText: { flex: 1 },
  divider: { height: 1, marginVertical: 4, marginHorizontal: -4 },
  heading: { paddingHorizontal: 12, paddingTop: 8, paddingBottom: 12, minHeight: 40, textAlignVertical: 'center' },
});
