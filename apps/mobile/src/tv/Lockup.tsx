import type { Artwork as ArtworkInfo } from '@squirmy/contracts';
import { memo, useEffect, useRef } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';
import { Artwork } from './Artwork';
import { ExplicitMark } from './ExplicitMark';
import { Focusable } from './Focusable';
import { createInkStyles, useInk } from './ink';
import { tv, type } from './theme';

export type LockupProps = {
  artwork: ArtworkInfo | null | undefined;
  title: string;
  subtitle?: string;
  /** Artists are round, and their names centred under them. */
  circle?: boolean;
  size?: number;
  /** For a cover without artwork: its icon and the color behind it. */
  icon?: string;
  color?: string;
  /** Music that does not play: faded, still selectable. */
  dim?: boolean;
  /** The explicit mark after the title. */
  explicit?: boolean;
  onPress: () => void;
  onLongPress?: () => void;
  hasTVPreferredFocus?: boolean;
  onFocus?: () => void;
};

/**
 * A cover with its title and subtitle under it, the TV's tile. Focus lifts the cover with the
 * system's focus effect and moves the words down out of its way, as the system's lockups do.
 */
export const Lockup = memo(function Lockup({
  artwork, title, subtitle, circle, size = tv.tile, icon, color, dim, explicit, onPress, onLongPress, hasTVPreferredFocus, onFocus,
}: LockupProps) {
  const styles = useStyles();
  const ink = useInk();
  const shift = useRef(new Animated.Value(0)).current;
  const focusShift = Math.round(size * 0.075);
  const move = (focused: boolean) => Animated.spring(shift, { toValue: focused ? focusShift : 0, speed: 18, bounciness: 2, useNativeDriver: true }).start();
  useEffect(() => () => shift.stopAnimation(), [shift]);
  return <Focusable
    accessibilityLabel={[title, subtitle, explicit && 'Explicit'].filter(Boolean).join(', ')}
    onPress={onPress}
    onLongPress={onLongPress}
    hasTVPreferredFocus={hasTVPreferredFocus}
    scale={1}
    shadow={false}
    onFocusChange={focused => {
      move(focused);
      if (focused) onFocus?.();
    }}
    style={{ width: size }}
  >
    {({ focused }) => <>
      <Artwork artwork={artwork} size={size} circle={circle} icon={icon} color={color} dim={dim} />
      <Animated.View style={[styles.words, circle && styles.centred, { transform: [{ translateY: shift }] }]}>
        <View style={[styles.titleLine, circle && styles.centredRow]}>
          <Text numberOfLines={1} style={[styles.title, !focused && styles.resting, dim && styles.dimText, circle && styles.centredText]}>{title}</Text>
          {explicit && <ExplicitMark size={24} color={ink.secondary} />}
        </View>
        {subtitle ? <Text numberOfLines={1} style={[styles.subtitle, circle && styles.centredText]}>{subtitle}</Text> : null}
      </Animated.View>
    </>}
  </Focusable>;
});

const useStyles = createInkStyles(ink => StyleSheet.create({
  words: { marginTop: 14, gap: 1 },
  centred: { alignItems: 'center' },
  centredRow: { justifyContent: 'center' },
  centredText: { textAlign: 'center' },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { ...type.body, fontSize: 26, flexShrink: 1 },
  resting: { color: 'rgba(255,255,255,0.86)' },
  dimText: { color: ink.tertiary },
  subtitle: { ...type.body, fontSize: 26, color: ink.secondary },
}));
