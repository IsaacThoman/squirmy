import type { EngineStatus, SessionClient, SessionClientSnapshot } from '@squirmy/client-core';
import { PLAYBACK_READY_WAIT_MS } from '../carplay/readiness';

export type BackgroundHoldState = {
  /** Entry id to hold the audio session and lock screen for while playing here, or null. */
  entryId: string | null;
  /** Keep AVAudioSession active across preparing -> ready -> resolve -> load and retry gaps. */
  audioSession: boolean;
  /** Hold a UIBackgroundTask while waiting for audio to start playing in the background. */
  backgroundTime: boolean;
};

/**
 * Computes what background audio protections this device needs right now.
 *
 * Holding the audio session for the entire time this device is actively playing avoids an
 * iOS background race: when an on-demand track transitions `preparing -> ready`,
 * `SessionClient` publishes the new state before async `resolvePlayback()` finishes.
 * Deactivating `AVAudioSession` in that gap lets iOS suspend the app or reject the next
 * activation until the app is foregrounded. Inside the native engine, `holdAudioSession(true)`
 * only plays silence when nothing is loaded, so keeping it held while playing has no effect
 * once audio is running.
 */
export function backgroundHoldState(
  snapshot: Pick<SessionClientSnapshot, 'isActiveDevice' | 'session'>,
  engineStatus: Pick<EngineStatus, 'entryId' | 'state'>,
): BackgroundHoldState {
  const { isActiveDevice, session } = snapshot;
  const current = session.current;
  const entryId = isActiveDevice && session.playing && current && !current.blocked && current.state !== 'failed'
    ? current.id
    : null;
  const backgroundTime = entryId !== null && (engineStatus.entryId !== entryId || engineStatus.state !== 'playing');
  return {
    entryId,
    audioSession: entryId !== null,
    backgroundTime,
  };
}

type ResumeSnapshot = Pick<SessionClientSnapshot, 'connection' | 'session'>;

/** An 'offline' socket at startup can simply mean that we haven't heard from the server yet. */
function confirmed({ connection }: ResumeSnapshot, offline: boolean): boolean {
  return connection === 'online' || (connection === 'offline' && offline);
}

export function canCarPlayPlay(snapshot: ResumeSnapshot, offline: boolean): boolean {
  const { playing, current } = snapshot.session;
  return confirmed(snapshot, offline) && !playing && !!current && !current.blocked && current.state !== 'failed';
}

/**
 * A car can ask to resume before there is even an engine. Keep at most one such request
 * for this connection. A running session consumes it without disturbing a pending selection.
 */
export class CarPlayResume {
  private client?: Pick<SessionClient, 'getSnapshot' | 'dispatch'>;
  private pending?: { expires: number; timer: ReturnType<typeof setTimeout>; release: () => void };

  constructor(private readonly holdOpen: () => () => void, private readonly offline: () => boolean) {}

  request = () => {
    if (!this.pending) {
      // Waking a parked socket can change the snapshot synchronously. Read it afterwards.
      const release = this.holdOpen();
      this.pending = { release, expires: Date.now() + PLAYBACK_READY_WAIT_MS, timer: setTimeout(this.cancel, PLAYBACK_READY_WAIT_MS) };
    }
    this.check();
  };

  follow(client: Pick<SessionClient, 'getSnapshot' | 'dispatch' | 'subscribe'>) {
    this.client = client;
    const stop = client.subscribe(this.check);
    this.check();
    return () => {
      stop();
      this.client = undefined;
    };
  }

  check = () => {
    if (!this.pending || !this.client) return;
    const snapshot = this.client.getSnapshot();
    const offline = this.offline();
    const expired = Date.now() >= this.pending.expires;
    if (expired || (snapshot.isActiveDevice && snapshot.session.playing)) return this.cancel();
    if (!confirmed(snapshot, offline)) return;
    // Remove before dispatch, which publishes back to us synchronously.
    this.cancel();
    if (canCarPlayPlay(snapshot, offline)) this.client.dispatch({ type: 'play', playHere: true });
  };

  cancel = () => {
    if (!this.pending) return;
    const { timer, release } = this.pending;
    this.pending = undefined;
    clearTimeout(timer);
    release();
  };
}
