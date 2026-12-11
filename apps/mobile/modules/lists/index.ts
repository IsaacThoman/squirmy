import { requireNativeView, requireOptionalNativeModule } from 'expo';
import type { ComponentType, ReactNode } from 'react';
import type { ViewProps } from 'react-native';

/** A menu entry as the native list reads it: `MenuEntry` (`src/native/menuEntries.ts`) with a subtitle, and inline sections. */
export type ListMenuEntry = {
  id: string;
  title: string;
  subtitle?: string;
  icon?: string;
  destructive?: boolean;
  /** The current choice of a submenu, shown with a checkmark. */
  checked?: boolean;
  /** A submenu, or with `inline` a section of the menu set apart by lines (SwiftUI's `Divider`). */
  children?: readonly ListMenuEntry[];
  inline?: boolean;
  /** With `inline`: its entries in a row across the menu (UIKit's medium elements). */
  row?: boolean;
  /** What VoiceOver reads, when the title is not enough. */
  label?: string;
};

/**
 * How a section's heading sticks: to the top, or under the heading `below` names; until the end
 * of its section pushes it off (`limit: 'section'`) or for good (`'none'`); fading as it goes
 * under what is pinned above it (`fades`).
 */
export type ListPin = { below?: string; limit: 'section' | 'none'; fades?: boolean };

export type ListSection = {
  id: string;
  /**
   * What the rows are: a song of the queue, the song playing, or a song of a list (`song`); for the
   * browse screens a row of a grid's tiles, a rail, a collection's row or a section's title (`BrowseContent`).
   */
  kind: 'queue' | 'nowPlaying' | 'song' | BrowseKind;
  /** The id of the section's heading, whose content comes with the rows'. */
  header?: string;
  headerKind?: 'heading' | 'toggles';
  /** Row ids, unique across the list. */
  items: readonly string[];
  /** How far rows and the heading stand in from the edges, in points. */
  inset?: number;
  /** How far they stand in from the trailing edge, where it differs. */
  insetTrailing?: number;
  /** How far before a row's trailing edge its separator ends (list mode). */
  separatorTrailing?: number;
  /** The `ListSlot` of this name is drawn at the start of the section, above its heading and rows, at the list's width. */
  slot?: string;
  /** Rows can be dragged to another place in the section (in list mode, while the list is `editing`). */
  reorder?: boolean;
  /** Rows also move between the sections that `reorder` and share this name (the queue's Next in queue, Next from and Autoplay). */
  moveGroup?: string;
  /** Rows are cut off under the section's pinned heading (in the `clip` header mode). */
  clip?: boolean;
  pin?: ListPin;
};

export type ListSnapshot = {
  sections: readonly ListSection[];
  /** The row or heading the list rests on, and goes back to on each new `homeRequest`. */
  home?: string;
  /** Let go between them, the list settles on `home` or a screen above it. */
  snapsToHome?: boolean;
  bottomPadding?: number;
  /** The swipe actions song and queue rows name (`leading`, `trailing`), by id. */
  swipes?: Readonly<Record<string, ListSwipe>>;
  /** The edges whose first action runs on a full swipe. */
  fullSwipe?: readonly ('leading' | 'trailing')[];
};

/** A swipe action: an SF Symbol drawn alone on `tint` (red when `destructive`); `title` is what VoiceOver reads. */
export type ListSwipe = { id: string; title: string; icon: string; tint?: string; destructive?: boolean };

/** What a song row shows (`SongRowCell`). */
export type ListSong = {
  title: string;
  explicit?: boolean;
  /** The second line: the credit, who added it, or that it is still loading. */
  detail?: string;
  /** The download's state, after the title (and its explicit badge). */
  mark?: ListMark;
  /** The track's number, in place of the cover. */
  number?: string;
  cover?: ListCover;
  /** The song playing: the bars (`playing`, `paused`) or a spinner (`loading`) in place of the number or over the cover. */
  state?: 'playing' | 'paused' | 'loading';
  /** It can't play here: gray, its number or cover faded. */
  unavailable?: boolean;
  heart?: ListHeart;
  /** "Continue from here", left of the heart: what VoiceOver reads for it. */
  continueLabel?: string;
  /** What VoiceOver reads for the row, which plays the song. */
  label: string;
  /** What VoiceOver reads for the song while the list is edited ("Starlight Drift by Velvet Horizon"): the reorder handle says "Reorder" and this. */
  editLabel?: string;
  menuLabel?: string;
  /** Swipe actions by id (`ListSnapshot.swipes`), nearest the edge first. */
  leading?: readonly string[];
  trailing?: readonly string[];
  /** False: no separator under the row (the song playing). */
  separator?: boolean;
};

export type ListCover = { uri: string; key?: string; thumbhash?: string };

/** The browse screens' kinds of row (`BrowseCells.swift`). */
export type BrowseKind = 'tiles' | 'rail' | 'collection' | 'browseTitle' | 'browseNote';

