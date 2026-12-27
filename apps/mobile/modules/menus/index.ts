import { requireNativeView, requireOptionalNativeModule } from 'expo';
import type { ComponentType, ReactNode } from 'react';
import type { ModifierConfig } from '@expo/ui/swift-ui/modifiers';

export type NativeActionMenuProps = {
  /** `MenuEntry[]` as JSON, decoded only while the menu is visible. */
  entries: string;
  trigger: 'tap' | 'longPress';
  tapOnly?: boolean;
  updatesWhileOpen?: boolean;
  onSelect: (event: { nativeEvent: { id: string } }) => void;
  modifiers?: ModifierConfig[];
  onGlobalEvent?: (event: { nativeEvent: Record<string, Record<string, unknown>> }) => void;
  children: ReactNode;
};

/** A SwiftUI menu built from data, for inside an Expo UI `Host` (iOS and tvOS). Use `ActionMenu` from `src/native/ActionMenu`. */
export const NativeActionMenu: ComponentType<NativeActionMenuProps> = requireNativeView('SquirmyMenus', 'ActionMenuView');

const Menus = requireOptionalNativeModule<{
  setWindowTint?: (hex: string) => void;
  shareLink?: (url: string, title: string, image: string | null) => Promise<boolean>;
}>('SquirmyMenus');

/**
 * iPhone and iPad: the system share sheet for `url`, its header showing `title` and the artwork
 * at `image` rather than the link's own page. Null where the app has no such module (Android).
 */
export const shareLinkNatively = Menus?.shareLink
  ? (url: string, title: string, image: string | null) => Menus.shareLink!(url, title, image)
  : null;

/** iPhone and iPad: sets the windows' tint (`#RRGGBB`), so alerts and text fields take the accent. Nothing elsewhere. */
export function setWindowTint(hex: string): void {
  Menus?.setWindowTint?.(hex);
}
