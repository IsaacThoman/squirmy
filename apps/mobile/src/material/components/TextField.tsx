import { useEffect, useState, type ComponentRef, type ReactNode, type Ref } from 'react';
import { StyleSheet, TextInput, View, type StyleProp, type TextInputProps, type ViewStyle } from 'react-native';
import Animated, { interpolate, interpolateColor, useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { useM3Colors } from '../MaterialTheme';
import { withAlpha } from '../scheme';
import { motion, shape, type as typeScale } from '../tokens';
import { Text } from './Text';

/** The label's resting and floating sizes (bodyLarge to bodySmall), as Material's outlined field. */
const restingSize = typeScale.bodyLarge.fontSize;
const floatingSize = typeScale.bodySmall.fontSize;
const fieldHeight = 56;

/**
 * Material's outlined text field: a 56 dp field with 4 dp corners, a 1 dp `outline` border that
 * turns 2 dp `primary` while focused (`error` with an error), and a label that rests in the
 * field and floats into the border once it is focused or filled, on the fast effects spring on
 * the UI thread. Under it, `supporting` text or the `error`, and a character counter with
 * `maxLength`. The field is Android's own `TextInput`, so selection, the keyboard and autofill
 * behave natively. `trailing` goes at the end (a clear button, a unit).
 */
export function TextField({ label, value, onChangeText, supporting, error, trailing, inputRef, style, multiline, maxLength, counter = false, notch, ...input }: Omit<TextInputProps, 'style' | 'placeholder'> & {
  label: string;
  value: string;
  onChangeText: (text: string) => void;
  /** Help under the field. */
  supporting?: string;
  /** Replaces `supporting`, in `error`, and colours the field. */
  error?: string | null;
  trailing?: ReactNode;
  /** Show `value.length / maxLength` under the field. */
  counter?: boolean;
  /**
   * The colour under the field, which the floating label cuts its notch in the border with:
   * `surfaceContainerLow` (a sheet's) unless the field sits on another surface.
   */
  notch?: string;
  inputRef?: Ref<ComponentRef<typeof TextInput>>;
  style?: StyleProp<ViewStyle>;
}) {
  const colors = useM3Colors();
  const [focused, setFocused] = useState(false);
  const floated = focused || value.length > 0;
  const float = useSharedValue(floated ? 1 : 0);
  const focus = useSharedValue(focused ? 1 : 0);
  useEffect(() => {
    float.value = withSpring(floated ? 1 : 0, motion.effects.fast);
  }, [float, floated]);
  useEffect(() => {
    focus.value = withSpring(focused ? 1 : 0, motion.effects.fast);
  }, [focus, focused]);
  const accent = error ? colors.error : colors.primary;
  const rest = error ? colors.error : colors.onSurfaceVariant;
  const border = useAnimatedStyle(() => ({
    borderWidth: 1 + focus.value,
    borderColor: interpolateColor(focus.value, [0, 1], [error ? colors.error : colors.outline, accent]),
  }));
  // The label slides from the middle of the field to the border's line and shrinks, its
  // background the page's (a notch in the border), scaled from its leading edge.
  const labelStyle = useAnimatedStyle(() => ({
    color: interpolateColor(focus.value, [0, 1], [rest, accent]),
    transform: [
      { translateY: interpolate(float.value, [0, 1], [0, -fieldHeight / 2]) },
      { scale: interpolate(float.value, [0, 1], [1, floatingSize / restingSize]) },
    ],
  }));
  const help = error ?? supporting;
  const showCounter = counter && maxLength !== undefined;
  return <View style={style}>
    <Animated.View style={[styles.field, multiline && styles.multiline, border]}>
      <TextInput
        {...input}
        ref={inputRef}
        value={value}
        onChangeText={onChangeText}
        multiline={multiline}
        maxLength={maxLength}
        accessibilityLabel={input.accessibilityLabel ?? label}
        selectionColor={withAlpha(accent, 0.4)}
        cursorColor={accent}
        selectionHandleColor={accent}
        onFocus={event => {
          setFocused(true);
          input.onFocus?.(event);
        }}
        onBlur={event => {
          setFocused(false);
          input.onBlur?.(event);
        }}
        style={[styles.input, multiline && styles.multilineInput, { color: colors.onSurface }]}
      />
      {trailing ? <View style={styles.trailing}>{trailing}</View> : null}
      <View pointerEvents="none" style={[styles.labelSlot, multiline && styles.multilineLabelSlot]}>
        <Animated.Text numberOfLines={1} style={[styles.label, { backgroundColor: floated ? notch ?? colors.surfaceContainerLow : 'transparent' }, labelStyle]}>
          {label}
        </Animated.Text>
      </View>
    </Animated.View>
    {help || showCounter ? <View style={styles.supportingRow}>
      <Text variant="bodySmall" color={error ? colors.error : colors.onSurfaceVariant} style={styles.supporting}
        accessibilityLiveRegion={error ? 'polite' : 'none'}>{help ?? ''}</Text>
      {showCounter ? <Text variant="bodySmall" color={colors.onSurfaceVariant}>{`${value.length}/${maxLength}`}</Text> : null}
    </View> : null}
  </View>;
}

const styles = StyleSheet.create({
  field: { minHeight: fieldHeight, borderRadius: shape.extraSmall, flexDirection: 'row', alignItems: 'center' },
  multiline: { alignItems: 'flex-start' },
  input: { ...typeScale.bodyLarge, flex: 1, minHeight: fieldHeight, paddingHorizontal: 16, paddingVertical: 0, textAlignVertical: 'center' },
  multilineInput: { paddingVertical: 16, textAlignVertical: 'top' },
  trailing: { paddingRight: 4 },
  labelSlot: { position: 'absolute', left: 12, right: 12, top: 0, height: fieldHeight, justifyContent: 'center', alignItems: 'flex-start' },
  multilineLabelSlot: { height: fieldHeight },
  label: { ...typeScale.bodyLarge, paddingHorizontal: 4, transformOrigin: 'left' },
  supportingRow: { flexDirection: 'row', gap: 16, paddingHorizontal: 16, paddingTop: 4 },
  supporting: { flex: 1 },
});
