import { ApiError, type ExternalPlay } from '@squirmy/client-core';
import { isUnsent } from '../data/likeQueue';

type PlayStorage = { read(): ExternalPlay[] | null; write(plays: ExternalPlay[]): void };
type Sender = (play: ExternalPlay) => Promise<void>;

/**
 * Playback reporting has no bearing on the audio clock. Serialize updates (especially the stop
 * before the next song starts). When unreachable, retain only final reports, never old "now
 * playing" events. A previously queued report always belongs to the account that heard it.
 */
export class ExternalPlays {
  private static readonly sending = new Map<string, ExternalPlays>();
  private pending: ExternalPlay[];
  private live?: ExternalPlay;
  private current?: ExternalPlay;
  private offline = false;

  /** Switching away and back while a stop is still in flight must not submit it twice. */
  static forAccount(account: string, storage: PlayStorage, send: Sender) {
    const existing = this.sending.get(account);
    if (!existing) return new ExternalPlays(account, storage, send);
    existing.send = send;
    return existing;
  }

  private constructor(private readonly account: string, private readonly storage: PlayStorage, private send: Sender) {
    const saved = storage.read();
    this.pending = Array.isArray(saved) ? saved.filter(play => play?.state === 'stopped') : [];
  }

  setOffline(offline: boolean) {
    if (offline) this.live = undefined;
    else if (this.offline) this.live = this.current;
    this.offline = offline;
    if (!offline) void this.flush();
  }

  report(play: ExternalPlay) {
    if (play.state === 'stopped') {
      this.live = this.current = undefined;
      this.pending.push(play);
    } else {
      this.current = play;
      if (!this.offline) this.live = play;
    }
    this.save();
    if (!this.offline) void this.flush();
  }

  /** A force quit has no stop callback. Keep the last audible position as a final report,
   * replacing it as playback progresses. The running app only sends the real stop. */
  private save() {
    this.storage.write(this.current?.listenedMs
      ? [...this.pending, { ...this.current, state: 'stopped' }]
      : this.pending);
  }

  private async flush() {
    const sending = ExternalPlays.sending;
    if (sending.has(this.account)) return;
    sending.set(this.account, this);
    try {
      while (!this.offline && (this.pending.length || this.live)) {
        const next = this.pending[0] ?? this.live!;
        if (next === this.live) this.live = undefined;
        try {
          await this.send(next);
        } catch (error) {
          // A fresh sign-in or the end of a rate limit can deliver the same report later.
          if (isUnsent(error) || (error instanceof ApiError && (error.status === 401 || error.status === 429))) break;
          // A track removed or access revoked must not block the rest of this account's history.
        }
        if (next.state === 'stopped') {
          this.pending.shift();
          this.save();
        }
      }
    } finally {
      sending.delete(this.account);
    }
  }
}
