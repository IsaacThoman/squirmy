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
