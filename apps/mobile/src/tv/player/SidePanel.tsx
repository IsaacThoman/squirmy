import MaskedViewClass from '@react-native-masked-view/masked-view';
import { BlurView } from 'expo-blur';
import { LinearGradient } from 'expo-linear-gradient';
import { useIsFocused, useRouter } from 'expo-router';
import { useEffect, useRef, type ComponentRef, type ComponentType, type ReactElement, type ReactNode, type Ref } from 'react';
import { Animated, Pressable, ScrollView, StyleSheet, Text, View, type ViewProps } from 'react-native';
import { Icon } from '../../ui';
import { Focusable } from '../Focusable';
import { colors, type } from '../theme';
import { useMenuKey } from './useMenuKey';

const panelWidth = 760;
// The same native mask as the phone's queue. Let partial rows fade under the fixed header.
const MaskedView = MaskedViewClass as unknown as ComponentType<ViewProps & { maskElement: ReactElement }>;
export type PanelRowRef = ComponentRef<typeof Pressable> & { requestTVFocus?: () => void };

/** A glass panel at the side of Now Playing, as the system's own audio picker opens. A new `contentKey` starts its list from the top. */
export function SidePanel({ title, subtitle, contentKey, children }: { title: string; subtitle: string; contentKey?: string; children: ReactNode }) {
  const router = useRouter();
  // Menu closes the panel, back to Now Playing.
  useMenuKey(useIsFocused(), () => { if (router.canGoBack()) router.back(); });
  const appear = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.spring(appear, { toValue: 1, speed: 14, bounciness: 0, useNativeDriver: true }).start();
  }, [appear]);
  return <View style={panel.screen}>
    <Animated.View style={[panel.dim, { opacity: appear }]} />
    <Animated.View style={[panel.panel, { opacity: appear, transform: [{ translateX: appear.interpolate({ inputRange: [0, 1], outputRange: [80, 0] }) }] }]}>
      <BlurView tint="dark" intensity={90} style={StyleSheet.absoluteFill} />
      <View style={panel.wash} />
      <View style={panel.header}>
        <Text accessibilityRole="header" style={panel.title}>{title}</Text>
        <Text numberOfLines={3} style={panel.subtitle}>{subtitle}</Text>
      </View>
      <MaskedView style={panel.scroll} maskElement={listEdges}>
        <ScrollView key={contentKey} contentContainerStyle={panel.content}>
          {children}
        </ScrollView>
      </MaskedView>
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
  screen: { flex: 1 },
  dim: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.45)' },
  panel: { position: 'absolute', top: 60, bottom: 60, right: 60, width: panelWidth, borderRadius: 44, overflow: 'hidden' },
  // The blur darkened a little, with no tint of its own: the colour comes from what is under it.
  wash: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.18)' },
  header: { paddingHorizontal: 44, paddingTop: 44, paddingBottom: 16 },
  scroll: { flex: 1, marginBottom: 24 },
  content: { paddingHorizontal: 44, paddingTop: 24, paddingBottom: 36 },
  title: { ...type.title2 },
  subtitle: { ...type.body, color: colors.secondary, marginTop: 6 },
  rows: { marginHorizontal: -20, gap: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 24, paddingHorizontal: 20, paddingVertical: 16, borderRadius: 22 },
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
