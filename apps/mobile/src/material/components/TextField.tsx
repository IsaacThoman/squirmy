import { useEffect, useImperativeHandle, useRef, useState, type ComponentRef, type Ref } from 'react';
import { StyleSheet, TextInput, View, type StyleProp, type TextInputProps, type ViewStyle } from 'react-native';
import Animated, { Easing, interpolate, interpolateColor, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';
import { Icon } from '../../ui';
import { useM3Colors } from '../MaterialTheme';
import { withAlpha } from '../scheme';
import { motion, shape, state, type as typeScale } from '../tokens';
import { IconButton } from './IconButton';
import { Text } from './Text';

/** `clear` empties the field without remounting it, so autofill still offers to save what was typed. */
export type TextFieldHandle = { focus: () => void; blur: () => void; clear: () => void };

export type TextFieldProps = Omit<TextInputProps, 'style' | 'placeholder' | 'editable' | 'ref'> & {
  /** The label: inside the empty field, floating onto its edge once focused or filled. Also the accessibility label. */
  label: string;
  /** Under the field: a hint, or (with `error`) what is wrong. */
  supportingText?: string | null;
  /** With `maxLength`, shows `length/maxLength` at the end of the supporting line. */
  counter?: boolean;
  /** Draws the field and its supporting text in `error`, with an error icon at the end. */
  error?: boolean;
  /** An SF Symbol name before the text. */
  leadingIcon?: string;
  /** An icon button at the end (a password's show/hide). The error icon takes its place while `error`. */
  trailing?: { icon: string; accessibilityLabel: string; onPress: () => void; selected?: boolean };
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  ref?: Ref<TextFieldHandle>;
};

const height = 56;
const labelScale = typeScale.bodySmall.fontSize / typeScale.bodyLarge.fontSize;
const easing = Easing.bezier(...motion.easing.emphasized as unknown as [number, number, number, number]);

/**
 * Material 3's filled text field, the app's one field style (sign-in, naming a playlist,
 * settings, the smart playlist editor), in React Native so it lays out, scrolls and autofills
 * like any other input (Android's autofill hints come from `autoComplete`): 56 dp on
 * `surfaceContainerHighest` with 4 dp top corners and an indicator line, the label moving from
 * the field to its top on a short emphasized tween (UI thread), the indicator thickening to 2 dp
 * in `primary` while focused, supporting text below, and the error state. `multiline` grows
 * downwards with its label resting on the first line; `counter` counts towards `maxLength`.
 */
export function TextField({
  label, supportingText, counter = false, error = false, leadingIcon, trailing, disabled = false, style, ref,
  value, defaultValue, onFocus, onBlur, multiline, maxLength, ...input
}: TextFieldProps) {
  const colors = useM3Colors();
  const field = useRef<ComponentRef<typeof TextInput>>(null);
  const [focused, setFocused] = useState(false);
  const [typed, setTyped] = useState((value ?? defaultValue ?? '').length);
  useImperativeHandle(ref, () => ({
    focus: () => field.current?.focus(),
    blur: () => field.current?.blur(),
    clear: () => { field.current?.clear(); setTyped(0); },
  }), []);
  const length = value?.length ?? typed;
  const filled = length > 0;
  const floated = focused || filled;
  const reduceMotion = useReducedMotion();
  const lift = useSharedValue(floated ? 1 : 0);
  // The field grows with the font size; the floated label follows its real height. A multiline
  // field's label rests on its first line, so it floats from there whatever the field's height.
  const box = useSharedValue(height);
  const focus = useSharedValue(focused ? 1 : 0);
  useEffect(() => {
    const timing = { duration: reduceMotion ? 0 : 150, easing };
    lift.value = withTiming(floated ? 1 : 0, timing);
    focus.value = withTiming(focused ? 1 : 0, timing);
  }, [floated, focused, focus, lift, reduceMotion]);

  const accent = error ? colors.error : colors.primary;
  const rest = disabled ? withAlpha(colors.onSurface, state.disabledContent) : error ? colors.error : colors.onSurfaceVariant;
  const edge = disabled ? withAlpha(colors.onSurface, 0.38) : error ? colors.error : colors.onSurfaceVariant;
  const leading = leadingIcon ? 52 : 16;

  const labelStyle = useAnimatedStyle(() => ({
    color: interpolateColor(focus.value, [0, 1], [rest, accent]),
    transform: [
      // Floated, the label's centre sits 16 dp inside the top.
      { translateY: interpolate(lift.value, [0, 1], [0, -box.value / 2 + 16]) },
      { scale: interpolate(lift.value, [0, 1], [1, labelScale]) },
    ],
  }));
  const borderStyle = useAnimatedStyle(() => ({
    borderColor: interpolateColor(focus.value, [0, 1], [edge, accent]),
    borderBottomWidth: 1 + focus.value,
  }));

  const showError = error && !trailing;
  const showCounter = counter && maxLength !== undefined;
  const container = disabled ? withAlpha(colors.onSurface, 0.04) : colors.surfaceContainerHighest;
  return <View style={[styles.wrap, style]}>
    <View onLayout={multiline ? undefined : event => { box.value = event.nativeEvent.layout.height; }} style={[styles.field, styles.shape, { backgroundColor: container }]}>
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.shape, borderStyle]} />
      {leadingIcon ? <View style={styles.leadingIcon}><Icon name={leadingIcon} size={24} color={colors.onSurfaceVariant} /></View> : null}
      <View pointerEvents="none" style={[styles.labelSlot, multiline && styles.firstLine, { left: leading }]}>
        <Animated.Text numberOfLines={1} style={[styles.label, labelStyle]}>
          {label}
        </Animated.Text>
      </View>
      <TextInput ref={field} {...input} value={value} defaultValue={defaultValue} editable={!disabled} multiline={multiline} maxLength={maxLength}
        accessibilityLabel={input.accessibilityLabel ?? label}
        accessibilityHint={supportingText ?? undefined}
        accessibilityState={{ disabled }}
        onChangeText={text => { setTyped(text.length); input.onChangeText?.(text); }}
        onFocus={event => { setFocused(true); onFocus?.(event); }}
        onBlur={event => { setFocused(false); onBlur?.(event); }}
        cursorColor={accent} selectionColor={withAlpha(accent, 0.4)} selectionHandleColor={accent}
        placeholderTextColor={colors.onSurfaceVariant}
        style={[styles.input, {
          color: disabled ? withAlpha(colors.onSurface, state.disabledContent) : colors.onSurface,
          paddingLeft: leading, paddingRight: trailing || showError ? 52 : 16,
          paddingTop: 24, paddingBottom: 8,
        }, multiline && styles.multilineInput]} />
      {trailing || showError ? <View style={styles.trailing}>
        {showError
          ? <Icon name="exclamationmark.circle.fill" size={24} color={colors.error} />
          : <IconButton icon={trailing!.icon} accessibilityLabel={trailing!.accessibilityLabel} onPress={trailing!.onPress}
            selected={trailing!.selected} color={colors.onSurfaceVariant} />}
      </View> : null}
    </View>
    {supportingText || showCounter ? <View style={styles.supportingRow}>
      <Text variant="bodySmall" color={error ? colors.error : colors.onSurfaceVariant} style={styles.supporting}
        accessibilityLiveRegion={error ? 'polite' : 'none'}>{supportingText ?? ''}</Text>
      {showCounter ? <Text variant="bodySmall" color={colors.onSurfaceVariant}>{`${length}/${maxLength}`}</Text> : null}
    </View> : null}
  </View>;
}

const styles = StyleSheet.create({
  wrap: { alignSelf: 'stretch' },
  field: { minHeight: height, justifyContent: 'center' },
  shape: { borderTopLeftRadius: shape.extraSmall, borderTopRightRadius: shape.extraSmall },
  leadingIcon: { position: 'absolute', left: 12, top: 0, bottom: 0, justifyContent: 'center' },
  labelSlot: { position: 'absolute', top: 0, bottom: 0, right: 16, justifyContent: 'center', alignItems: 'flex-start' },
  firstLine: { bottom: undefined, height },
  label: { ...typeScale.bodyLarge, transformOrigin: 'left center' },
  input: { ...typeScale.bodyLarge, minHeight: height, textAlignVertical: 'center' },
  multilineInput: { textAlignVertical: 'top' },
  trailing: { position: 'absolute', right: 4, top: 0, bottom: 0, justifyContent: 'center', alignItems: 'center', minWidth: 48 },
  supportingRow: { flexDirection: 'row', gap: 16, paddingHorizontal: 16, paddingTop: 4 },
  supporting: { flex: 1 },
});
