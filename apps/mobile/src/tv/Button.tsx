import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { nativeTVButton } from '../../modules/tv-menu';
import { Icon } from '../ui';
import { Focusable } from './Focusable';
import { cleanA11yLabel } from './format';
import type { MenuAction } from './Menu';
import { colors, type } from './theme';

/** The native view, resolved once; null in a build without it. */
const NativeButton = nativeTVButton();

function spoken(label?: string) {
  return label ? cleanA11yLabel([label]) : undefined;
}

type Props = {
  label?: string;
  /** An SF Symbol. A button with an icon and no label is round. */
  icon?: string;
  /** What VoiceOver says, for a button without a label. */
  accessibilityLabel?: string;
  activeDot?: boolean;
  onPress: () => void;
  onLongPress?: () => void;
  disabled?: boolean;
  hasTVPreferredFocus?: boolean;
  /** Filled while resting, such as Play beside Shuffle. */
  prominent?: boolean;
  /** Shown in the accent color while resting, such as a filled heart. */
  active?: boolean;
  style?: StyleProp<ViewStyle>;
  onFocus?: () => void;
};

/**
 * The TV's button: a frosted platter that turns white with dark ink when focused and grows a
 * little, as the system's buttons do.
 */
export function Button({ label, icon, accessibilityLabel, activeDot, onPress, onLongPress, disabled, hasTVPreferredFocus, prominent, active, style, onFocus }: Props) {
  const round = !label;
  return <Focusable
    accessibilityRole="button"
    accessibilityLabel={spoken(accessibilityLabel ?? label)}
    accessibilityState={{ disabled }}
    onPress={disabled ? undefined : onPress}
    onLongPress={onLongPress}
    disabled={disabled}
    hasTVPreferredFocus={hasTVPreferredFocus}
    onFocusChange={focused => { if (focused) onFocus?.(); }}
    scale={round ? 1.12 : 1.07}
    style={style}
    liftStyle={({ focused }) => [
      styles.platter, round ? styles.round : styles.pill,
      { backgroundColor: focused ? colors.focused : prominent ? colors.platterStrong : colors.platter },
      disabled && styles.disabled,
    ]}
  >
    {({ focused }) => {
      const ink = focused ? colors.onFocused : active ? colors.liked : colors.text;
      return <>
        <View style={styles.content}>
          {icon && <Icon name={icon} size={round ? 34 : 30} color={ink} />}
          {label && <Text numberOfLines={1} style={[styles.label, { color: ink }]}>{label}</Text>}
        </View>
        {activeDot && <View pointerEvents="none" style={[styles.dot, focused && styles.dotFocused]} />}
      </>;
    }}
  </Focusable>;
}

const styles = StyleSheet.create({
  platter: { alignItems: 'center', justifyContent: 'center' },
  pill: { height: 76, minWidth: 200, paddingHorizontal: 40, borderRadius: 38 },
  round: { width: 76, height: 76, borderRadius: 38 },
  content: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  label: { ...type.callout, fontWeight: '600' },
  disabled: { opacity: 0.4 },
  dot: { position: 'absolute', alignSelf: 'center', bottom: 6, width: 6, height: 6, borderRadius: 3, backgroundColor: colors.text },
  dotFocused: { backgroundColor: colors.onFocused },
  nativePill: { height: 72, minWidth: 216 },
  nativeRound: { width: 66, height: 66 },
});

/**
 * A pill's width for its label, as React Native cannot measure a native button: the system's
 * padding, a symbol, and about 19 pt a character of its 29 pt type.
 */
function pillWidth(label: string, icon: boolean): number {
  return Math.max(216, 96 + label.length * 19 + (icon ? 44 : 0));
}

type SystemProps = {
  label?: string;
  icon?: string;
  accessibilityLabel?: string;
  activeDot?: boolean;
  prominent?: boolean;
  /** A toggle that is on, such as Shuffle: a lighter platter with dark ink while resting. */
  selected?: boolean;
  /** Ink while resting, such as a filled heart's accent. */
  tint?: string;
  disabled?: boolean;
  onPress?: () => void;
  /** A click opens this menu instead of pressing. */
  menu?: { actions: MenuAction[]; onAction: (id: string) => void };
  width?: number;
};

/**
 * The system's own button, with tvOS's focus motion; a round icon button without a label.
 * Builds without the native view fall back to `Button`.
 */
export function SystemButton({ label, icon, accessibilityLabel, activeDot, prominent, selected, tint, disabled, onPress, menu, width }: SystemProps) {
  const round = !label;
  if (!NativeButton) {
    return <Button label={label} icon={icon} accessibilityLabel={accessibilityLabel} activeDot={activeDot} prominent={prominent || selected} disabled={disabled}
      onPress={onPress ?? (() => undefined)} />;
  }
  return <NativeButton
    accessibilityLabel={spoken(accessibilityLabel ?? label)}
    title={label}
    systemImage={icon}
    prominent={prominent}
    activeDot={activeDot}
    selected={selected}
    accessibilityState={selected === undefined ? undefined : { selected }}
    tint={tint}
    enabled={!disabled}
    actions={menu?.actions}
    onButtonPress={onPress}
    onAction={event => menu?.onAction(event.nativeEvent.id)}
    style={round ? styles.nativeRound : [styles.nativePill, { width: width ?? pillWidth(label, Boolean(icon)) }]}
  />;
}
