import { songCountLabel } from '@squirmy/client-core';
import type { TrackSummary } from '@squirmy/contracts';

/**
 * The count in a collection's header, on the phone and the TV: `1,234 songs · 3 hr`, or
 * `60+ songs` for a list still to load more pages, whose total would undercount. The phone
 * shows it as written, like the header's other lines; the TV in Apple Music's small capitals.
 */
export function songCount(tracks: readonly Pick<TrackSummary, 'durationMs'>[], durationMs = tracks.reduce((sum, track) => sum + track.durationMs, 0), complete = true) {
  return songCountLabel(tracks.length, { durationMs, complete });
}

/**
 * The count under a collection's songs on iOS, as Apple Music words it there: `8 songs, 7 minutes`,
 * `1 song, 1 hour 4 minutes`, or `60+ songs` for a list still to load more pages.
 */
export function songCountSentence(count: number, durationMs: number, complete = true): string {
  const songs = `${count.toLocaleString('en-US')}${complete ? '' : '+'} ${count === 1 && complete ? 'song' : 'songs'}`;
  if (!complete || !(durationMs > 0)) return songs;
  const minutes = Math.max(1, Math.round(durationMs / 60_000));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const unit = (value: number, word: string) => `${value} ${word}${value === 1 ? '' : 's'}`;
  const length = [hours > 0 && unit(hours, 'hour'), (rest > 0 || hours === 0) && unit(rest, 'minute')].filter(Boolean).join(' ');
  return `${songs}, ${length}`;
}
