import { lyricsAnswer } from '@squirmy/client-core';
import type { Lyrics } from '@squirmy/contracts';
import { loadFailure } from '../data/errors';

export type LyricsEmptyState = { icon: string; title: string; detail?: string; retry?: boolean };

type LyricsQuery = {
  data?: Lyrics | null;
  error: unknown;
  isError: boolean;
  isPending: boolean;
  fetchStatus: string;
};

/**
 * What the lyrics pane shows with no lines, on the phone and the TV: Instrumental, a failure
 * (a request waiting for the connection has failed for now, too), or No lyrics available; null
 * while they load. A failed request is not a song without lyrics, so they look different, and
 * No lyrics waits for the server (or a kept copy) to say so (`lyricsAnswer`): while the track's
 * summary is not in, its lyrics were never looked up, or the server is still looking, they load.
 *
 * @param hasLyrics the track's `hasLyrics`; undefined while there is no track.
 */
export function lyricsEmptyState(lyrics: LyricsQuery, hasLyrics: boolean | null | undefined): LyricsEmptyState | null {
  if (lyrics.data?.instrumental) return { icon: 'music.note', title: 'Instrumental' };
  const failed = lyrics.isError || (lyrics.isPending && lyrics.fetchStatus === 'paused');
  if (failed) {
    const failure = loadFailure(lyrics.error);
    return { icon: failure.connection ? 'wifi.exclamationmark' : 'exclamationmark.circle', title: 'Couldn’t load lyrics', detail: failure.description, retry: failure.retry };
  }
  return lyricsAnswer(hasLyrics, lyrics.data) === 'unknown' ? null : { icon: 'quote.bubble', title: 'No lyrics available' };
}
