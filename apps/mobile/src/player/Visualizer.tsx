import { formatSampleRate, streamFormat, visualizerArtwork, visualizerModes } from '@squirmy/client-core';
import { memo, useEffect, useMemo, useState } from 'react';
import { AccessibilityInfo, Platform, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import NativeAudio, { nativeVisualizer } from '../../modules/audio-engine';
import { useArtworkPreview } from '../data/artworkPreview';
import { useTrackSonic } from '../data/queries';
import { useRealtime } from '../data/realtime';
import { useCapabilities } from '../library/capabilities';
import {
  useAppActive, useCurrentDurationMs, useCurrentTrack, usePlaybackOutput, usePlaybackSignal, usePositionClock,
} from '../playback';
import { Cover } from '../ui';
import { equalizerLabel } from './engine/equalizer';
import { useEqualizerSetting, useEqualizerState } from './engine/equalizerStore';
import { receiveVisualizer } from './visualizerTelemetry';

const Surface = nativeVisualizer();

type Props = { mode: number; dim: number; backdrop?: boolean };

/** The same scene for a phone or TV, from the playing copy's clock. Only remotes receive packets. */
export const Visualizer = memo(function Visualizer({ mode, dim, backdrop = false }: Props) {
  const active = useAppActive();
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
  const { palette, cover } = useMemo(() => visualizerArtwork(artwork), [artwork]);
  const signal = usePlaybackSignal();
  const sonic = useTrackSonic(useCapabilities().sonicAnalysis ? track?.id : undefined).data;
  // On older servers avoid borrowing an offset from another version of the recording.
  const timing = signal?.timing ?? (sonic?.files.length === 1 ? sonic.files[0] : null);
  const keyIndex = Number.parseInt(sonic?.camelot ?? '', 10);
  const clock = usePositionClock(useCurrentDurationMs(), active && !reduceMotion);
  const playing = active && !reduceMotion && clock.rate > 0;
  useEffect(() => {
    if (remote && playing && socket && Surface) return receiveVisualizer(socket, NativeAudio);
  }, [remote, playing, socket]);
  const { width, height } = useWindowDimensions();
  const size = Math.round(Math.min(width, height) * 0.55);
  if (!Surface || !active) return null;
  return <View pointerEvents="none" style={styles.surface} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
    <Surface style={StyleSheet.absoluteFill} mode={mode} dim={dim} remote={remote} playing={playing} keepAwake={!backdrop}
      palette={palette} cover={cover} positionMs={clock.positionMs} anchorMs={clock.at} rate={clock.rate}
      bpm={timing?.bpm ?? sonic?.bpm ?? 0} beatOffsetMs={timing?.beatOffsetMs ?? 0} energy={sonic?.energy ?? 0.5}
      danceability={sonic?.danceability ?? 0.5} keyIndex={Number.isFinite(keyIndex) ? keyIndex : -1}
      introEndMs={timing?.introEndMs ?? 0} outroStartMs={timing?.outroStartMs ?? 0} />
    {visualizerModes[mode] === 'Cover Stage' && artwork &&
      <View style={{ backgroundColor: 'black', borderRadius: size * 0.03 }}>
        <Cover artwork={artwork} size={size} radius={size * 0.03} holdPrevious style={{ opacity: 1 - dim * 0.72 }} />
      </View>}
  </View>;
});

/** The active output may be another device, whose equalizer setting we don't know. */
export function ScopeLegend() {
  const { remote } = usePlaybackOutput();
  const signal = usePlaybackSignal();
  const [equalizer] = useEqualizerSetting();
  const { profiles } = useEqualizerState();
  const { sampleRate, bitDepth } = signal?.delivery ?? {};
  const details = [streamFormat(signal)?.label, sampleRate && formatSampleRate(sampleRate), bitDepth && `${bitDepth} bit`,
    !remote && `EQ ${equalizerLabel(equalizer, profiles)}`].filter(Boolean);
  const meters = remote ? '‹ L RMS  ·  R RMS ›' : Platform.OS === 'android'
    ? '‹ LUFS-M  ·  Before EQ and gain  ·  dBTP ›'
    : '‹ LUFS-M  ·  After processing  ·  dBTP ›';
  return <>
    {details.length > 0 && <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7} style={styles.legend}>{details.join(' · ')}</Text>}
    <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7} style={styles.legend}>{meters}</Text>
  </>;
}

const styles = StyleSheet.create({
  surface: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  legend: { fontSize: Platform.isTV ? 24 : 12, fontFamily: Platform.OS === 'android' ? 'monospace' : 'Menlo',
    textAlign: 'center', color: 'rgba(255,255,255,0.84)' },
});
