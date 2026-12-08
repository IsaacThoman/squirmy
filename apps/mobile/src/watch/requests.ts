import { ApiError } from '@squirmy/client-core';
import { PairingUserCode, type PairingDeviceKind } from '@squirmy/contracts';
import type { WatchAnswer } from './model';

/** What answering the watch needs from the app, so the rules can be tested without it. */
export type WatchRequestDeps = {
  /** Resolves once the account is restored: whether one is signed in. */
  signedIn: () => Promise<boolean>;
  lookup: (code: string) => Promise<{ id: string; deviceKind: PairingDeviceKind }>;
  approve: (id: string, code: string) => Promise<unknown>;
  /** Connects the session client; this phone as a device once it is online, else null. */
  wake: () => Promise<{ deviceId: string; name: string } | null>;
};

/**
 * Answers a request from the watch app:
 *
 * - `signIn.approve` approves the pairing the watch started (`POST /auth/tv-pairing/start` with
 *   kind `watch`) with this phone's session, without asking: only Squirmy on this phone's own
 *   watch can send it. A code for anything but a watch is refused, so this can't sign in a TV.
 * - `phone.wake` connects this phone's playback session, so the watch can hand playback to it.
 */
export async function answerWatch(message: { t: string } & Record<string, unknown>, deps: WatchRequestDeps): Promise<WatchAnswer> {
  try {
    if (!await deps.signedIn()) return { ok: false, error: 'signed_out' };
    switch (message.t) {
      case 'signIn.approve': {
        const code = PairingUserCode.safeParse(message.userCode);
        if (!code.success) return { ok: false, error: 'invalid_code' };
        const pairing = await deps.lookup(code.data);
        if (pairing.deviceKind !== 'watch') return { ok: false, error: 'not_watch' };
        await deps.approve(pairing.id, code.data);
        return { ok: true };
      }
      case 'phone.wake': {
        const device = await deps.wake();
        return device ? { ok: true, ...device } : { ok: false, error: 'offline' };
      }
      default:
        return { ok: false, error: 'unknown' };
    }
  } catch (error) {
    return { ok: false, error: failure(error) };
  }
}

/** `offline` (the server wasn't reached), `expired` (no such pairing now), else `failed`. */
function failure(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 0) return 'offline';
    if (error.status === 404) return 'expired';
    if (error.status === 401) return 'signed_out';
  }
  return 'failed';
}
