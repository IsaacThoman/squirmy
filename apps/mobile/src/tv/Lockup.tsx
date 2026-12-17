import type { Artwork as ArtworkInfo } from '@squirmy/contracts';
import { memo, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, { useAnimatedStyle, withSpring } from 'react-native-reanimated';
import { useTvAccessibility } from './appearance';
import { Artwork } from './Artwork';
import { ExplicitMark } from './ExplicitMark';
import { Focusable } from './Focusable';
import { createInkStyles, useInk } from './ink';
import { MarqueeText } from './MarqueeText';
import { colors, liftShadow, springs, tv, type } from './theme';

export type LockupProps = {
  artwork: ArtworkInfo | null | undefined;
  title: string;
  subtitle?: string;
  /** Artists are round, and their names centred under them. */
  circle?: boolean;
  size?: number;
  aspectHeight?: number;
  /** For a cover without artwork: its icon and the color behind it. */
  icon?: string;
  color?: string;
  /**
   * A cover drawn rather than loaded (a mosaic, Liked Songs' heart, a made cover), `size`
   * square, in place of `artwork`: it lifts with focus as the system's image does.
   */
  cover?: ReactNode;
  /** Music that does not play: faded, still selectable. */
  dim?: boolean;
  /** The explicit mark after the title. */
  explicit?: boolean;
  onPress: () => void;
  onLongPress?: () => void;
  hasTVPreferredFocus?: boolean;
  onFocus?: () => void;
  onFocusChange?: (focused: boolean) => void;
};

/**
 * A cover with its title and subtitle under it, the TV's tile. Focus lifts the cover with the
 * system's focus effect and moves the words down out of its way, as the system's lockups do.
 */
export const Lockup = memo(function Lockup({
  artwork, title, subtitle, circle, size = tv.tile, aspectHeight, icon, color, cover, dim, explicit, onPress, onLongPress, hasTVPreferredFocus, onFocus, onFocusChange,
}: LockupProps) {
  const styles = useStyles();
  const ink = useInk();
  const height = circle ? size : aspectHeight ?? size;
  const titleStyle = [styles.title, dim && styles.dimText, circle && styles.centredText];
  const { reduceMotion } = useTvAccessibility();
  return <Focusable
    accessibilityLabel={[title, subtitle, explicit && 'Explicit'].filter(Boolean).join(', ')}
    onPress={onPress}
    onLongPress={onLongPress}
    hasTVPreferredFocus={hasTVPreferredFocus}
    scale={1}
    shadow={false}
    onFocusChange={focused => {
      onFocusChange?.(focused);
      if (focused) onFocus?.();
    }}
    style={{ width: size }}
  >
    {({ focused }) => <>
      <CoverFrame focused={focused} drawn={Boolean(cover)} size={size} height={height} circle={circle} dim={dim}>
        {cover ?? <Artwork artwork={artwork} size={size} height={height} circle={circle} icon={icon} color={color} focusEffect={!reduceMotion} />}
      </CoverFrame>
      <Caption focused={focused} height={height}>
        <View style={[styles.titleLine, circle && styles.centredRow]}>
          {focused ? <MarqueeText active style={titleStyle}>{title}</MarqueeText>
            : <Text numberOfLines={1} style={[titleStyle, !dim && styles.resting]}>{title}</Text>}
          {explicit && <ExplicitMark size={24} color={ink.secondary} />}
        </View>
        {subtitle ? <Text numberOfLines={1} style={[styles.subtitle, circle && styles.centredText]}>{subtitle}</Text> : null}
      </Caption>
    </>}
  </Focusable>;
});

function Caption({ focused, height, children }: { focused: boolean; height: number; children: ReactNode }) {
  const { reduceMotion } = useTvAccessibility();
  const styles = useStyles();
  const shift = useAnimatedStyle(() => ({
    transform: [{ translateY: reduceMotion ? 0 : withSpring(focused ? Math.round(height * 0.075) : 0, springs.focusLift) }],
  }));
  return <Animated.View style={[styles.words, shift]}>{children}</Animated.View>;
}

/** Native artwork lifts itself. A made cover lifts as one piece, including its name. */
function CoverFrame({ focused, drawn, size, height, circle, dim, children }: {
  focused: boolean; drawn: boolean; size: number; height: number; circle?: boolean; dim?: boolean; children: ReactNode;
}) {
  const { reduceMotion, increaseContrast } = useTvAccessibility();
  const styles = useStyles();
  const lift = useAnimatedStyle(() => ({
    transform: [{ scale: !drawn || reduceMotion ? 1 : withSpring(focused ? 1.1 : 1, springs.focusLift) }],
  }));
  const borderRadius = circle ? size / 2 : tv.radius;
  return <Animated.View style={[{ width: size, height, borderRadius }, lift, focused && liftShadow]}>
    <View style={dim && styles.dim}>{children}</View>
    {focused && <View pointerEvents="none" style={[styles.rim, { borderRadius }, (increaseContrast || reduceMotion) && styles.strongRim]} />}
  </Animated.View>;
}

const useStyles = createInkStyles(ink => StyleSheet.create({
  words: { marginTop: 14, gap: 1 },
  dim: { opacity: 0.4 },
  rim: { ...StyleSheet.absoluteFill, borderWidth: 1, borderColor: colors.focusRing },
  strongRim: { borderWidth: 3, borderColor: colors.focused },
  centredRow: { justifyContent: 'center' },
  centredText: { textAlign: 'center' },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { ...type.tileTitle, flexShrink: 1 },
  resting: { color: 'rgba(255,255,255,0.86)' },
  dimText: { color: ink.tertiary },
  subtitle: { ...type.tileSubtitle, color: ink.secondary },
}));
