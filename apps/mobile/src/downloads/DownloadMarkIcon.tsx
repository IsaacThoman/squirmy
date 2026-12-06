import { StyleSheet, View, type ColorValue, type StyleProp, type ViewStyle } from 'react-native';
import { useColors } from '../theme';
import { Icon } from '../ui';
import type { DownloadMark } from './model';

/**
 * A ring `progress` full (0 to 1), filling clockwise from the top over a fainter `track`. Drawn
 * with borders: each half of the view shows a half ring turned as far as the progress reaches.
 */
export function ProgressRing({ progress, size, thickness, color, track, style }: {
  progress: number; size: number; thickness: number; color: ColorValue; track: ColorValue; style?: StyleProp<ViewStyle>;
}) {
  const filled = Math.min(1, Math.max(0, progress));
  const half = size / 2;
  const circle = { width: size, height: size, borderRadius: half, borderWidth: thickness };
  // A half ring: the top and right edges of the circle, from -45° to 135°.
  const arc = [styles.fill, circle, { borderTopColor: color, borderRightColor: color }];
  return <View pointerEvents="none" style={[{ width: size, height: size }, style]}>
    <View style={[styles.fill, circle, { borderColor: track }]} />
    {filled > 0 && <View style={[styles.half, { left: half, width: half, height: size }]}>
      <View style={[arc, { left: -half, transform: [{ rotate: `${-135 + Math.min(filled, 0.5) * 360}deg` }] }]} />
    </View>}
    {filled > 0.5 && <View style={[styles.half, { left: 0, width: half, height: size }]}>
      <View style={[arc, { left: 0, transform: [{ rotate: `${45 + (filled - 0.5) * 360}deg` }] }]} />
    </View>}
  </View>;
}

/**
 * The ring around a 44-point nav button while its download runs, `progress` (0 to 1) of it
 * filled. `size` draws it smaller, centred in the 44 points, as round a pill's segment.
 */
export function NavProgress({ progress, size = 44 }: { progress: number; size?: number }) {
  const colors = useColors();
  const inset = (44 - size) / 2;
  return <ProgressRing progress={progress} size={size} thickness={size < 44 ? 2 : 2.5} color={colors.accent} track={colors.stroke}
    style={{ position: 'absolute', top: inset, left: inset }} />;
}

/**
 * A download's mark (`trackMark`, `collectionMark`) `size` points across, as an `Icon` of that
 * size: its symbol in its tone, or its ring as big as the symbol's circle. `faded`: on a song
 * that can't play.
 */
export function DownloadMarkIcon({ mark, size, faded = false, style }: { mark: DownloadMark; size: number; faded?: boolean; style?: StyleProp<ViewStyle> }) {
  const colors = useColors();
  if (mark.progress !== undefined) {
    // A symbol's circle fills 13 of the 15 points its image is at 13 points.
    const ring = Math.round(size * 13 / 15);
    return <View style={[{ width: size, height: size }, styles.centre, style]}>
      <ProgressRing progress={mark.progress} size={ring} thickness={Math.max(1.5, size * 0.12)}
        color={faded ? colors.fadedCredit : colors.accent} track={colors.sliderTrack} />
    </View>;
  }
  const color = faded ? colors.fadedCredit : mark.tone === 'accent' ? colors.accent : mark.tone === 'danger' ? colors.danger : colors.quiet;
  return <Icon name={mark.symbol} size={size} color={color} style={style} />;
}

const styles = StyleSheet.create({
  fill: { position: 'absolute', top: 0, borderColor: 'transparent' },
  half: { position: 'absolute', top: 0, overflow: 'hidden' },
  centre: { alignItems: 'center', justifyContent: 'center' },
});
