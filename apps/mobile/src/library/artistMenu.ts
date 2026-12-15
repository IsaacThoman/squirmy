import { playActions } from './albumActions';
import type { RowAction } from './BrowseControls';

export type ArtistMenuState = {
  offline: boolean;
  /** The tile's summary, before the page loads: what the artist has is not known yet. */
  placeholder: boolean;
  blocked: boolean;
  /** Something of the artist plays for this viewer. */
  playable: boolean;
  /** The artist's top songs, which the quick row plays and queues. */
  topSongs: number;
  /** Whether Similar songs is supported by this server. */
  similar?: boolean;
  /** Whether sharing is supported by this server. */
  share?: boolean;
  /** Whether blocking artists is supported by this server. */
  blocks?: boolean;
};

export type ArtistMenuRunners = {
  play: (shuffle: boolean) => void;
  enqueue: (placement: 'next' | 'last') => void;
  similarSongs: () => void;
  share: () => void;
  toggleBlocked: () => void;
};

/**
 * An artist page's ⋯ menu, the same on iOS and Android: Similar songs and Block artist alone
 * made the one collection whose menu could not play it (collections play from their menu since
 * 2026-11-25). It leads with what plays the top songs (Play, Shuffle, Play next, Add to queue),
 * as an album's does, then Similar songs, Share (a link to the artist on the server's web app)
 * and Block artist. On Android, with three actions beside its quick row it opens as an anchored
 * menu (`anchoredMenu`), not a sheet; iOS's system menu sets them in its sections.
 */
export function artistMenu(state: ArtistMenuState, run: ArtistMenuRunners): RowAction[] {
  if (state.offline) return [];
  const allowSimilar = state.similar !== false;
  const allowShare = state.share !== false;
  const allowBlocks = state.blocks !== false;
  const similar: RowAction[] = allowSimilar && !state.placeholder && state.playable
    ? [{ title: 'Similar songs', icon: 'waveform', onPress: run.similarSongs }] : [];
  const block: RowAction = { title: state.blocked ? 'Unblock artist' : 'Block artist', icon: 'nosign', onPress: run.toggleBlocked };
  return [
    ...playActions(!state.placeholder && state.playable && state.topSongs > 0, run),
    ...similar,
    ...allowShare && !state.placeholder ? [{ title: 'Share', icon: 'square.and.arrow.up', onPress: run.share }] : [],
    // Block is drawn red, after a divider, as every destructive action; unblocking is not.
    ...allowBlocks ? [state.blocked ? block : { ...block, destructive: true }] : [],
  ];
}
