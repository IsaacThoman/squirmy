import type { PlaybackContext, TrackSummary } from '@squirmy/contracts';
import { useMemo, useRef, type ReactElement } from 'react';
import type { SharedValue } from 'react-native-reanimated';
import type { SongListProps } from './SongList';

/** One row of a song list. It holds no callbacks, so a row redraws only when its own data changes. */
export type SongRowItem = {
  key: string;
  track: TrackSummary;
  addedByName?: string | null;
  /** Its index in the list's `tracks`. */
  index: number;
  /** The position shown instead of the cover, in a numbered list. */
  number?: number;
  /** The playlist the row is an item of, when it can be edited. */
  playlist?: { id: string; itemId: string };
  /** Whether the row names the song's artist: not on an album page, where it is the album's artist. */
  showArtist: boolean;
  /** The album whose page the row is on. */
  album?: string;
  /** The artist whose page the row is on. */
  artist?: string;
  /** Said before the artist, where songs are listed among other kinds ("Song · MGMT"). */
  kind?: string;
  /** Pressed while it can't play, the row opens the song's album (`SongListProps.onUnavailable`). */
  opens?: boolean;
  /** Forces the row grayed out and unplayable with this reason (e.g. on a blocked artist's page). */
  forceUnavailable?: string;
  /** Where the list plays from (`SongListProps.context`). */
  context?: PlaybackContext;
};

/** What a row does when pressed. One object per list, which never changes, so no row redraws for it. */
export type SongRowHandlers = {
  play: (index: number) => void;
  unavailable: (index: number) => void;
  menu: (track: TrackSummary, index: number) => void;
  remove: (itemId: string) => void;
  /** "Continue from here" on the row at `index`, the song playing (`SongListProps.onContinue`). */
  continueFrom: (index: number) => void;
};

/** The rows of a long list, for a virtualized list (`FlatList`) to render. */
export type SongListItems = {
  data: readonly SongRowItem[];
  renderItem: (info: { item: SongRowItem }) => ReactElement;
  keyExtractor: (item: SongRowItem) => string;
  rowHeight: number;
};

/** How close to the end of a list, in points, its next page starts loading. */
export const endThreshold = 900;

/** Whether a list scrolled to `offset`, showing `visible` of its `content` points, is near its end. */
export function nearListEnd(offset: number, visible: number, content: number) {
  'worklet';
  return visible + offset > content - endThreshold;
}

/** A page that is mostly a long list of songs: Liked Songs, a playlist, a mix. */
export type LongSongListProps = {
  songs: SongListProps;
  /** Scrolls above the rows: the page's cover, title, buttons and the songs' heading. */
  header: ReactElement;
  /** Under the rows, such as a spinner while the next page loads. */
  footer?: ReactElement | false;
  /** Called as the end of the rows comes near, to load the next page. */
  onEndReached?: () => void;
  /** Set to the list's scroll offset on the UI thread, for the page's status bar edge and its overscroll fill. */
  scrollOffset: SharedValue<number>;
  /** Space under the last row, for the mini-player and the tab bar. */
  bottomInset: number;
  /** The rows' inset from each side of the screen. */
  inset: number;
};

export function songRows({ tracks, numbered, playlist, album, artist, kind, addedByNames, forceUnavailable, context, opens = false }: Pick<SongListProps, 'tracks' | 'numbered' | 'album' | 'artist' | 'kind' | 'addedByNames' | 'forceUnavailable' | 'context'> & {
  playlist?: Pick<NonNullable<SongListProps['playlist']>, 'id' | 'itemIds'>;
  /** The list has `onUnavailable`. */
  opens?: boolean;
}, from = 0): SongRowItem[] {
  // From `from` on: the rows before it are a list's already (a page added at its end).
  return tracks.slice(from).map((track, at) => {
    const index = from + at;
    const itemId = playlist?.itemIds[index];
    return {
      key: itemId ?? `${track.id}:${index}`,
      track,
      addedByName: addedByNames?.[index],
      index,
      number: numbered ? track.position ?? index + 1 : undefined,
      playlist: playlist && itemId ? { id: playlist.id, itemId } : undefined,
      // On an album page only a song by someone else (a feature, a various-artists album) says who.
      showArtist: !album || track.artistCredit !== album.artistCredit,
      album: album?.id,
      artist,
      kind,
      opens: opens && Boolean(track.album),
      forceUnavailable,
      context,
    };
  });
}

