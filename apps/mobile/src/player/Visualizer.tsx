import { MILKDROP_BLEND_SECONDS, type VisualizerModeId, visualizerEnvelopeUrl, visualizerPalette } from '@squirmy/client-core';
import { memo, useEffect, useMemo, useState } from 'react';
import { AccessibilityInfo, StyleSheet, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import NativeAudio, { nativeVisualizer } from '../../modules/audio-engine';
import { useAccount } from '../account/AccountProvider';
import { useArtworkPreview } from '../data/artworkPreview';
import { useTrackSonic } from '../data/queries';
import { useRealtime } from '../data/realtime';
import { useCapabilities } from '../library/capabilities';
import {
  useAppActive, useCurrentDurationMs, useCurrentTrack, usePlaybackOutput, usePlaybackSignal, usePositionClock,
  useSessionRuntime,
} from '../playback';
import { useVisualizerSettings } from './visualizerSettings';
import { receiveVisualizer, receiveVisualizerSync } from './visualizerTelemetry';

const Surface = nativeVisualizer();
const MAX_CACHED_ENVELOPES = 6;
const envelopeCache = new Map<string, Uint8Array>();

function rememberEnvelope(key: string, bytes: Uint8Array) {
  envelopeCache.delete(key);
  envelopeCache.set(key, bytes);
  while (envelopeCache.size > MAX_CACHED_ENVELOPES) {
    const oldest = envelopeCache.keys().next().value;
    if (!oldest) break;
    envelopeCache.delete(oldest);
  }
}

type Props = {
  dim: number;
  backdrop?: boolean;
  mode?: VisualizerModeId;
  presetId?: string;
  blendSeconds?: number;
};

/** The same scene for a phone or TV, from the playing copy's clock. Remotes use pre-computed
 * binary envelopes + precision playhead beacons, falling back to live frames on older servers. */
export const Visualizer = memo(function Visualizer({ dim, backdrop = false, mode, presetId, blendSeconds }: Props) {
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
  const { state: account } = useAccount();
  const runtime = useSessionRuntime();
  const visualizerSettings = useVisualizerSettings() as ReturnType<typeof useVisualizerSettings> & {
    mode?: VisualizerModeId;
    presetId?: string;
  };
  const { syncOffsetMs } = visualizerSettings;
  const effectiveMode: VisualizerModeId = mode ?? visualizerSettings.mode ?? 'liquid';
  const effectivePresetId = presetId ?? visualizerSettings.presetId ?? '';
  const effectiveBlendSeconds = blendSeconds ?? MILKDROP_BLEND_SECONDS;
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
  const serverUrl = account?.status === 'signedIn' && !account.server.external ? account.server.url : null;
  const token = account?.status === 'signedIn' && !account.server.external ? account.token : null;
  const canTimeline = Boolean(NativeAudio?.setRemoteEnvelope && NativeAudio?.setRemoteSync && serverUrl && token);
  const envelopeKey = remote && playing && Surface && canTimeline && track?.id
    ? serverUrl + (signal?.fileId ? `/file:${signal.fileId}` : `/track:${track.id}:${track.album?.id ?? ''}`)
    : null;
  const [failedEnvelopeKey, setFailedEnvelopeKey] = useState<string | null>(null);
  const fallbackFrames = envelopeKey !== null && failedEnvelopeKey === envelopeKey;

  // Fetch the track's binary SVIS envelope once and hand it off to native Metal/GLES3.
  useEffect(() => {
    // Native prioritizes any installed timeline over live frames, even during the next fetch.
    const clear = () => { NativeAudio?.setRemoteEnvelope?.(null); };
    if (!envelopeKey || !track?.id || !serverUrl || !token) {
      clear();
      return;
    }
    const cached = envelopeCache.get(envelopeKey);
    if (cached) {
      NativeAudio?.setRemoteEnvelope?.(cached);
      setFailedEnvelopeKey(null);
      return clear;
    }
    const controller = new AbortController();
    const url = visualizerEnvelopeUrl(serverUrl, track.id, { fileId: signal?.fileId, albumId: track.album?.id });
    void fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    }).then(async response => {
      if (!response.ok || response.status === 204) return null;
      const buf = await response.arrayBuffer();
      return buf.byteLength >= 16 ? new Uint8Array(buf) : null;
    }).then(bytes => {
      if (controller.signal.aborted) return;
      if (bytes) {
        rememberEnvelope(envelopeKey, bytes);
        NativeAudio?.setRemoteEnvelope?.(bytes);
        setFailedEnvelopeKey(null);
      } else {
        setFailedEnvelopeKey(envelopeKey);
      }
    }).catch(() => {
      if (!controller.signal.aborted) setFailedEnvelopeKey(envelopeKey);
    });
    return () => { controller.abort(); clear(); };
  }, [envelopeKey, track?.id, track?.album?.id, signal?.fileId, serverUrl, token]);

  // Subscribe to lightweight precision playhead sync beacons when using timeline mode.
  useEffect(() => {
    if (!remote || !playing || !socket || !Surface || !canTimeline || fallbackFrames) return;
    const stop = receiveVisualizerSync(socket, sync => {
      if (!sync) {
        NativeAudio?.setRemoteSync?.(null);
        return;
      }
      const srvNow = runtime?.serverNow() ?? Date.now();
      const anchorMs = Date.now() - Math.max(0, srvNow - sync.at);
      NativeAudio?.setRemoteSync?.({ positionMs: sync.positionMs, anchorMs, rate: sync.rate });
    });
    return () => {
      stop();
      NativeAudio?.setRemoteSync?.(null);
    };
  }, [remote, playing, socket, canTimeline, fallbackFrames, runtime]);

  // Fall back to legacy 25 Hz live frames when the native module or server lacks timeline support.
  useEffect(() => {
    if (!remote || !playing || !socket || !Surface) return;
    if (canTimeline && !fallbackFrames) return;
    return receiveVisualizer(socket, NativeAudio);
  }, [remote, playing, socket, canTimeline, fallbackFrames]);

  if (!Surface || !active) return null;
  return <View pointerEvents="none" style={StyleSheet.absoluteFill} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
    <Surface style={StyleSheet.absoluteFill} dim={dim} remote={remote} playing={playing} keepAwake={!backdrop}
      palette={palette} positionMs={clock.positionMs} anchorMs={clock.at} rate={clock.rate}
      energy={sonic?.energy ?? 0.5}
      introEndMs={timing?.introEndMs ?? 0} outroStartMs={timing?.outroStartMs ?? 0}
      bpm={timing?.bpm ?? sonic?.bpm ?? 0} beatOffsetMs={timing?.beatOffsetMs ?? 0}
      syncOffsetMs={syncOffsetMs}
      mode={effectiveMode} presetId={effectivePresetId} blendSeconds={effectiveBlendSeconds} />
  </View>;
});
