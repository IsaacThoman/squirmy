import { useSyncExternalStore } from 'react';
import { announce } from '../inlineFeedback';
import { PlaybackStatusStore, type PlaybackStatus } from './playbackStatus';

/** The one store `PlaybackProvider` reports to; the mini player and Now Playing read it. */
export const playbackStatus = new PlaybackStatusStore(announce);

/** The status the player shows in place of the artist line, if any. */
export function usePlaybackStatus(): PlaybackStatus | null {
  return useSyncExternalStore(playbackStatus.subscribe, playbackStatus.current);
}

/**
 * The status, split as the iPhone shows it: `line`, news that takes the artist's line for a while,
 * and `aside`, what is true of the song playing (it can't play offline), which leaves the artist
 * in place and goes in a small note of its own.
 */
export function useStatusLines(): { line: PlaybackStatus | null; aside: PlaybackStatus | null } {
  const status = usePlaybackStatus();
  return status?.aside ? { line: null, aside: status } : { line: status, aside: null };
}
