import { playActions } from './albumActions';
import type { RowAction } from './BrowseControls';

export type ArtistMenuState = {
  /** Android's sheet: the quick row and Share too. iOS keeps its short menu. */
  android: boolean;
  offline: boolean;
  /** The tile's summary, before the page loads: what the artist has is not known yet. */
  placeholder: boolean;
  blocked: boolean;
  /** Something of the artist plays for this viewer. */
  playable: boolean;
  /** The artist's top songs, which the quick row plays and queues. */
  topSongs: number;
};

export type ArtistMenuRunners = {
  play: (shuffle: boolean) => void;
  enqueue: (placement: 'next' | 'last') => void;
  similarSongs: () => void;
  share: () => void;
  toggleBlocked: () => void;
};

/**
 * An artist page's ⋮ menu. On iOS: Similar songs and Block artist. On Android a sheet with
 * only those two was a tall sheet for two rows, and the one collection whose ⋮ could not play
 * it (collections play from ⋮ since 2026-11-25): its sheet leads with the quick row (Play,
 * Shuffle, Play next, Add to queue, of the top songs) as an album's does, then Similar songs,
 * Share (a link to the artist on the server's web app) and Block artist. With three actions
 * beside its quick row it opens as an anchored menu (`anchoredMenu`), not a sheet.
 */
export function artistMenu(state: ArtistMenuState, run: ArtistMenuRunners): RowAction[] {
  if (state.offline) return [];
  const similar: RowAction[] = !state.placeholder && state.playable
    ? [{ title: 'Similar songs', icon: 'waveform', onPress: run.similarSongs }] : [];
  const block: RowAction = { title: state.blocked ? 'Unblock artist' : 'Block artist', icon: 'nosign', onPress: run.toggleBlocked };
  if (!state.android) return [...similar, block];
  return [
    ...playActions(!state.placeholder && state.playable && state.topSongs > 0, run),
    ...similar,
    ...!state.placeholder ? [{ title: 'Share', icon: 'square.and.arrow.up', onPress: run.share }] : [],
    // Android draws Block in `error`, after a divider, as every destructive action; unblocking is not.
    state.blocked ? block : { ...block, destructive: true },
  ];
}