/**
 * A collection's cover: its artwork, four covers as a mosaic, a built-in list's gradient with its
 * symbol, or the placeholder `icon`. `mark`: a symbol in a dark circle at its corner (a station).
 */
export type CoverArt = {
  covers?: readonly ListCover[];
  gradient?: readonly string[];
  symbol?: string;
  round?: boolean;
  radius?: number;
  icon?: string;
  mark?: string;
  /** A made cover (`madeCover`): `name` in white on `tone`, over `covers` in a row. */
  name?: string;
  tone?: string;
};

/**
 * A download's state, after a title: `symbol` in `tone`, or with `progress` (0 to 1) a ring that
 * fills in the accent colour.
 */
export type ListMark = { symbol: string; tone: 'accent' | 'quiet' | 'danger'; progress?: number };

/** A collection as a tile or a row, named by its key. */
export type TileSpec = {
  id: string;
  title: string;
  subtitle: string;
  cover: CoverArt;
  dim?: boolean;
  pinned?: boolean;
  /** The collection's download, after its title. */
  mark?: ListMark;
  /** A long press (and a row's ⋯) opens a menu whose entries come from `onMenuRequest`. */
  menu?: boolean;
  /** It opens a page that zooms out of its cover. */
  zoom?: boolean;
  disabled?: boolean;
  /** A station starting: VoiceOver reads its label ("Starting…") again as it changes. */
  busy?: boolean;
  label?: string;
  menuLabel?: string;
};

/** What a browse row shows; each kind reads its own fields. */
export type BrowseContent = {
  /** A grid's row, or a rail's tiles. */
  tiles?: readonly TileSpec[];
  /** Each tile's width, or a row's cover's. */
  size?: number;
  row?: TileSpec;
  title?: string;
  detail?: string;
  action?: { title: string; label: string; icon?: string };
  /** Room above a section's title, or above a grid's first row when it has no title. */
  top?: number;
  /** A grid's row of small tiles: each its cover and one line of title, no subtitle (Home's recently played). */
  compact?: boolean;
  /** Between a grid's tiles, where it isn't 12 points: what whole-point tiles leave of the row (`gridLayout`). */
  gap?: number;
};

/** What a row or heading shows. Each kind reads its own fields. */
export type ListItem =
  | {
    kind: 'queue';
    title: string;
    detail?: string;
    titleTone?: 'pending' | 'faded';
    detailTone?: 'faded';
    faded?: boolean;
    cover?: ListCover;
    label: string;
    /** A press and hold on the row opens its menu (`onMenuRequest` with `menu: 'row'`). */
    menu?: boolean;
    menuLabel?: string;
    /** VoiceOver's custom actions, each chosen as the menu entry of its id. */
    actions?: readonly { id: string; title: string }[];
    /** The song's heart, as a song row's: `liked` while saved, drawn in the theme's `liked`. */
    heart?: ListHeart;
    /**
     * The swipe actions of each edge, by id (`ListSnapshot.swipes`): a swipe reveals the first as a
     * pill, and a full swipe (`fullSwipe`) runs it (`onAction` `swipe`, with its id).
     */
    leading?: readonly string[];
    trailing?: readonly string[];
  }
  | {
    kind: 'nowPlaying';
    title: string;
    detail?: string;
    /** What VoiceOver reads for the title and artist (or the status). */
    label?: string;
    /** In place of `detail`, in the accent colour: what playback has to say. */
    status?: string;
    statusAction?: string;
    cover?: ListCover;
    heart?: ListHeart;
    menu?: boolean;
    menuLabel?: string;
    /** The title and artist open a menu of links (`onMenuRequest` with `menu: 'links'`). */
    links?: boolean;
    linksHint?: string;
  }
  | {
    kind: 'heading';
    title: string;
    detail?: string;
    symbol?: string;
    symbolTone?: 'quiet';
    action?: { id: string; label: string; spoken?: string };
  }
  | { kind: 'toggles'; toggles: readonly { id: string; symbol: string; label: string; active: boolean }[] }
  | { kind: 'song'; song: ListSong }
  | { kind: BrowseKind; browse: BrowseContent };

/** A heart: `liked` saved (the theme's `liked`), `accent`, `danger` a change the server refused; otherwise off. */
export type ListHeart = { icon: string; label: string; selected: boolean; tone?: 'liked' | 'accent' | 'danger' };

/** The palette rows are drawn in (`useColors`), and how far a gray row's cover fades. */
export type ListTheme = {
  text: string; muted: string; quiet: string; accent: string; onAccent: string; danger: string;
  chip: string; surface: string; fadedTitle: string; fadedCredit: string; fadedOpacity: number;
  /** Separators. */
  stroke?: string;
  /** The playing bars beside a numbered row. */
  nowPlaying?: string;
  /** A liked heart (`tone: 'liked'`): the app's purple, kept over a cover where `accent` is white or black. Defaults to `accent`. */
  liked?: string;
};

