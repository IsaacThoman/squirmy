import { isDevice } from 'expo-device';
import { memo, useSyncExternalStore } from 'react';
import { StyleSheet } from 'react-native';
import NowPlaying, { SliderBar, SystemVolume, SystemVolumeSlider } from '../../modules/now-playing';
import { useColors } from '../theme';
import { usePlayerSettled } from './visibility';

function subscribe(changed: () => void) {
  const level = SystemVolume?.addListener('onVolumeChange', changed);
  const route = NowPlaying?.addListener('onRouteChange', changed);
  return () => {
    level?.remove();
    route?.remove();
  };
}

const readLevel = () => SystemVolume?.getVolume() ?? 0;

// The same thumbless track as the scrubber. Read the output itself, since the session
// can still have the old level after a side button press or a change of route.
const VolumeTrack = memo(function VolumeTrack() {
  const colors = useColors();
  const value = useSyncExternalStore(subscribe, readLevel);
  return SliderBar && <SliderBar value={value} tint={colors.accent} trackTint={colors.sliderTrack}
    pointerEvents="none" accessible={false} style={StyleSheet.absoluteFill} />;
});

/**
 * Show the track from the first frame, while keeping MediaPlayer registration off the
 * opening spring. Keep the system slider through dismissal and detach only once hidden
 * so the side buttons bring up the system indicator again. Simulator has no MPVolumeView
 * track, so it keeps the read-only one.
 */
export function PlayerSystemVolume() {
  const colors = useColors();
  const settled = usePlayerSettled({ untilClosed: true });
  const attached = isDevice && settled;
  if (!SystemVolumeSlider) return null;
  return <>
    <SystemVolumeSlider tint={colors.accent} trackTint={colors.sliderTrack} onScreen={attached} style={styles.slider} />
    {!attached && <VolumeTrack />}
  </>;
}

const styles = StyleSheet.create({
  // The whole bar takes touches, 44pt tall, laid out as the 28pt the other sliders take.
  slider: { height: 44, marginVertical: -8 },
});
