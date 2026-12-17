import MaskedViewClass from '@react-native-masked-view/masked-view';
import { LinearGradient } from 'expo-linear-gradient';
import { useIsFocused } from 'expo-router';
import { useEffect, useState, type ComponentType, type ReactElement } from 'react';
import { StyleSheet, Text, View, type TextProps, type ViewProps } from 'react-native';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withTiming } from 'react-native-reanimated';
import { useTvAccessibility } from './appearance';

const MaskedView = MaskedViewClass as unknown as ComponentType<ViewProps & { maskElement: ReactElement }>;
const gap = 48;
const fade = 16;
const pointsPerSecond = 34;

type Props = Pick<TextProps, 'style' | 'maxFontSizeMultiplier'> & { children: string; active: boolean };

/** Only the focused line needs unconstrained measurement or an animation. */
export function MarqueeText({ active, children, ...props }: Props) {
  const { reduceMotion } = useTvAccessibility();
  const visible = useIsFocused();
  if (!visible || !active || reduceMotion) return <Text {...props} numberOfLines={1}>{children}</Text>;
  return <MeasuredLine key={children} {...props}>{children}</MeasuredLine>;
}

function MeasuredLine({ children, ...props }: Omit<Props, 'active'>) {
  const [width, setWidth] = useState(0);
  const [natural, setNatural] = useState(0);
  const distance = width && natural > width ? natural + gap : 0;
  const offset = useSharedValue(0);
  const slide = useAnimatedStyle(() => ({ transform: [{ translateX: offset.value }] }));
  useEffect(() => {
    if (!distance) return;
    const duration = Math.round(distance * 1000 / pointsPerSecond);
    offset.set(withRepeat(withDelay(900, withTiming(-distance, { duration, easing: Easing.linear })), -1));
    return () => {
      cancelAnimation(offset);
      offset.set(0);
    };
  }, [distance, offset, width]);

  // Yoga measures a horizontal scroll row at its natural width. The second copy takes
  // the first one's place exactly as the loop restarts, and is silent for VoiceOver.
  const label = <Text {...props} numberOfLines={1} style={[props.style, styles.natural]}
    onLayout={event => setNatural(event.nativeEvent.layout.width)}>{children}</Text>;
  return <View style={styles.frame} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
    {distance > 0 ? <MaskedView style={styles.mask} maskElement={edges}>
      <View style={[styles.viewport, styles.inset]}>
        <Animated.View style={[styles.strip, slide]}>
          {label}
          <Text {...props} numberOfLines={1} style={[props.style, styles.natural]} accessible={false}>{children}</Text>
        </Animated.View>
      </View>
    </MaskedView> : <View style={styles.viewport}>{label}</View>}
  </View>;
}

const styles = StyleSheet.create({
  frame: { flexShrink: 1, overflow: 'visible' },
  viewport: { flexDirection: 'row', overflow: 'scroll' },
  natural: { flexShrink: 0 },
  strip: { flexDirection: 'row', gap },
  mask: { marginLeft: -fade },
  inset: { paddingLeft: fade },
  edges: { flex: 1, flexDirection: 'row' },
  fade: { width: fade },
  solid: { flex: 1, backgroundColor: '#000' },
});

const edges = <View style={styles.edges}>
  <LinearGradient colors={['transparent', '#000']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={styles.fade} />
  <View style={styles.solid} />
  <LinearGradient colors={['#000', 'transparent']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={styles.fade} />
</View>;
