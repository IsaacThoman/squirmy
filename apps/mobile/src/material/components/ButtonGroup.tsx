import { Children, useEffect, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { Icon } from '../../ui';
import { haptics } from '../haptics';
import { useM3Colors } from '../MaterialTheme';
import { withAlpha } from '../scheme';
import { buttonSizes, motion, state, type ButtonSize } from '../tokens';
import { Text } from './Text';

/**
 * A standard button group: buttons (`Button`, `IconButton`) in a row 12 dp apart, for related
 * actions such as a page's Play, Shuffle and Download. Each keeps its own shape morph.
 * (Compose also widens a pressed button by 15% at its neighbours' expense; that changes
 * layout every frame, so it is left out here.)
 */
export function ButtonGroup({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.group, style]}>{Children.toArray(children)}</View>;
}

export type GroupOption<K extends string> = { key: K; label?: string; icon?: string; accessibilityLabel?: string; disabled?: boolean };

type Position = 'only' | 'first' | 'middle' | 'last';

function Segment<K extends string>({ option, position, selected, size, look, fill, toggle, offColors, labelScale, onPress }: {
  option: GroupOption<K>; position: Position; selected: boolean; size: ButtonSize; look: 'connected' | 'segmented'; fill: boolean;
  toggle: boolean; offColors?: OffColors; labelScale?: number; onPress: () => void;
}) {
  const colors = useM3Colors();
  const spec = buttonSizes[size];
  const full = spec.height / 2;
  // Connected groups: outer corners full, inner 8 (4 while pressed, full when selected). Segmented buttons are one pill.
  const inner = look === 'segmented' ? 0 : 8;
  const innerPressed = look === 'segmented' ? 0 : 4;
  const innerSelected = look === 'segmented' ? 0 : full;
  const start = useSharedValue(position === 'first' || position === 'only' ? full : selected ? innerSelected : inner);
  const end = useSharedValue(position === 'last' || position === 'only' ? full : selected ? innerSelected : inner);
  const restStart = position === 'first' || position === 'only' ? full : selected ? innerSelected : inner;
  const restEnd = position === 'last' || position === 'only' ? full : selected ? innerSelected : inner;
  useEffect(() => {
    start.value = withSpring(restStart, motion.spatial.fast);
    end.value = withSpring(restEnd, motion.spatial.fast);
  }, [end, restEnd, restStart, start]);
  const corners = useAnimatedStyle(() => ({
    borderTopLeftRadius: start.value, borderBottomLeftRadius: start.value,
    borderTopRightRadius: end.value, borderBottomRightRadius: end.value,
  }));
  const disabled = option.disabled ?? false;
  const container = look === 'segmented'
    ? (selected ? colors.secondaryContainer : undefined)
    : (selected ? colors.primary : offColors?.container ?? colors.surfaceContainer);
  const content0 = look === 'segmented'
    ? (selected ? colors.onSecondaryContainer : colors.onSurface)
    : (selected ? colors.onPrimary : offColors?.content ?? colors.onSurfaceVariant);
  const content = disabled ? withAlpha(colors.onSurface, state.disabledContent) : content0;
  const icon = look === 'segmented' && selected ? 'checkmark' : option.icon;
  return <Animated.View style={[
    styles.segment,
    look === 'segmented' && { borderColor: colors.outline, borderWidth: 1, marginLeft: position === 'first' || position === 'only' ? 0 : -1 },
    { backgroundColor: container, minHeight: spec.height },
    corners,
  ]}>
    <Pressable
      disabled={disabled}
      onPressIn={() => {
        if (look === 'connected' && position !== 'first' && position !== 'only') start.value = withSpring(innerPressed, motion.effects.default);
        if (look === 'connected' && position !== 'last' && position !== 'only') end.value = withSpring(innerPressed, motion.effects.default);
      }}
      onPressOut={() => {
        start.value = withSpring(restStart, motion.effects.default);
        end.value = withSpring(restEnd, motion.effects.default);
      }}
      onPress={onPress}
      android_ripple={{ color: withAlpha(content0, state.pressed * 1.6), foreground: true }}
      accessibilityRole={look === 'segmented' ? 'radio' : toggle ? 'togglebutton' : 'button'}
      accessibilityLabel={option.accessibilityLabel ?? option.label}
      accessibilityState={toggle ? { checked: selected, disabled } : { selected, checked: selected, disabled }}
      // A button under 48 dp tall (extra small) still takes touches over 48.
      hitSlop={spec.height < 48 ? { top: (48 - spec.height) / 2, bottom: (48 - spec.height) / 2 } : undefined}
      style={[styles.segmentContent, { paddingHorizontal: fill ? 4 : look === 'segmented' ? 12 : spec.padding, gap: spec.gap }]}>
      {icon ? <Icon name={icon} size={look === 'segmented' ? 18 : spec.icon} color={content} filled={selected} /> : null}
      {option.label ? <Text variant={spec.label} color={content} numberOfLines={1} maxFontSizeMultiplier={labelScale}>{option.label}</Text> : null}
    </Pressable>
  </Animated.View>;
}

