import { visualizerPalette, visualizerScene } from '@squirmy/client-core';
import { memo, useEffect, useMemo, useState } from 'react';
import { AccessibilityInfo, StyleSheet, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import NativeAudio, { nativeVisualizer } from '../../modules/audio-engine';
import { useArtworkPreview } from '../data/artworkPreview';
import { useTrackSonic } from '../data/queries';
import { useRealtime } from '../data/realtime';
import { useCapabilities } from '../library/capabilities';
import {
  useAppActive, useCurrentDurationMs, useCurrentTrack, usePlaybackOutput, usePlaybackSignal, usePositionClock,
} from '../playback';
import { receiveVisualizer } from './visualizerTelemetry';
import { useVisualizerSettings } from './visualizerSettings';

const Surface = nativeVisualizer();

type Props = { dim: number; backdrop?: boolean };

/** The same scene for a phone or TV, from the playing copy's clock. Only remotes receive packets. */
export const Visualizer = memo(function Visualizer({ dim, backdrop = false }: Props) {
  const active = useAppActive();
  const { scene } = useVisualizerSettings();
  const [reduceMotion, setReduceMotion] = useState(useReducedMotion());
  useEffect(() => {
    // A change while connected should stop demand on the other device as well as the renderer here.
    let waiting = true;
    void AccessibilityInfo.isReduceMotionEnabled().then(value => { if (waiting) setReduceMotion(value); }, () => undefined);
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', value => {
      waiting = false;
      setReduceMotion(value);
    });
    return () => { waiting = false; subscription.remove(); };
  }, []);
  const { socket } = useRealtime();
  const { remote } = usePlaybackOutput();
  const track = useCurrentTrack();
  const artwork = useArtworkPreview(track?.album?.artwork);
  const palette = useMemo(() => visualizerPalette(artwork), [artwork]);
  const signal = usePlaybackSignal();
  const sonic = useTrackSonic(useCapabilities().sonicAnalysis ? track?.id : undefined).data;
  // On older servers avoid borrowing section timings from another version of the recording.
  const timing = signal?.timing ?? (sonic?.files.length === 1 ? sonic.files[0] : null);
  const clock = usePositionClock(useCurrentDurationMs(), active && !reduceMotion);
  const playing = active && !reduceMotion && clock.rate > 0;
  useEffect(() => {
    if (remote && playing && socket && Surface) return receiveVisualizer(socket, NativeAudio);
  }, [remote, playing, socket]);
  if (!Surface || !active) return null;
  return <View pointerEvents="none" style={StyleSheet.absoluteFill} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
    <Surface style={StyleSheet.absoluteFill} dim={dim} remote={remote} playing={playing} keepAwake={!backdrop}
      sceneIndex={visualizerScene(scene).index} palette={palette} positionMs={clock.positionMs} anchorMs={clock.at} rate={clock.rate}
      energy={sonic?.energy ?? 0.5}
      introEndMs={timing?.introEndMs ?? 0} outroStartMs={timing?.outroStartMs ?? 0} />
  </View>;
});
