import type { ConnectionStatus } from '@squirmy/client-core';

/**
 * How long a CarPlay play selection waits for the session client to finish connecting or settle
 * into offline mode before alerting. Covers both `offlineTiming.afterMs` (2.5 s) and
 * `offlineTiming.firstConnectMs` (6 s) while staying under CarPlay's 10 s selection deadline.
 */
export const PLAYBACK_READY_WAIT_MS = 6500;

export type PlaybackReadiness = {
  thisDeviceId: string;
  connection: ConnectionStatus;
  offline: boolean;
  /** True when the chosen audio is already on this phone (downloaded or cached) and can start without waiting for the socket. */
  localReady?: boolean;
};

/** Whether the phone's playback runtime is ready to accept a CarPlay or Siri play command. */
export function isPlaybackReady({ thisDeviceId, connection, offline, localReady }: PlaybackReadiness): boolean {
  return Boolean(thisDeviceId) && (connection === 'online' || offline || Boolean(localReady));
}

/**
 * Waits for a condition to hold across React renders or native events, cancelling early if the
 * caller is no longer valid (navigated back, disconnected, signed out) or when the timeout elapses.
 */
export class ReadinessGate {
  private readonly checks = new Set<() => void>();

  wait(ready: () => boolean, stillValid: () => boolean, timeoutMs: number): Promise<boolean> {
    if (!stillValid()) return Promise.resolve(false);
    if (ready()) return Promise.resolve(true);
    if (timeoutMs <= 0) return Promise.resolve(false);
    return new Promise(resolve => {
      const done = (result: boolean) => {
        clearTimeout(timer);
        this.checks.delete(check);
        resolve(result);
      };
      const check = () => {
        if (!stillValid()) return done(false);
        if (ready()) return done(true);
      };
      const timer = setTimeout(() => done(stillValid() && ready()), timeoutMs);
      this.checks.add(check);
    });
  }

  notify(): void {
    for (const check of [...this.checks]) check();
  }
}
