import type { PlayerEngine } from '@squirmy/client-core';
import { publishVisualizer, subscribeVisualizer, type SquirmySocket } from '@squirmy/client-core/socket';
import type { SquirmyAudio } from '../../modules/audio-engine';

type Tap = Pick<SquirmyAudio, 'setVisualizerPublishing' | 'readVisualizer' | 'setRemoteVisualizer'>;

/**
 * The renderer samples locally without going through JS. Only an open remote starts this
 * lower-rate tap, which reads the meter at the heard position even with the screen locked.
 */
export function offerVisualizer(socket: SquirmySocket, audio: Tap | null, engine: Pick<PlayerEngine, 'getStatus'>) {
  if (!audio?.readVisualizer || !audio.setVisualizerPublishing) return;
  return publishVisualizer(socket, (send, entryId) => {
    audio.setVisualizerPublishing?.(true);
    const timer = setInterval(() => {
      const status = engine.getStatus();
      if (status.entryId !== entryId || status.state !== 'playing') return;
      const frame = audio.readVisualizer?.();
      if (!frame || frame.length !== 40) return;
      const [bass, mid, high, onset, leftRms, rightRms, width, centroid] = frame.slice(32);
      send({ bands: frame.slice(0, 32), bass, mid, high, onset, leftRms, rightRms, width, centroid });
    }, 40);
    return () => {
      clearInterval(timer);
      audio.setVisualizerPublishing?.(false);
    };
  });
}

/** No React updates per packet. A gap, transfer or closed viewer releases the last frame. */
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
