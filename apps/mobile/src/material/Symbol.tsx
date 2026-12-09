import { memo } from 'react';
import { StyleSheet, Text, type ColorValue, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import { useEasedColorValue } from './easedColor';
import { fonts } from './tokens';

/**
 * A Material Symbol (Rounded), by its name: `play_arrow`, `favorite`, `more_vert`. The bundled
 * font turns the name into the glyph (a ligature), so there is no codepoint table to keep, and
 * it is one native text view: cheap enough for every row of a long list. `filled` draws the
 * FILL 1 style, for a selected tab, a liked heart or an active toggle. Names are listed in
 * assets/fonts/MaterialSymbolsRounded.codepoints. Icons keep their size at any font scale, as
 * Material's do; the text beside them grows.
 */
export const Symbol = memo(function Symbol({ name, size = 24, color, filled = false, style }: {
  name: string;
  size?: number;
  color?: ColorValue;
  filled?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  return <Text
    allowFontScaling={false}
    accessible={false}
    importantForAccessibility="no"
    accessibilityElementsHidden
    numberOfLines={1}
    style={[styles.glyph, { fontFamily: filled ? fonts.symbolsFilled : fonts.symbols, fontSize: size, lineHeight: size, width: size, height: size, color }, style as StyleProp<TextStyle>]}>
    {name}
  </Text>;
});

const styles = StyleSheet.create({
  glyph: { textAlign: 'center', includeFontPadding: false, textAlignVertical: 'center', overflow: 'hidden' },
});

/**
 * `Symbol` whose colour eases into a new one on the UI thread (`useEasedColorValue`), for the
 * bottom chrome's icons, which change scheme with the page in front.
 */
export const EasedSymbol = memo(function EasedSymbol({ name, size = 24, color, filled = false }: {
  name: string;
  size?: number;
  color: string;
  filled?: boolean;
}) {
  const eased = useEasedColorValue(color);
  const tint = useAnimatedStyle(() => ({ color: eased.get() }));
  return <Animated.Text
    allowFontScaling={false}
    accessible={false}
    importantForAccessibility="no"
    accessibilityElementsHidden
    numberOfLines={1}
    style={[styles.glyph, { fontFamily: filled ? fonts.symbolsFilled : fonts.symbols, fontSize: size, lineHeight: size, width: size, height: size }, tint]}>
    {name}
  </Animated.Text>;
});
