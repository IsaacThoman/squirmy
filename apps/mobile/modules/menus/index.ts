import { requireNativeView } from 'expo';
import type { ComponentType, ReactNode } from 'react';
import type { ModifierConfig } from '@expo/ui/swift-ui/modifiers';

export type NativeActionMenuProps = {
  /** `MenuEntry[]` as JSON: one prop, read by the native side only when the menu opens. */
  entries: string;
  trigger: 'tap' | 'longPress';
  tapOnly?: boolean;
  onSelect: (event: { nativeEvent: { id: string } }) => void;
  modifiers?: ModifierConfig[];
  onGlobalEvent?: (event: { nativeEvent: Record<string, Record<string, unknown>> }) => void;
  children: ReactNode;
};

/** A SwiftUI menu built from data, for inside an Expo UI `Host` (iOS and tvOS). Use `ActionMenu` from `src/native/ActionMenu`. */
export const NativeActionMenu: ComponentType<NativeActionMenuProps> = requireNativeView('SquirmyMenus', 'ActionMenuView');

export type NativeSwipeRowProps = {
  /** `SwipeEntry[]` as JSON; absent, the edge has no swipe actions. */
  leading?: string;
  trailing?: string;
  leadingFullSwipe?: boolean;
  trailingFullSwipe?: boolean;
  onSelect: (event: { nativeEvent: { id: string } }) => void;
  modifiers?: ModifierConfig[];
  onGlobalEvent?: (event: { nativeEvent: Record<string, Record<string, unknown>> }) => void;
  children: ReactNode;
};

/** A list row whose swipe actions come as data (iOS; the TV draws only the row). Use `SwipeRow` from `src/native/SwipeRow`. */
export const NativeSwipeRow: ComponentType<NativeSwipeRowProps> = requireNativeView('SquirmyMenus', 'SwipeRowView');


export type NativeQueueRowProps = {
  title: string;
  /** The quieter line under the title; none when empty. */
  detail: string;
  /** Colours as Expo UI's `foregroundStyle` takes them; the title keeps its own without one. */
  titleColor?: string;
  detailColor?: string;
  menuColor?: string;
  /** The title and detail wrap rather than keep to a line each. */
  wraps: boolean;
  coverOpacity: number;
  coverSize: number;
  /** The least height of the row, which it grows from with its text. */
  minHeight: number;
  /** What VoiceOver reads for the row, whose button plays it. */
  label: string;
  /** `MenuEntry[]` as JSON, read only when the menu opens; no menu button without it. */
  menu?: string;
  menuLabel: string;
  onPlay: () => void;
  onSelect: (event: { nativeEvent: { id: string } }) => void;
  /** The row's height, sent when it changes. */
  onHeight: (event: { nativeEvent: { height: number } }) => void;
  modifiers?: ModifierConfig[];
  /** The cover: an `RNHostView`. */
  children: ReactNode;
};

/** A row of the iOS queue as one SwiftUI view, inside a `List`. See `QueueTrack` in `src/player/QueuePage.ios.tsx`. */
export const NativeQueueRow: ComponentType<NativeQueueRowProps> = requireNativeView('SquirmyMenus', 'QueueRowView');

export type NativeRecycledRowsProps = {
  itemKeys: string[];
  revision: number;
  estimatedItemSize: number;
  moveEnabled: boolean;
  insetLeading?: number;
  insetTrailing?: number;
  separatorTint?: string;
  /** The keys of the rows without a separator under them. */
  hiddenSeparators?: readonly string[];
  leadingFullSwipe?: boolean;
  trailingFullSwipe?: boolean;
  onMove: (event: { nativeEvent: { sourceIndices: number[]; destination: number; revision: number } }) => void;
  onWindowChange: (event: { nativeEvent: { first: number; last: number; revision: number } }) => void;
  children: ReactNode;
};

/** The recycled rows of a `List` (iOS). Use `RecycledRows` from `src/native/RecycledRows`. */
export const NativeRecycledRows: ComponentType<NativeRecycledRowsProps> = requireNativeView('SquirmyMenus', 'RecycledRowsView');
/** Holds the slots of `NativeRecycledRows`. */
export const NativeRecycledPool: ComponentType<{ children: ReactNode }> = requireNativeView('SquirmyMenus', 'RecycledPoolView');

export type NativeRecycledSlotProps = {
  itemKey: string;
  index: number;
  revision: number;
  /** `SwipeEntry[]` as JSON; absent, the edge has no swipe actions. */
  leading?: string;
  trailing?: string;
  onSwipe: (event: { nativeEvent: { id: string } }) => void;
  /** The row: one Expo UI view. */
  children: ReactNode;
};

/** One slot of `NativeRecycledRows`: an item's row and its swipe actions. Use `RecycledRow` from `src/native/RecycledRows`. */
export const NativeRecycledSlot: ComponentType<NativeRecycledSlotProps> = requireNativeView('SquirmyMenus', 'RecycledSlotView');
