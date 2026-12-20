import type { TrackSummary } from '@squirmy/contracts';
import {
  getVisualizerMode,
  parseKeyIndex,
  type VisualizerModeId,
} from '@squirmy/visualizers';
import { backdropColor } from '@squirmy/client-core';
import { memo, useEffect, useMemo, useState } from 'react';
import { StyleSheet, View, type ViewStyle } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import NativeAudio, { nativeVisualizerView } from '../../modules/audio-engine';
import { useArtworkImage } from '../data/artwork';
import { useArtworkPreview } from '../data/artworkPreview';
import { fallbackTint } from '../data/color';
import { useTrackSonic } from '../data/queries';
import {
  useAppActive,
  useCurrentDurationMs,
  useIsPlaying,
  usePlaybackOutput,
  usePlaybackSpeed,
  usePositionClock,
  useVisualizerRemoteBridge,
} from '../playback';

export type VisualizerSurfaceProps = {
  mode: VisualizerModeId;
  track: TrackSummary | undefined;
  /** True while this surface is visible on screen (pauses GPU & audio observers when false). */
  visible: boolean;
  /** Smooth legibility dimming (0..1) when lyrics or controls sit over the shader. */
  overlayDim?: number;
  /** Subtle ambient mode for Now Playing backdrops (Liquid Aura). */
  ambient?: boolean;
  /** Android Material 3 Light Mode adaptation. */
  lightMode?: boolean;
  /** Called whenever remote live telemetry frames are actively arriving. */
  onLiveTelemetryChange?: (live: boolean) => void;
  style?: ViewStyle;
};

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = i + 1 < bytes.length ? bytes[i + 1]! : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2]! : 0;
    const triple = (a << 16) | (b << 8) | c;
    out += BASE64_CHARS[(triple >> 18) & 63];
    out += BASE64_CHARS[(triple >> 12) & 63];
    out += i + 1 < bytes.length ? BASE64_CHARS[(triple >> 6) & 63] : '=';
    out += i + 2 < bytes.length ? BASE64_CHARS[triple & 63] : '=';
  }
  return out;
}

/**
 * Shared cross-platform native GPU visualizer view (Metal on iOS/tvOS, OpenGL ES 3.0 on Android).
 * Automatically binds TrackSonic beat/key intelligence, album cover ThumbHash + Cover Stage texture,
 * heard output clock, and live Socket.IO binary telemetry when listening remotely.
 */
export const VisualizerSurface = memo(function VisualizerSurface({
  mode,
  track,
  visible,
  overlayDim = 0,
  ambient = false,
  lightMode = false,
  onLiveTelemetryChange,
  style,
}: VisualizerSurfaceProps) {
  const NativeView = nativeVisualizerView();
  const appActive = useAppActive();
  const active = visible && appActive;
  const playing = useIsPlaying();
  const { remote } = usePlaybackOutput();
  const { rate } = usePlaybackSpeed();
  const durationMs = useCurrentDurationMs();
  const reducedMotion = useReducedMotion();
  const clock = usePositionClock(durationMs, active);
  const remoteBridge = useVisualizerRemoteBridge();
  const [liveTelemetry, setLiveTelemetry] = useState(false);

  const artwork = useArtworkPreview(track?.album?.artwork);
  const modeInfo = getVisualizerMode(mode);
  const coverImage = useArtworkImage(modeInfo.usesCover ? artwork : null, 180);
  const sonicQuery = useTrackSonic(active ? track?.id : undefined);
  const sonic = sonicQuery.data;

  // Subscribe to live 48-byte binary telemetry frames only when watching a remote active device.
  useEffect(() => {
    if (!active || !remote || !remoteBridge || !NativeAudio?.pushRemoteVisualizerFrame) {
      setLiveTelemetry(false);
      return;
    }
    let staleTimer: ReturnType<typeof setTimeout> | undefined;
    const unsub = remoteBridge.watchVisualizer(raw => {
      const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
      NativeAudio?.pushRemoteVisualizerFrame?.(bytesToBase64(bytes));
      setLiveTelemetry(true);
      if (staleTimer) clearTimeout(staleTimer);
      staleTimer = setTimeout(() => setLiveTelemetry(false), 750);
    });
    return () => {
      if (staleTimer) clearTimeout(staleTimer);
      unsub();
      setLiveTelemetry(false);
    };
  }, [active, remote, remoteBridge]);

  useEffect(() => {
    onLiveTelemetryChange?.(liveTelemetry);
  }, [liveTelemetry, onLiveTelemetryChange]);

  const timing = useMemo(() => {
    if (!sonic) return null;
    const fileWithBeat = sonic.files.find(f => f.beatOffsetMs !== null) ?? sonic.files[0];
    return {
      bpm: fileWithBeat?.bpm ?? sonic.bpm ?? null,
      beatOffsetMs: fileWithBeat?.beatOffsetMs ?? null,
      introEndMs: fileWithBeat?.introEndMs ?? null,
      outroStartMs: fileWithBeat?.outroStartMs ?? null,
      energy: sonic.energy ?? null,
      danceability: sonic.danceability ?? null,
      keyIndex: parseKeyIndex(sonic.camelot, sonic.key),
    };
  }, [sonic]);

  const fallbackBg = useMemo(
    () => backdropColor(artwork?.color ?? fallbackTint, lightMode ? 'light' : 'dark'),
    [artwork?.color, lightMode],
  );

  if (!NativeView) {
    return <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: fallbackBg }, style]} />;
  }

  return (
    <NativeView
      mode={mode}
      playing={playing}
      overlayDim={overlayDim}
      reducedMotion={reducedMotion}
      ambient={ambient}
      lightMode={lightMode}
      thumbhash={artwork?.thumbhash ?? null}
      coverUri={modeInfo.usesCover ? (coverImage?.source.uri ?? null) : null}
      palette={artwork?.color ? [artwork.color] : undefined}
      bpm={timing?.bpm ?? null}
      beatOffsetMs={timing?.beatOffsetMs ?? null}
      energy={timing?.energy ?? null}
      danceability={timing?.danceability ?? null}
      introEndMs={timing?.introEndMs ?? null}
      outroStartMs={timing?.outroStartMs ?? null}
      keyIndex={timing?.keyIndex ?? 7}
      positionMs={clock.positionMs}
      positionAt={clock.at}
      playbackRate={playing ? rate : 0}
      remote={remote}
      covered={!active}
      serverOffsetMs={remoteBridge?.serverOffsetMs() ?? 0}
      style={[StyleSheet.absoluteFill, style]}
    />
  );
});
