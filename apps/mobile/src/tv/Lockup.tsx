import type { Artwork as ArtworkInfo } from '@squirmy/contracts';
import { memo, useEffect, useRef, type ComponentRef, type ReactNode, type Ref } from 'react';
import { Animated, Pressable, StyleSheet, Text, View } from 'react-native';
import { Artwork } from './Artwork';
import { ExplicitMark } from './ExplicitMark';
import { Focusable } from './Focusable';
import { createInkStyles, useInk } from './ink';
import { liftShadow, tv, type } from './theme';

export type LockupProps = {
  focusRef?: Ref<ComponentRef<typeof Pressable>>;
  artwork: ArtworkInfo | null | undefined;
  title: string;
  subtitle?: string;
  /** Artists are round, and their names centred under them. */
  circle?: boolean;
  size?: number;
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
  focusRef, artwork, title, subtitle, circle, size = tv.tile, icon, color, cover, dim, explicit, onPress, onLongPress, hasTVPreferredFocus, onFocus, onFocusChange,
}: LockupProps) {
  const styles = useStyles();
  const ink = useInk();
  const shift = useRef(new Animated.Value(0)).current;
  const focusShift = Math.round(size * 0.075);
  const move = (focused: boolean) => Animated.spring(shift, { toValue: focused ? focusShift : 0, speed: 18, bounciness: 2, useNativeDriver: true }).start();
  useEffect(() => () => shift.stopAnimation(), [shift]);
  return <Focusable
    ref={focusRef}
    accessibilityLabel={[title, subtitle, explicit && 'Explicit'].filter(Boolean).join(', ')}
    onPress={onPress}
    onLongPress={onLongPress}
    hasTVPreferredFocus={hasTVPreferredFocus}
    scale={1}
    shadow={false}
    onFocusChange={focused => {
      move(focused);
      onFocusChange?.(focused);
      if (focused) onFocus?.();
    }}
    style={{ width: size }}
  >
    {({ focused }) => <>
      {cover ? <DrawnCover focused={focused} size={size} dim={dim}>{cover}</DrawnCover>
        : <Artwork artwork={artwork} size={size} circle={circle} icon={icon} color={color} dim={dim} />}
      <Animated.View style={[styles.words, circle && styles.centred, { transform: [{ translateY: shift }] }]}>
        <View style={[styles.titleLine, circle && styles.centredRow]}>
          <Text numberOfLines={1} style={[styles.title, !focused && styles.resting, dim && !focused && styles.dimText, circle && styles.centredText]}>{title}</Text>
          {explicit && <ExplicitMark size={24} color={ink.secondary} />}
        </View>
        {subtitle ? <Text numberOfLines={1} style={[styles.subtitle, dim && !focused && styles.dimSubtitle, circle && styles.centredText]}>{subtitle}</Text> : null}
      </Animated.View>
    </>}
  </Focusable>;
});

/** How far a drawn cover grows with focus, about as far as the system's focused image lifts. */
const drawnLift = 1.1;

/** A drawn cover, lifted on a shadow while focused, as `Artwork`'s native image is by the system. */
function DrawnCover({ focused, size, dim, children }: { focused: boolean; size: number; dim?: boolean; children: ReactNode }) {
  const scale = useRef(new Animated.Value(1)).current;
  const didMount = useRef(false);
  useEffect(() => {
    if (!didMount.current) {
      didMount.current = true;
      if (!focused) return;
    }
    Animated.spring(scale, { toValue: focused ? drawnLift : 1, speed: 18, bounciness: 3, useNativeDriver: true }).start();
  }, [focused, scale]);
  useEffect(() => () => scale.stopAnimation(), [scale]);
  return <Animated.View style={[{ width: size, height: size, borderRadius: tv.radius, transform: [{ scale }] }, focused && liftShadow, dim && drawnStyles.dim]}>
    {children}
  </Animated.View>;
}

const drawnStyles = StyleSheet.create({ dim: { opacity: 0.4 } });

const useStyles = createInkStyles(ink => StyleSheet.create({
  words: { marginTop: 14, gap: 1 },
  centred: { alignItems: 'center' },
  centredRow: { justifyContent: 'center' },
  centredText: { textAlign: 'center' },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { ...type.body, fontSize: 26, flexShrink: 1 },
  resting: { color: 'rgba(255,255,255,0.86)' },
  dimText: { color: ink.tertiary },
  dimSubtitle: { color: ink.text, opacity: 0.28 },
  subtitle: { ...type.body, fontSize: 26, color: ink.secondary },
}));
