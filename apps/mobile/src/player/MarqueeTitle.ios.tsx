import MaskedViewClass from '@react-native-masked-view/masked-view';
import { LinearGradient } from 'expo-linear-gradient';
import { useEffect, useState, type ComponentType, type ReactElement } from 'react';
import { StyleSheet, Text, View, type TextProps, type ViewProps } from 'react-native';
import Animated, {
  cancelAnimation, Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withRepeat, withTiming,
} from 'react-native-reanimated';
import { useAppActive } from '../playback';
import { usePlayerShown } from './visibility';

const pauseMs = 2200;
const pointsPerSecond = 34;
const gap = 32;
const fade = 16;
/** The space between the cover and the first letter doubles as the mini-player's leading fade. */
export const miniTitleInset = 7;

type TitleProps = Pick<TextProps, 'style' | 'maxFontSizeMultiplier'> & { title: string; visible: boolean; mini?: boolean };

/** The title scrolls independently of the artist and the controls on either side. */
export function MarqueeTitle({ title, visible, mini = false, ...textProps }: TitleProps) {
  const reduceMotion = useReducedMotion();
  const [available, setAvailable] = useState(0);
  const [natural, setNatural] = useState(0);
  if (reduceMotion) return <Text {...textProps} numberOfLines={1}>{title}</Text>;

  const label = <Text {...textProps} numberOfLines={1} onLayout={event => setNatural(event.nativeEvent.layout.width)}>{title}</Text>;
  return <View onLayout={event => setAvailable(event.nativeEvent.layout.width)}>
    {visible && available > 0 && natural > available
      ? <ScrollingLine width={available} distance={natural + gap} visible={visible} mini={mini}>
        {label}
        <Text {...textProps} numberOfLines={1} accessible={false}>{title}</Text>
      </ScrollingLine>
      : <View style={styles.viewport}>{label}</View>}
  </View>;
}

function ScrollingLine({ width, distance, visible, mini, children }: {
  width: number; distance: number; visible: boolean; mini: boolean; children: ReactElement[];
}) {
  const expanded = usePlayerShown();
  const shown = visible && (mini ? !expanded : expanded);
  const active = useAppActive();
  const offset = useSharedValue(0);
  const slide = useAnimatedStyle(() => ({ transform: [{ translateX: offset.value }] }));

  // Both tab accessory sizes stay mounted. Restart on a width change so the one coming
  // into view starts at the first letter, even when the title overflows both sizes.
  useEffect(() => {
    if (!shown || !active) return;
    // The second copy lands exactly where the first began, ready for the next pause.
    const duration = Math.round(distance * 1000 / pointsPerSecond);
    offset.set(withRepeat(withDelay(pauseMs, withTiming(-distance, { duration, easing: Easing.inOut(Easing.sin) })), -1));
    return () => {
      cancelAnimation(offset);
      offset.set(0);
    };
  }, [active, distance, offset, shown, width]);

  // Fade into the gutter, keeping the first letter crisp at rest.
  const inset = mini ? miniTitleInset : fade;
  return <MaskedView style={{ marginLeft: -inset }} maskElement={mini ? miniEdges : edges}>
    <View style={[styles.viewport, { paddingLeft: inset }]}>
      <Animated.View style={[styles.strip, slide]}>{children}</Animated.View>
    </View>
  </MaskedView>;
}

const MaskedView = MaskedViewClass as unknown as ComponentType<ViewProps & { maskElement: ReactElement }>;

const styles = StyleSheet.create({
  // A scrolling row gives its children their full width in Yoga, without a touchable scroll view.
  viewport: { flexDirection: 'row', overflow: 'scroll' },
  strip: { flexDirection: 'row', gap },
  edges: { flex: 1, flexDirection: 'row' },
  fade: { width: fade },
  solid: { flex: 1, backgroundColor: '#000' },
});

const edgeMask = (leading: number) => <View style={styles.edges}>
  <LinearGradient colors={['transparent', '#000']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={{ width: leading }} />
  <View style={styles.solid} />
  <LinearGradient colors={['#000', 'transparent']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={styles.fade} />
</View>;
const edges = edgeMask(fade);
const miniEdges = edgeMask(miniTitleInset);
