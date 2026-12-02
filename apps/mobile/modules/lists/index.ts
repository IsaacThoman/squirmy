import { requireNativeView, requireOptionalNativeModule } from 'expo';
import type { ComponentType } from 'react';
import type { ViewProps } from 'react-native';

/** A menu entry as the native list reads it: `MenuEntry` (`src/native/menuEntries.ts`) with a subtitle, and inline sections. */
export type ListMenuEntry = {
  id: string;
  title: string;
  subtitle?: string;
  icon?: string;
  destructive?: boolean;
  /** A submenu, or with `inline` a section of the menu set apart by lines (SwiftUI's `Divider`). */
  children?: readonly ListMenuEntry[];
  inline?: boolean;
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
  /** What the rows are: a song of the queue, or the song playing. */
  kind: 'queue' | 'nowPlaying';
  /** The id of the section's heading, whose content comes with the rows'. */
  header?: string;
  headerKind?: 'heading' | 'toggles';
  /** Row ids, unique across the list. */
  items: readonly string[];
  /** How far rows and the heading stand in from the edges, in points. */
  inset?: number;
  /** Rows can be dragged to another place in the section. */
  reorder?: boolean;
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
};

export type ListCover = { uri: string; key?: string; thumbhash?: string };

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
    menu?: boolean;
    menuLabel?: string;
    /** VoiceOver's custom actions, each chosen as the menu entry of its id. */
    actions?: readonly { id: string; title: string }[];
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
    heart?: { icon: string; label: string; selected: boolean; tone?: 'accent' | 'danger' };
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
  | { kind: 'toggles'; toggles: readonly { id: string; symbol: string; label: string; active: boolean }[] };

/** The palette rows are drawn in (`useColors`), and how far a gray row's cover fades. */
export type ListTheme = {
  text: string; muted: string; quiet: string; accent: string; onAccent: string; danger: string;
  chip: string; surface: string; fadedTitle: string; fadedCredit: string; fadedOpacity: number;
};

export type ListAction =
  | { type: 'play' | 'heart' | 'status'; item: string }
  | { type: 'select' | 'header' | 'toggle'; item: string; id: string };

export type NativeListProps = ViewProps & {
  listId: string;
  /** `ListTheme` as JSON. */
  theme: string;
  /** `clip`: rows are cut off under a pinned heading. `soft`: they scroll on under it, under the system's soft edge. */
  headerMode: 'clip' | 'soft';
  homeRequest: number;
  /** The song playing's artwork shows; hidden while the player's own flies to or from it. */
  nowPlayingArtworkShown?: boolean;
  onAction: (event: { nativeEvent: ListAction }) => void;
  /** A row dragged to another place in its section: `after` is the row it now follows (null: first). */
  onMove: (event: { nativeEvent: { item: string; section: string; after: string | null; from: number; to: number } }) => void;
  onMenuRequest: (event: { nativeEvent: { request: number; item: string; menu: 'row' | 'links' } }) => void;
  /** Rows near the view, by section: `[first, last]` indexes. */
  onVisibleRange: (event: { nativeEvent: { ranges: Record<string, [number, number]> } }) => void;
  /** The list came to rest: how far `home` is below the top of the view. */
  onRest: (event: { nativeEvent: { shift: number } }) => void;
};

type ListsModule = {
  setSnapshot(listId: string, json: string): Promise<void>;
  updateItems(listId: string, json: string): Promise<void>;
  provideMenu(request: number, json: string): Promise<void>;
  release(listId: string): Promise<void>;
  /** How far `home` is below the top of the list's view right now, or null. */
  homeShift(listId: string): number | null;
};

type ExpoGlobal = { expo?: { getViewConfig?: (moduleName: string, viewName?: string) => unknown } };

/** The native lists module (iOS); null elsewhere, the TV included. */
export const Lists = requireOptionalNativeModule<ListsModule>('SquirmyLists');

/** A native list (`ListView.swift`): iOS only, null elsewhere. */
export const NativeList: ComponentType<NativeListProps> | null = Lists?.setSnapshot
  && (globalThis as ExpoGlobal).expo?.getViewConfig?.('SquirmyLists')
  ? requireNativeView<NativeListProps>('SquirmyLists')
  : null;
