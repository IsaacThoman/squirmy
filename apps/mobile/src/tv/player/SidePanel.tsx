import MaskedViewClass from '@react-native-masked-view/masked-view';
import { LinearGradient } from 'expo-linear-gradient';
import { useIsFocused, useRouter } from 'expo-router';
import { useEffect, useRef, useState, type ComponentRef, type ComponentType, type ReactElement, type ReactNode, type Ref } from 'react';
import { Animated, Pressable, ScrollView, StyleSheet, Text, View, type ViewProps } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import { Icon } from '../../ui';
import { Focusable } from '../Focusable';
import { Glass } from '../Glass';
import { colors, type } from '../theme';
import { useMenuKey } from './useMenuKey';

const panelWidth = 760;
// The same native mask as the phone's queue. Let partial rows fade under the fixed header.
const MaskedView = MaskedViewClass as unknown as ComponentType<ViewProps & { maskElement: ReactElement }>;
export type PanelRowRef = ComponentRef<typeof Pressable> & { requestTVFocus?: () => void };

/** A glass panel at the side of Now Playing, as the system's own audio picker opens. A new `contentKey` starts its list from the top. */
export function SidePanel({ title, subtitle, contentKey, children }: { title: string; subtitle: string; contentKey?: string; children: ReactNode }) {
  const [height, setHeight] = useState<number>();
  return <TrailingPanel width={panelWidth} fit>
    <View style={panel.header}>
      <Text accessibilityRole="header" style={panel.title}>{title}</Text>
      <Text numberOfLines={3} style={panel.subtitle}>{subtitle}</Text>
    </View>
    <MaskedView style={[panel.scroll, { height }]} maskElement={listEdges}>
      <ScrollView key={contentKey} contentContainerStyle={panel.content} onContentSizeChange={(_, size) => setHeight(size)}>
        {children}
      </ScrollView>
    </MaskedView>
  </TrailingPanel>;
}

/** Keep Now Playing visible on the left. tvOS form sheets center even at a custom width. */
export function TrailingPanel({ width, children, fit }: { width: number; children: ReactNode; fit?: boolean }) {
  const router = useRouter();
  useMenuKey(useIsFocused(), () => { if (router.canGoBack()) router.back(); });
  const reduceMotion = useReducedMotion();
  const offset = useRef(new Animated.Value(reduceMotion ? 0 : 80)).current;
  useEffect(() => {
    if (reduceMotion) {
      offset.setValue(0);
      return;
    }
    const slide = Animated.spring(offset, { toValue: 0, speed: 14, bounciness: 0, useNativeDriver: true });
    slide.start();
    return () => slide.stop();
  }, [offset, reduceMotion]);
  return <View style={panel.screen}>
    <Animated.View style={[panel.panel, !fit && panel.fullHeight, { width, transform: [{ translateX: offset }] }]}>
      <Glass style={[panel.surface, !fit && panel.fullHeight]}>{children}</Glass>
    </Animated.View>
  </View>;
}

export function PanelRow({ title, subtitle, icon, value, active, busy, disabled, ref, onPress }: {
  title: string;
  subtitle?: string;
  icon: string;
  /** A setting's current value, at the end of the row. */
  value?: string;
  active?: boolean;
  busy?: boolean;
  disabled?: boolean;
  ref?: Ref<PanelRowRef>;
  onPress: () => void;
}) {
  // Keep a focus destination even when every device is offline.
  return <Focusable
    accessibilityLabel={[title, value, subtitle, active ? 'Selected' : null].filter(Boolean).join(', ')}
    accessibilityState={{ selected: active, disabled, busy }}
    onPress={disabled || busy ? undefined : onPress}
    ref={ref}
    hasTVPreferredFocus={Boolean(ref)}
    scale={disabled ? 1 : 1.03}
    shadow={!disabled}
    liftStyle={({ focused }) => [panel.row, focused && (disabled ? panel.rowUnavailable : panel.rowFocused)]}
  >
    {({ focused }) => {
      const highlighted = focused && !disabled;
      const ink = disabled ? colors.tertiary : highlighted ? colors.onFocused : colors.text;
      const selected = active && !focused && !disabled;
      return <>
        <View style={[panel.icon, highlighted && panel.iconFocused, selected && panel.iconActive]}>
          <Icon name={icon} size={34} color={selected ? colors.onFocused : ink} style={panel.deviceSymbol} />
        </View>
        <View style={panel.words}>
          <Text numberOfLines={1} style={[panel.rowTitle, { color: ink }]}>{title}</Text>
          {subtitle ? <Text numberOfLines={2} style={[panel.rowSubtitle, highlighted && panel.rowSubtitleFocused]}>{busy ? 'One moment…' : subtitle}</Text> : null}
        </View>
        {value && <Text style={[panel.value, highlighted && panel.rowSubtitleFocused]}>{value}</Text>}
        {active && <Icon name="checkmark" size={30} color={selected ? colors.accent : ink} />}
      </>;
    }}
  </Focusable>;
}

/** Shared with what a panel draws between its rows. */
export const panel = StyleSheet.create({
  screen: { flex: 1, padding: 37, alignItems: 'flex-end', backgroundColor: 'rgba(0,0,0,0.32)' },
  panel: { maxHeight: '100%' },
  fullHeight: { flex: 1 },
  surface: { flexShrink: 1, borderRadius: 44 },
  header: { paddingHorizontal: 44, paddingTop: 44, paddingBottom: 16 },
  scroll: { flexShrink: 1, marginBottom: 24 },
  content: { paddingHorizontal: 44, paddingTop: 24, paddingBottom: 36 },
  title: { ...type.title2 },
  subtitle: { ...type.body, color: colors.secondary, marginTop: 6 },
  rows: { marginHorizontal: -20, gap: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 24, paddingHorizontal: 20, paddingVertical: 16, borderRadius: 40 },
  rowFocused: { backgroundColor: colors.focused },
  rowUnavailable: { backgroundColor: colors.platterStrong },
  icon: { width: 68, height: 68, borderRadius: 34, backgroundColor: colors.platter, alignItems: 'center', justifyContent: 'center' },
  // Wide device symbols (`laptopcomputer`, `appletv.fill`, `airpods.pro`) shrink inside a square SymbolView box.
  deviceSymbol: { width: 48 },
  iconFocused: { backgroundColor: 'rgba(0,0,0,0.08)' },
  iconActive: { backgroundColor: colors.accent },
  words: { flex: 1, gap: 2 },
  rowTitle: { ...type.callout, fontWeight: '600', color: colors.text },
  rowSubtitle: { ...type.caption, color: colors.secondary },
  rowSubtitleFocused: { color: colors.onFocusedSecondary },
  value: { ...type.callout, color: colors.secondary },
});

const listEdges = <LinearGradient style={StyleSheet.absoluteFill} colors={['transparent', '#000', '#000', 'transparent']}
  locations={[0, 0.03, 0.96, 1]} />;
