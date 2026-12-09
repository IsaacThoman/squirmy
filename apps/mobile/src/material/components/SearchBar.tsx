import { useEffect, useImperativeHandle, useRef, useState, type ComponentRef, type ReactNode, type Ref } from 'react';
import { useIsFocused } from 'expo-router';
import { StyleSheet, TextInput, View, type StyleProp, type TextInputProps, type ViewStyle } from 'react-native';
import { useM3Colors } from '../MaterialTheme';
import { withAlpha } from '../scheme';
import { shape, type as typeScale } from '../tokens';
import { Icon } from '../../ui';
import { IconButton } from './IconButton';

/**
 * Material's search bar: a 56 dp pill in `surfaceContainerHigh` with a leading search icon (a
 * back arrow while focused, when `onBack` is given), the field itself (Android's own text
 * field, so selection handles, the keyboard and autofill behave natively) and a clear button
 * once there is text, or `trailing` (an avatar) while empty. The field lets go of focus (and its
 * keyboard) when its screen is no longer in front.
 */
export function SearchBar({ value, onChangeText, placeholder = 'Search', onBack, backVisible, trailing, inputRef, style, ...input }: Omit<TextInputProps, 'style'> & {
  value: string;
  onChangeText: (text: string) => void;
  placeholder?: string;
  /** Leaves search (shown as a back arrow while the field is focused). */
  onBack?: () => void;
  /** Shows the back arrow whether or not the field is focused (an open search view); by default only while focused. */
  backVisible?: boolean;
  trailing?: ReactNode;
  inputRef?: Ref<ComponentRef<typeof TextInput>>;
  style?: StyleProp<ViewStyle>;
}) {
  const colors = useM3Colors();
  const [focused, setFocused] = useState(false);
  const field = useRef<ComponentRef<typeof TextInput>>(null);
  useImperativeHandle(inputRef, () => field.current!, []);
  // Leaving the screen (another tab, a page pushed over it) leaves the field: its keyboard stayed
  // up over the next tab, typing into a field no longer on screen. Nor may the field take focus
  // again while its screen is away: once keys have been pressed (a hardware keyboard, a remote)
  // Android is out of touch mode, hands a cleared focus to the first focusable view it finds,
  // and that was this field on the hidden tab, bringing the keyboard up over Home with no field
  // to type in and no way for back to find it. A field that is not editable raises no keyboard and
  // takes no text.
  const shown = useIsFocused();
  useEffect(() => {
    if (!shown) field.current?.blur();
  }, [shown]);
  return <View style={[styles.bar, { backgroundColor: colors.surfaceContainerHigh }, style]}>
    {(backVisible ?? focused) && onBack
      // Not focusable: submitting the query would hand focus to the arrow, which then kept a grey
      // focus circle over the results.
      ? <IconButton icon="arrow.left" accessibilityLabel="Back" onPress={onBack} color={colors.onSurface} focusable={false} />
      : <View style={styles.leading}><Icon name="magnifyingglass" size={24} color={colors.onSurface} /></View>}
    <TextInput
      {...input}
      ref={field}
      value={value}
      onChangeText={onChangeText}
      placeholder={placeholder}
      placeholderTextColor={colors.onSurfaceVariant}
      selectionColor={withAlpha(colors.primary, 0.4)}
      cursorColor={colors.primary}
      selectionHandleColor={colors.primary}
      editable={shown && input.editable !== false}
      returnKeyType={input.returnKeyType ?? 'search'}
      onFocus={event => {
        setFocused(true);
        input.onFocus?.(event);
      }}
      onBlur={event => {
        setFocused(false);
        input.onBlur?.(event);
      }}
      style={[styles.input, { color: colors.onSurface }]}
    />
    {value
      ? <IconButton icon="xmark" accessibilityLabel="Clear search" onPress={() => onChangeText('')} />
      : trailing ?? <View style={styles.end} />}
  </View>;
}

const styles = StyleSheet.create({
  bar: { height: 56, borderRadius: shape.full, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4 },
  leading: { width: 48, alignItems: 'center' },
  input: { ...typeScale.bodyLarge, flex: 1, height: 56, paddingVertical: 0, textAlignVertical: 'center' },
  end: { width: 12 },
});
