import type { PlaybackNotice } from '@squirmy/client-core';

/** How long a one-off status (a skipped song, one that couldn't play, a song queued) stays in the player. */
export const eventShownMs = 5000;

/**
 * A line the player shows in place of the artist: client-core's notice wording, `detail` a quieter
 * second line. An `aside` (offline, the song isn't on the phone) is about the song rather than
 * news: the iPhone keeps the artist line for it and says it in a small note instead.
 */
export type PlaybackStatus = PlaybackNotice & {
  id: number;
  lasting: boolean;
  aside?: boolean;
  /** The queue entry a lasting notice belongs to: changing entries clears it even while paused. */
  entryId?: string | null;
  /** Lasting Listen Together sit-out notice: survives while the jam plays and clears when the entry or jam ends. */
  sitOut?: boolean;
  action?: StatusAction;
};

export type ReportOptions = {
  lasting?: boolean;
  aside?: boolean;
  entryId?: string | null;
  sitOut?: boolean;
};

/** A button beside the line that takes back what it says happened ("Removed … · Undo"). */
export type StatusAction = { label: string; run: () => void };

/** What the player says when a listener in someone else's listening session tries to change what plays or where. */
export const HOST_CONTROLS_MESSAGE = 'Only the host controls playback.';

/** What VoiceOver hears for a status: both lines. */
export function spokenStatus({ message, detail }: PlaybackNotice): string {
  return detail ? `${message}. ${detail}` : message;
}

/**
 * What the player says about playback, in the mini player and Now Playing, where the
 * artist line would be. The app has no toasts.
 *
 * A one-off event (a skip, a song that couldn't play, rejoining the other devices, a song
 * queued or a radio starting from a menu that has closed) shows for `eventShownMs`. A lasting one explains a pause (the server can't fetch music, nothing
 * left plays offline) and stays until playback resumes (`resume`). The newest shows: a
 * one-off reported during a lasting status shows over it for its few seconds, then the
 * lasting one shows again; a lasting status replaces whatever was there.
 */
export class PlaybackStatusStore {
  private event: PlaybackStatus | null = null;
  private lasting: PlaybackStatus | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private nextId = 1;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly announce: (text: string) => void = () => undefined) {}

  /** Shows `notice`. Returns its id, for `withdraw`. */
  report(notice: PlaybackNotice & { action?: StatusAction }, { lasting = false, aside = false, entryId, sitOut = false }: ReportOptions = {}): number {
    const status: PlaybackStatus = {
      message: notice.message, ...notice.detail && { detail: notice.detail }, ...notice.action && { action: notice.action }, id: this.nextId++, lasting,
      ...aside && { aside },
      ...entryId !== undefined && { entryId },
      ...sitOut && { sitOut },
    };
    if (lasting) {
      this.lasting = status;
      this.dropEvent();
    } else {
      clearTimeout(this.timer);
      this.event = status;
      this.timer = setTimeout(() => {
        this.event = null;
        this.emit();
      }, eventShownMs);
    }
    this.announce(spokenStatus(notice));
    this.emit();
    return status.id;
  }

  /** Takes a one-off event away before its time, if it still shows: what it said was under way is done. */
  withdraw(id: number): void {
    if (this.event?.id !== id) return;
    this.dropEvent();
    this.emit();
  }

  /** Playback started again: the pause a lasting status explained is over (except Listen Together sit-out notices). */
  resume(): void {
    if (!this.lasting || this.lasting.sitOut) return;
    this.lasting = null;
    this.emit();
  }

  /**
   * Reconciles any lasting notice against the current session:
   * - A sit-out notice stays for the lifetime of its `entryId` while following a jam, clearing when `currentEntryId` changes or the jam ends.
   * - Any other lasting notice clears when playback resumes, or when its `entryId` no longer matches `currentEntryId`.
   */
  sync({ currentEntryId, playing, inJam }: { currentEntryId: string | null; playing: boolean; inJam: boolean }): void {
    if (!this.lasting) return;
    if (this.lasting.sitOut) {
      if (!inJam || this.lasting.entryId !== currentEntryId) {
        this.lasting = null;
        this.emit();
      }
      return;
    }
    if (playing || (this.lasting.entryId !== undefined && this.lasting.entryId !== currentEntryId)) {
      this.lasting = null;
      this.emit();
    }
  }

  /** A reconnect ends the offline pause explanation, including one underneath a newer event. */
  reconnected(): void {
    if (this.lasting?.aside) this.resume();
  }

  /** Forgets everything, as signing out does. */
  clear(): void {
    if (!this.event && !this.lasting) return;
    this.lasting = null;
    this.dropEvent();
    this.emit();
  }

  /** What the player shows now, if anything. The same object until it changes. */
  readonly current = (): PlaybackStatus | null => this.event ?? this.lasting;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private dropEvent() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.event = null;
  }

  private emit() {
    for (const listener of this.listeners) listener();
  }
}
