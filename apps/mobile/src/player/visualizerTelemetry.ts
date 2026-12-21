import type { PlayerEngine } from '@squirmy/client-core';
import {
  publishVisualizer,
  subscribeVisualizer,
  subscribeVisualizerSync,
  type SquirmySocket,
  type VisualizerSyncListener,
} from '@squirmy/client-core/socket';
import type { SquirmyAudio } from '../../modules/audio-engine';

type Tap = Pick<SquirmyAudio, 'setVisualizerPublishing' | 'readVisualizer' | 'setRemoteVisualizer'>;

export type OfferVisualizerContext = {
  serverNow: () => number;
  getRate: () => number;
  getFileId: () => string | undefined;
  resyncClock?: () => void;
  subscribeEngine?: (listener: () => void) => () => void;
};

const SYNC_BEACON_MS = 1500;
const CLOCK_RESYNC_MS = 60_000;

/**
 * Publishes lightweight precision playhead beacons whenever a remote visualizer watches.
 * Only falls back to the 25 Hz native FFT tap when a legacy viewer without timeline support
 * connects — eliminating JS timer/bridge churn and battery drain on modern devices.
 */
export function offerVisualizer(
  socket: SquirmySocket,
  audio: Tap | null,
  engine: Pick<PlayerEngine, 'getStatus'>,
  context?: OfferVisualizerContext,
) {
  if (!socket || typeof socket.on !== 'function') return;
  const canFrames = Boolean(audio?.readVisualizer && audio?.setVisualizerPublishing);
  if (!canFrames && !context) return;
  return publishVisualizer(socket, {
    sync: context
      ? (send, entryId) => {
          const emit = () => {
            const status = engine.getStatus();
            if (status.entryId !== entryId || status.state !== 'playing') return;
            send({
              entryId,
              fileId: context.getFileId(),
              positionMs: status.positionMs,
              at: context.serverNow(),
              rate: context.getRate(),
            });
          };
          emit();
          const unsub = context.subscribeEngine?.(() => emit());
          const beacon = setInterval(emit, SYNC_BEACON_MS);
          const resync = context.resyncClock ? setInterval(() => context.resyncClock?.(), CLOCK_RESYNC_MS) : null;
          return () => {
            unsub?.();
            clearInterval(beacon);
            if (resync) clearInterval(resync);
          };
        }
      : undefined,
    frames: canFrames
      ? (send, entryId) => {
          audio!.setVisualizerPublishing?.(true);
          const timer = setInterval(() => {
            const status = engine.getStatus();
            if (status.entryId !== entryId || status.state !== 'playing') return;
            const frame = audio!.readVisualizer?.();
            if (!frame || frame.length !== 40) return;
            const [bass, mid, high, onset, leftRms, rightRms, width, centroid] = frame.slice(32);
            send({ bands: frame.slice(0, 32), bass, mid, high, onset, leftRms, rightRms, width, centroid });
          }, 40);
          return () => {
            clearInterval(timer);
            audio!.setVisualizerPublishing?.(false);
          };
        }
      : undefined,
  });
}

/** Subscribes to precision playhead beacons for timeline-driven native visualizers. */
export function receiveVisualizerSync(socket: SquirmySocket, listener: VisualizerSyncListener) {
  return subscribeVisualizerSync(socket, listener);
}

/** Legacy live-frame fallback. No React updates per packet. */
export function receiveVisualizer(socket: SquirmySocket, audio: Tap | null) {
  if (!audio?.setRemoteVisualizer) return;
  const stop = subscribeVisualizer(socket, sample => {
    if (!sample) return audio.setRemoteVisualizer?.(null);
    const { bands, bass, mid, high, onset, leftRms, rightRms, width, centroid } = sample;
    audio.setRemoteVisualizer?.([...Array.from(bands), bass ?? 0, mid ?? 0, high ?? 0, onset ?? 0,
      leftRms ?? 0, rightRms ?? 0, width ?? 0, centroid ?? 0]);
  });
  return () => {
    stop();
    audio.setRemoteVisualizer?.(null);
  };
}