function position(index: number, count: number): Position {
  if (count === 1) return 'only';
  if (index === 0) return 'first';
  return index === count - 1 ? 'last' : 'middle';
}

/** The unselected buttons' container and content, where the default `surfaceContainer` would read as a hole (a coloured page in dark). */
type OffColors = { container: string; content: string };

type ChoiceProps<K extends string> = {
  options: readonly GroupOption<K>[];
  offColors?: OffColors;
  size?: ButtonSize;
  style?: StyleProp<ViewStyle>;
  /**
   * Share the group's width equally, whatever each label's length, so two groups of as many
   * options one above the other (the sleep timer's lengths) line up in columns.
   */
  fill?: boolean;
  /** The most the labels grow with the system text size, where a longer one would not fit its button. */
  labelScale?: number;
  accessibilityLabel?: string;
} & ({ multiple?: false; value: K | null; onChange: (value: K) => void } | { multiple: true; value: readonly K[]; onChange: (value: K[]) => void });

function Choices<K extends string>(props: ChoiceProps<K> & { look: 'connected' | 'segmented' }) {
  const { options, size = 's', style, fill = false, look, accessibilityLabel, offColors, labelScale } = props;
  // Filled, each option gets an exact equal share of the measured row. Flex alone isn't enough:
  // in a sheet, which lays its content out at most the screen's width, Yoga sizes the options by
  // their labels first, so "5 min" came out narrower than "10 min" and the rows' columns drifted.
  const [row, setRow] = useState(0);
  const gap = look === 'connected' ? styles.connected.gap : 0;
  const share = fill && row ? (row - gap * (options.length - 1)) / options.length : null;
  const isSelected = (key: K) => props.multiple ? props.value.includes(key) : props.value === key;
  const press = (key: K) => {
    haptics.segmentTick();
    if (props.multiple) props.onChange(isSelected(key) ? props.value.filter(item => item !== key) : [...props.value, key]);
    else props.onChange(key);
  };
  return <View accessibilityRole={props.multiple ? undefined : 'radiogroup'} accessibilityLabel={accessibilityLabel}
    onLayout={fill ? event => setRow(event.nativeEvent.layout.width) : undefined}
    style={[look === 'connected' ? styles.connected : styles.segmented, style]}>
    {options.map((option, index) => <View key={option.key} style={fill ? (share === null ? styles.fillItem : { width: share }) : undefined}>
      <Segment option={option} position={position(index, options.length)} selected={isSelected(option.key)}
        size={size} look={look} fill={fill} toggle={Boolean(props.multiple)} offColors={offColors} labelScale={labelScale} onPress={() => press(option.key)} />
    </View>)}
  </View>;
}

/**
 * Expressive's connected button group: a single or multiple choice of a few options (a view's
 * Songs, Albums and Artists; Shuffle and Repeat), 2 dp apart. The selected option fills and its
 * inner corners round off on a bouncy spring. Prefer it to `SegmentedButtons`. With `multiple`,
 * its buttons are toggle buttons, each on or off on its own.
 */
export function ConnectedButtonGroup<K extends string>(props: ChoiceProps<K>) {
  return <Choices {...props} look="connected" />;
}

/** The classic outlined segmented buttons (a checkmark on the selected one), for settings-style choices. */
export function SegmentedButtons<K extends string>(props: ChoiceProps<K>) {
  return <Choices {...props} look="segmented" size="s" />;
}

const styles = StyleSheet.create({
  group: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  connected: { flexDirection: 'row', alignItems: 'stretch', gap: 2 },
  segmented: { flexDirection: 'row', alignItems: 'stretch' },
  fillItem: { flex: 1 },
  segment: { overflow: 'hidden', justifyContent: 'center' },
  segmentContent: { flexGrow: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
});
