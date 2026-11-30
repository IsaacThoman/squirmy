import { loadFailure } from '../data/errors';

export type LyricsEmptyState = { icon: string; title: string; detail?: string; retry?: boolean };

type LyricsQuery = {
  data?: { instrumental?: boolean | null } | null;
  error: unknown;
  isError: boolean;
  isPending: boolean;
  isLoading: boolean;
  fetchStatus: string;
};

/**
 * What the lyrics pane shows with no lines, on the phone and the TV: Instrumental, a failure
 * (a request waiting for the connection has failed for now, too), or No lyrics available; null
 * while they load. A failed request is not a song without lyrics, so they look different.
 */
export function lyricsEmptyState(lyrics: LyricsQuery): LyricsEmptyState | null {
  if (lyrics.data?.instrumental) return { icon: 'music.note', title: 'Instrumental' };
  const failed = lyrics.isError || (lyrics.isPending && lyrics.fetchStatus === 'paused');
  if (failed) {
    const failure = loadFailure(lyrics.error);
    return { icon: failure.connection ? 'wifi.exclamationmark' : 'exclamationmark.circle', title: 'Couldn’t load lyrics', detail: failure.description, retry: failure.retry };
  }
  return lyrics.isLoading ? null : { icon: 'quote.bubble', title: 'No lyrics available' };
}
