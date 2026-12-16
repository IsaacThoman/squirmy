import { librarySave } from '@squirmy/client-core';
import type { ListCover, ListItem, ListSection, ListSnapshot, ListSong, ListSwipe } from '../../modules/lists';
import type { DownloadMark } from '../downloads/model';
import { STILL_LOADING_LABEL } from '../player/loading';
import type { LoadingPhase } from '../player/loading';
import { spokenDuration } from './duration';
import { heartButton } from './heart';
import { pressVerb, type SongRowItem } from './rows';
import { continueAction, type TrackAction } from './trackActionList';

/**
 * A row's swipe actions: Add to queue (to the end of Next in queue) leads, and a full swipe runs
 * it; Play next trails, after Remove from playlist in a playlist.
 */
export const songSwipes = {
  next: { id: 'next', title: 'Play next', icon: 'text.line.first.and.arrowtriangle.forward', tint: '#8071D4' },
  last: { id: 'last', title: 'Add to queue', icon: 'text.line.last.and.arrowtriangle.forward', tint: '#3D826D' },
  remove: { id: 'remove', title: 'Remove from playlist', icon: 'trash', destructive: true },
} as const satisfies Record<string, ListSwipe>;

/** What a swipe or the heart does, as the song's own actions. */
export const quickActions = {
  next: { id: 'next', title: 'Play next', icon: 'text.line.first.and.arrowtriangle.forward' },
  last: { id: 'last', title: 'Add to queue', icon: 'text.line.last.and.arrowtriangle.forward' },
  like: { id: 'like', title: librarySave({ liked: false }).label, icon: 'heart' },
  unlike: { id: 'unlike', title: librarySave({ liked: true }).label, icon: 'heart.slash' },
} satisfies Record<string, TrackAction>;

/** What a row shows that its own data doesn't say: the library, playback and the device, read when it is drawn. */
export type SongRowState = {
  liked: boolean;
  /** The heart change the server just refused (`useLikeFailure`). */
  likeFailure?: boolean;
  playable: boolean;
  /** Why it can't play (`unavailableReason`), when it can't. */
  reason?: string;
  /** The download's mark (`trackMark`). */
  mark?: DownloadMark | null;
  /** How long a playable song is kept on this device, shown while disconnected. */
  local?: 'Downloaded' | 'Cached';
  /** `playing` or `paused` while it is the current song. */
  current: 'playing' | 'paused' | null;
  loading: LoadingPhase;
  /** The current song, playing from another list than this one (`useCurrentElsewhere`). */
  elsewhere: boolean;
  cover?: ListCover;
};

/** VoiceOver's equivalent of the song's download mark, including the progress ring. */
function spokenDownload(mark: DownloadMark | null | undefined): string | undefined {
  switch (mark?.symbol) {
    case 'arrow.down.circle.fill': return 'Downloaded';
    case 'arrow.down.circle.dotted': return mark.progress === undefined ? 'Waiting to download' : `Downloading ${Math.round(mark.progress * 100)}%`;
    case 'exclamationmark.circle.fill': return 'Download failed';
    case 'exclamationmark.circle': return 'Not available to download';
  }
}

/**
 * A row of a song list as the native list draws it (`SongRowCell`): what the SwiftUI row drew,
 * from the row's data and its state. No lengths, as Apple Music's rows have none; VoiceOver
 * still says each numbered song's.
 */
export function songListItem(row: SongRowItem, state: SongRowState, { noSwipes = false }: { noSwipes?: boolean } = {}): Extract<ListItem, { kind: 'song' }> {
  const { track, number } = row;
  const { playable, current, loading } = state;
  const spoken = number !== undefined ? spokenDuration(track.durationMs) : null;
  const kind = state.local ?? row.kind;
  const credit = kind ? `${kind} · ${track.artistCredit}` : track.artistCredit;
  const secondLine = [row.showArtist && credit, row.addedByName && `Added by ${row.addedByName}`].filter(Boolean).join(' · ');
  const detail = loading === 'slow' && current ? STILL_LOADING_LABEL : secondLine || undefined;
  const heart = heartButton(state.liked, track.title, state.likeFailure);
  // Even a downloaded song can be blocked. Say why it can't play in that case.
  const status = playable ? spokenDownload(state.mark) ?? state.local : row.forceUnavailable ?? state.reason;
  // The song, as VoiceOver names it beside the reorder handle while the list is edited; the row's label says what a tap does first.
  const editLabel = `${track.title} by ${track.artistCredit}`;
  const label = `${playable ? `${pressVerb(state.elsewhere ? null : current)} ` : ''}${editLabel}${
    row.addedByName ? `, added by ${row.addedByName}` : ''}${track.explicit ? ', Explicit' : ''}${spoken ? `, ${spoken}` : ''}${
    status ? `, ${status}` : ''}${!playable && row.opens ? '. Opens its album' : ''}`;
  const song: ListSong = {
    title: track.title,
    ...track.explicit ? { explicit: true } : {},
    ...detail ? { detail } : {},
    ...state.mark ? { mark: state.mark } : {},
    ...number !== undefined ? { number: String(number) } : state.cover ? { cover: state.cover } : {},
    ...current ? { state: loading !== 'none' ? 'loading' as const : current } : {},
    ...playable ? {} : { unavailable: true },
    heart: { icon: heart.icon, label: heart.label, selected: heart.selected, ...heart.failed ? { tone: 'danger' as const } : heart.selected ? { tone: 'liked' as const } : {} },
    ...state.elsewhere && playable ? { continueLabel: continueAction.title } : {},
    label,
    editLabel,
    menuLabel: `More options for ${track.title}`,
    ...!noSwipes && playable ? { leading: [songSwipes.last.id] } : {},
    ...!noSwipes ? { trailing: trailingSwipes(Boolean(row.playlist), playable, current !== null) } : {},
  };
  return { kind: 'song', song };
}