export type ListAction =
  | { type: 'play' | 'heart' | 'status' | 'continue'; item: string }
  | { type: 'select' | 'header' | 'toggle' | 'swipe'; item: string; id: string }
  /** A tile or collection row (`id`, its key) in row `item` was tapped, or a finger landed on it. */
  | { type: 'open' | 'pressIn'; item: string; id: string }
  /** A section title's button ("See all"). */
  | { type: 'action'; item: string };

export type NativeListProps = ViewProps & {
  listId: string;
  /** `ListTheme` as JSON. */
  theme: string;
  /** `clip`: rows are cut off under a pinned heading. `soft`: they scroll on under it, under the system's soft edge. */
  headerMode: 'clip' | 'soft';
  homeRequest: number;
  /** The song playing's row shows; hidden while the player's own artwork and compact header are on their way to or from it. */
  nowPlayingRowShown?: boolean;
  /** `pinned` (the queue's headings that pin) or `list`: the system's list, with its separators, swipe actions and reorder handles. */
  layoutMode?: 'pinned' | 'list';
  /** Rows of sections that `reorder` show their handles (list mode). */
  editing?: boolean;
  /** Now Playing covers the list: the playing bars hold still. */
  covered?: boolean;
  /** False for a short list inside a page that scrolls. */
  scrollEnabled?: boolean;
  /** As tall as its rows: the list sets its own height (a short list inside a page that scrolls). */
  fitsContent?: boolean;
  /** Draws the rows this many text sizes above the reader's (the queue in an iPad's side pane, read from further away). */
  textStep?: number;
  /** `ListSlot`s: React Native content the list draws where its sections say. */
  children?: ReactNode;
  onAction: (event: { nativeEvent: ListAction }) => void;
  /**
   * A row dragged to another place: `section` is where it is now (`fromSection` where it was, another
   * of its `moveGroup` or the same), and `after` the row it now follows (null: first).
   */
  onMove: (event: { nativeEvent: { item: string; section: string; fromSection: string; after: string | null; from: number; to: number } }) => void;
  /** A row's menu, or the song playing's links; in a browse list a tile's or collection row's, `item` its key. */
  onMenuRequest: (event: { nativeEvent: { request: number; item: string; menu: 'row' | 'links' } }) => void;
  /** Rows near the view, by section: `[first, last]` indexes. */
  onVisibleRange: (event: { nativeEvent: { ranges: Record<string, [number, number]> } }) => void;
  /** The list came to rest: how far `home` is below the top of the view. */
  onRest: (event: { nativeEvent: { shift: number } }) => void;
};

type ListsModule = {
  /**
   * A `ListSnapshot` as JSON. A section may leave out `items` (the ids it had in the last
   * snapshot) or send only `append`, the ids added after them; `useListData` does so.
   */
  setSnapshot(listId: string, json: string): Promise<void>;
  updateItems(listId: string, json: string): Promise<void>;
  provideMenu(request: number, json: string): Promise<void>;
  release(listId: string): Promise<void>;
  /** How far `home` is below the top of the list's view right now, or null. */
  homeShift(listId: string): number | null;
  /** Scrolls the list back to its top, as a tab tapped again does. */
  scrollToTop(listId: string, animated: boolean): Promise<void>;
  /** Where a tile's cover is in the window, `[x, y, width, height]`, while it is on screen (the bench's scenarios). */
  tileFrame(listId: string, tile: string): Promise<[number, number, number, number] | null>;
  /** The tiles and rows on screen, top to bottom (the bench's scenarios). */
  visibleTiles(listId: string): Promise<{ tile: string; item: string; frame: [number, number, number, number] }[]>;
};

type ExpoGlobal = { expo?: { getViewConfig?: (moduleName: string, viewName?: string) => unknown } };

/** The native lists module (iOS); null elsewhere, the TV included. */
export const Lists = requireOptionalNativeModule<ListsModule>('SquirmyLists');

/** A native list (`ListView.swift`): iOS only, null elsewhere. */
export const NativeList: ComponentType<NativeListProps> | null = Lists?.setSnapshot
  && (globalThis as ExpoGlobal).expo?.getViewConfig?.('SquirmyLists')
  ? requireNativeView<NativeListProps>('SquirmyLists')
  : null;

export type ListSlotProps = ViewProps & {
  /** The section whose `slot` names it draws it at its start. */
  name: string;
  /** Drawn over the list, still while it scrolls, rather than in it. */
  overlay?: boolean;
  /** An overlay fades in as the list scrolls from the first offset to the second. */
  reveal?: readonly [number, number];
  children?: ReactNode;
};

const NativeListSlot: ComponentType<ListSlotProps> | null = NativeList ? requireNativeView<ListSlotProps>('SquirmyLists', 'ListSlotView') : null;

/**
 * React Native content inside a `NativeList`, as one of its children: a page's header, a heading,
 * a footer (where a section's `slot` names it), or an `overlay`. Laid out at the list's width.
 */
export const ListSlot: ComponentType<ListSlotProps> | null = NativeListSlot;