export const songRowKey = (row: SongRowItem) => row.key;

const noRows: readonly string[] = [];

/** The keys of the rows of `trackId` (a playlist may list a song twice); the same empty array when none. */
export function rowsOfTrack(rows: readonly SongRowItem[], trackId: string | null): readonly string[] {
  const keys = trackId ? rows.filter(row => row.track.id === trackId).map(row => row.key) : noRows;
  return keys.length ? keys : noRows;
}

/** The playback actions song rows use. */
type RowPlayback = {
  toggleIfCurrent: (trackId: string, context?: PlaybackContext) => boolean;
  continueFrom: (tracks: readonly TrackSummary[], index: number, context: PlaybackContext) => void;
};

/**
 * Stable handlers that always reach the latest props. Pressing the song that is playing (or
 * paused) pauses or resumes it, as on the web, rather than starting it over: `toggleIfCurrent`
 * is the playback action of that name, which says whether it did. In another list than the one
 * playing (`context`), it starts that list from the song.
 */
export function useSongRowHandlers(
  { tracks, onPlay, onUnavailable, onTrackMenu, playlist, context, onContinue }: Pick<SongListProps, 'tracks' | 'onPlay' | 'onUnavailable' | 'onTrackMenu' | 'playlist' | 'context' | 'onContinue'>,
  playback: RowPlayback,
): SongRowHandlers {
  const latest = useRef({ tracks, onPlay, onUnavailable, onTrackMenu, playlist, context, onContinue, playback });
  latest.current = { tracks, onPlay, onUnavailable, onTrackMenu, playlist, context, onContinue, playback };
  return useMemo(() => ({
    play: index => {
      const track = latest.current.tracks[index];
      if (track && latest.current.playback.toggleIfCurrent(track.id, latest.current.context)) return;
      latest.current.onPlay(index);
    },
    unavailable: index => latest.current.onUnavailable?.(index),
    menu: (track, index) => latest.current.onTrackMenu(track, index),
    remove: itemId => latest.current.playlist?.onRemove(itemId),
    continueFrom: index => {
      const { onContinue, playback, tracks, context } = latest.current;
      if (onContinue) onContinue(index);
      else if (context) playback.continueFrom(tracks, index, context);
    },
  }), []);
}

/** `items` in consecutive groups of `size`, the last one possibly shorter: the rows of a grid. */
export function chunk<T>(items: readonly T[], size: number): T[][] {
  const groups: T[][] = [];
  for (let start = 0; start < items.length; start += size) groups.push(items.slice(start, start + size));
  return groups;
}

/** One titled part of a grid page; `title` is left out when the page shows one part alone. */
export type GridSection<T> = { title?: string; items: readonly T[] };

/** A grid page's list entry: a section's heading, or one row of its tiles. */
export type GridEntry<T> = { key: string; heading: string; first: boolean } | { key: string; row: T[] };

/**
 * The entries of a grid page of sections, in order: each non-empty section's heading (when it
 * has one) and its tiles in rows of `columns`. One list draws them all, so the rows of every
 * section mount as they scroll into view. Keys carry the section, as a tile can be in two.
 */
export function gridSections<T extends { key: string }>(sections: readonly GridSection<T>[], columns: number): GridEntry<T>[] {
  const entries: GridEntry<T>[] = [];
  sections.forEach(({ title, items }, index) => {
    if (!items.length) return;
    if (title) entries.push({ key: `${index}:heading`, heading: title, first: !entries.length });
    for (const row of chunk(items, columns)) entries.push({ key: `${index}:${row[0]!.key}`, row });
  });
  return entries;
}

/** What pressing a playable row does, for VoiceOver: the current song pauses or resumes. */
export function pressVerb(current: 'playing' | 'paused' | null): string {
  return current === 'playing' ? 'Pause' : current === 'paused' ? 'Resume' : 'Play';
}

/** Whether two rows show the same thing. */
export function sameRow(a: SongRowItem, b: SongRowItem) {
  return a === b || (a.key === b.key && a.track === b.track && a.index === b.index && a.number === b.number
    && a.playlist?.itemId === b.playlist?.itemId && a.playlist?.id === b.playlist?.id && a.showArtist === b.showArtist && a.album === b.album && a.artist === b.artist && a.kind === b.kind
    && a.opens === b.opens && a.addedByName === b.addedByName && a.forceUnavailable === b.forceUnavailable
    && a.context?.type === b.context?.type && a.context?.id === b.context?.id);
}
