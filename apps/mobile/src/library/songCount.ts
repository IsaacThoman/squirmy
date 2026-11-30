import { songCountLabel } from '@squirmy/client-core';
import type { TrackSummary } from '@squirmy/contracts';

/**
 * The count in a collection's header, on the phone and the TV: `1,234 songs · 3 hr`, or
 * `60+ songs` for a list still to load more pages, whose total would undercount. Both show it
 * in Apple Music's small capitals, and VoiceOver reads it as written.
 */
export function songCount(tracks: readonly Pick<TrackSummary, 'durationMs'>[], durationMs = tracks.reduce((sum, track) => sum + track.durationMs, 0), complete = true) {
  return songCountLabel(tracks.length, { durationMs, complete });
}
