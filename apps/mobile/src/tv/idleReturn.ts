import { useSyncExternalStore } from 'react';
import { accountItem } from '../data/accountStorage';

/**
 * Back to Now Playing after a while without the remote, as a music app left playing on a TV
 * should be: how long, kept on this Apple TV (it is how this screen is watched, not the account's).
 * 0 is Never.
 */
export const idleReturnOptions: readonly { value: number; label: string }[] = [
  { value: 30_000, label: '30 Seconds' },
  { value: 45_000, label: '45 Seconds' },
  { value: 60_000, label: '1 Minute' },
  { value: 120_000, label: '2 Minutes' },
  { value: 300_000, label: '5 Minutes' },
  { value: 0, label: 'Never' },
];

export const idleReturnDefault = 120_000;

export const idleReturnLabel = 'Return to Now Playing';

export const idleReturnNote = 'While music plays, Squirmy goes back to Now Playing after this long without the remote. It waits while a menu, a panel or the search keyboard is open. This setting belongs to this Apple TV.';

/** What was stored, or two minutes for nothing or a value this build does not offer. */
export function readIdleReturn(stored: unknown): number {
  return typeof stored === 'number' && idleReturnOptions.some(option => option.value === stored) ? stored : idleReturnDefault;
}

const item = accountItem<number>('tvIdleReturn', 'device');
const listeners = new Set<() => void>();
let stored: number | undefined;

export function storedIdleReturn(): number {
  stored ??= readIdleReturn(item.read());
  return stored;
}

export function setStoredIdleReturn(next: number): void {
  stored = readIdleReturn(next);
  item.write(stored);
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useIdleReturnSetting(): [number, (next: number) => void] {
  return [useSyncExternalStore(subscribe, storedIdleReturn), setStoredIdleReturn];
}

/** What the app is doing, for whether going back to Now Playing now would be welcome. */
export type IdleScene = {
  /** Music is playing (paused music is not something to watch). */
  playing: boolean;
  /** Now Playing is already on screen. */
  onNowPlaying: boolean;
  /**
   * Something the listener is in the middle of: a panel or sign-in over the tabs, the search
   * keyboard, or a context menu held open.
   */
  busy: boolean;
};

/** Whether to go back to Now Playing now, with `afterMs` the setting (0 for Never). */
export function shouldReturn(afterMs: number, scene: IdleScene): boolean {
  return afterMs > 0 && scene.playing && !scene.onNowPlaying && !scene.busy;
}

/**
 * The count since the remote was last touched. Any press, swipe or move of focus starts it
 * again (`touch`); `afterMs` after the last one it asks `due` whether to go, and if not (paused,
 * or a menu open) asks again whenever the scene changes (`recheck`), so a song started later
 * still counts the time already idle.
 */
export class IdleTimer {
  private lastTouch: number;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private afterMs: number,
    private readonly due: () => boolean,
    private readonly now: () => number = Date.now,
  ) {
    this.lastTouch = now();
    this.arm();
  }

  touch(): void {
    this.lastTouch = this.now();
    this.arm();
  }

  setAfter(afterMs: number): void {
    this.afterMs = afterMs;
    this.arm();
  }

  /** The scene changed (music started, a menu closed): go now if the time is already up. */
  recheck(): void {
    this.arm();
  }

  stop(): void {
    clearTimeout(this.timer);
  }

  private arm(): void {
    clearTimeout(this.timer);
    if (this.afterMs <= 0) return;
    const left = this.lastTouch + this.afterMs - this.now();
    this.timer = setTimeout(() => {
      // Gone back: the count starts again from here, so Now Playing is not reopened at once.
      if (this.due()) this.lastTouch = this.now();
    }, Math.max(0, left));
  }
}
