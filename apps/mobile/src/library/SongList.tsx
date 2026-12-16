import type { PlaybackContext, TrackSummary } from '@squirmy/contracts';
import { SongListRows } from './songListRows';

export type SongListProps = {
  tracks: readonly TrackSummary[];
  /** Display only matching rows. Indices always address the full list, including duplicate songs. */
  only?: ReadonlySet<TrackSummary>;
  addedByNames?: readonly (string | null | undefined)[];
  /** Shows each track's position on its album instead of its cover. */
  numbered?: boolean;
  /** Said before each artist, where songs are listed among other kinds of result ("Song"). */
  kind?: string;
  /** Called with the index of the track in `tracks`. Pressing the current song restarts it instead. */
  onPlay: (index: number) => void;
  /** Called instead of `onPlay` when the current song restarts in the existing queue. */
  onRestart?: () => void;
  /**
   * Called with the index of a song that can't play and has an album, when it is pressed, as
   * search results open its album on the web. Without it such a row's press does nothing.
   */
  onUnavailable?: (index: number) => void;
  onTrackMenu: (track: TrackSummary, index: number) => void;
  /** The rows are a playlist's items, in the same order as `tracks`, which can be removed and (on iOS, while editing) moved. */
  playlist?: {
    id: string;
    itemIds: readonly string[];
    editing: boolean;
    onMove: (itemId: string, toIndex: number) => void;
    onRemove: (itemId: string) => void;
  };
  /** The album whose page the list is: rows name only artists other than the album's, and its menu has no "Go to album". */
  album?: { id: string; artistCredit: string };
  /** The artist whose page the list is on: its menu has no "Go to artist" for them. */
  artist?: string;
  /** Forces every row grayed out and unplayable with this reason (e.g. on a blocked artist's page). */
  forceUnavailable?: string;
  /** No swipe actions: the list sits in something that scrolls sideways, which a swipe has to move. The menu has the same actions. */
  noSwipes?: boolean;
  /**
   * Where the list plays from (what `onPlay` passes as the context). The row of the song
   * playing from another list starts this one when pressed, rather than restarting it, and offers
   * "Continue from here".
   */
  context?: PlaybackContext;
  /**
   * "Continue from here" on the row at `index`, which is the song playing: this list becomes
   * what plays after it. Left out, it continues from `tracks`.
   */
  onContinue?: (index: number) => void;
  /**
   * Android: a liked song's row keeps its filled heart, an unliked one shows none (the menu
   * likes it), for a short list among other things (Home's rails), so the rows stay light.
   */
  quietHearts?: boolean;
};

/** A short list of songs inside a page that scrolls. On iOS a native list (`SongList.ios.tsx`). */
export function SongList(props: SongListProps) {
  return <SongListRows {...props} />;
}