/** Remove from playlist nearest the edge, then Play next (not for the song playing, which is next already). */
function trailingSwipes(inPlaylist: boolean, playable: boolean, current: boolean): string[] {
  const ids: string[] = [];
  if (inPlaylist) ids.push(songSwipes.remove.id);
  if (playable && !current) ids.push(songSwipes.next.id);
  return ids;
}

/** Where a short list's separators stopped short of the row's end, as SwiftUI's plain list left them. */
export const shortListSeparatorEnd = 16;

/** A section of a page's songs: its rows, and React Native content drawn above them (a disc's heading). */
export type SongSectionShape = { id: string; rows: readonly string[]; heading?: boolean; reorder?: boolean; separatorTrailing?: number };

/**
 * A page of songs as a native list: its header, each section of songs (under its heading, when it
 * has one), its footer, any extra browse sections (such as an album's cover rails), and content
 * after them. Rows are inset from the screen's edges (`inset`, `insetTrailing`); each section's
 * rows are its own, by id, and a heading, header, footer or after slot is named on its section.
 */
export function songListSnapshot({ sections, header, footer, extra, after, inset, insetTrailing, bottomPadding }: {
  sections: readonly SongSectionShape[]; header: boolean; footer: boolean;
  extra?: readonly ListSection[]; after?: boolean;
  inset: number; insetTrailing?: number; bottomPadding: number;
}): ListSnapshot {
  const list: ListSection[] = [];
  if (header) list.push({ id: 'header', kind: 'song', items: [], slot: 'header' });
  for (const section of sections) {
    list.push({
      id: `section:${section.id}`, kind: 'song', items: section.rows, inset,
      ...insetTrailing !== undefined && insetTrailing !== inset ? { insetTrailing } : {},
      ...section.heading ? { slot: `heading:${section.id}` } : {},
      ...section.reorder ? { reorder: true } : {},
      ...section.separatorTrailing ? { separatorTrailing: section.separatorTrailing } : {},
    });
  }
  if (footer) list.push({ id: 'footer', kind: 'song', items: [], slot: 'footer' });
  if (extra?.length) list.push(...extra);
  if (after) list.push({ id: 'after', kind: 'song', items: [], slot: 'after' });
  return { sections: list, bottomPadding, swipes: songSwipes, fullSwipe: ['leading'] };
}

/** A row's id in the list: unique across its sections (a playlist may list a song twice, an album's discs number from 1). */
export const songRowId = (sectionId: string, key: string) => `${sectionId}|${key}`;

/** The section and row key of a row id, or null for one that isn't a song row. */
export function songRowOfId(id: string): { section: string; key: string } | null {
  const bar = id.indexOf('|');
  return bar < 0 ? null : { section: id.slice(0, bar), key: id.slice(bar + 1) };
}

/** How far ahead of what the list says is near the view rows get their content: a fling's worth. */
export const songRowsAhead = 75;

/** The first and last indexes of the rows near the view in a section of `count` rows, as `nearView` counts them (first past last for none). */
export function nearRows(range: readonly [number, number] | undefined, count: number): readonly [number, number] {
  const [first, last] = range ?? [0, 24];
  return [Math.max(0, first - songRowsAhead), Math.min(count - 1, last + songRowsAhead)];
}

/** Whether the row at `index` is near the view: within `songRowsAhead` of the range the list reported (or the first rows before it has). */
export function nearView(index: number, range: readonly [number, number] | undefined): boolean {
  const [first, last] = range ?? [0, 24];
  return index >= first - songRowsAhead && index <= last + songRowsAhead;
}

/**
 * A section's row ids with `item` moved to just after `after` (null: to the top), as the list
 * shows them once a row is dropped there. Null when either row isn't in it.
 */
export function movedOrder(ids: readonly string[], item: string, after: string | null): string[] | null {
  if (!ids.includes(item) || (after !== null && !ids.includes(after))) return null;
  const rest = ids.filter(id => id !== item);
  rest.splice(after === null ? 0 : rest.indexOf(after) + 1, 0, item);
  return rest;
}

/**
 * Where a playlist row dragged after `after` (null: to the top) lands, as `SongListProps.playlist.onMove`
 * takes it: its index in the list once moved. Null when nothing moves or a row isn't there.
 */
export function playlistMoveIndex(itemIds: readonly string[], itemId: string, after: string | null): number | null {
  const from = itemIds.indexOf(itemId);
  if (from < 0) return null;
  const rest = itemIds.filter(id => id !== itemId);
  const index = after === null ? 0 : rest.indexOf(after) + 1;
  if (after !== null && index === 0) return null;
  return index === from ? null : index;
}
