import type { EngineStatus, SessionClientSnapshot } from '@squirmy/client-core';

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

/**
 * Whether a CarPlay Play remote command should claim or resume playback on this phone.
 * Allows resuming when this device already owns playback, when no device is active
 * (including while the socket is briefly reconnecting), when online, or when offline.
 */
export function canCarPlayPlay(
  snapshot: Pick<SessionClientSnapshot, 'connection' | 'isActiveDevice' | 'session'>,
  offline: boolean,
): boolean {
  return snapshot.isActiveDevice || !snapshot.session.activeDeviceId || snapshot.connection === 'online' || offline;
}
