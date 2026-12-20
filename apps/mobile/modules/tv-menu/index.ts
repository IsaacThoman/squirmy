import { NativeModule, requireNativeView, requireOptionalNativeModule } from 'expo';
import type { ComponentType } from 'react';
import type { NativeSyntheticEvent, ViewProps } from 'react-native';

declare class TVMenuNativeModule extends NativeModule<{
  menuOpenChanged: (event: { open: boolean }) => void;
}> {
  isMenuOpen(): boolean;
}

/** The native module, for listening to whether a system context or button menu is open. */
export function tvMenuModule() {
  return requireOptionalNativeModule<TVMenuNativeModule>('SquirmyTVMenu');
}

export type MenuAction = {
  id: string;
  title: string;
  subtitle?: string;
  /** An SF Symbol. */
  image?: string;
  destructive?: boolean;
  disabled?: boolean;
  checked?: boolean;
  children?: MenuAction[];
  /** Children shown in place, between separators, rather than as a submenu. */
  inline?: boolean;
};

export type TVMenuProps = ViewProps & {
  title?: string;
  actions: MenuAction[];
  onAction?: (event: NativeSyntheticEvent<{ id: string }>) => void;
};

let view: ComponentType<TVMenuProps> | null | undefined;

/** The native view, or null in a build without it. */
export function nativeTVMenu(): ComponentType<TVMenuProps> | null {
  if (view === undefined) {
    try {
      view = requireNativeView<TVMenuProps>('SquirmyTVMenu', 'TVMenuView');
    } catch {
      view = null;
    }
  }
  return view;
}

export type TVButtonProps = ViewProps & {
  title?: string;
  /** An SF Symbol, before the title, or alone in a round button. */
  systemImage?: string;
  /** Filled, for the main action beside quieter ones. */
  prominent?: boolean;
  /** A toggle that is on: a lighter platter with dark ink while resting. */
  selected?: boolean;
  /** The ink of the title and symbol while resting. */
  tint?: string;
  enabled?: boolean;
  /** Opened by a click instead of `onButtonPress`. */
  actions?: MenuAction[];
  onButtonPress?: () => void;
  onAction?: (event: NativeSyntheticEvent<{ id: string }>) => void;
};

let button: ComponentType<TVButtonProps> | null | undefined;

/** The system's own button, or null in a build without it. */
export function nativeTVButton(): ComponentType<TVButtonProps> | null {
  if (button === undefined) {
    try {
      button = requireNativeView<TVButtonProps>('SquirmyTVMenu', 'TVButtonView');
    } catch {
      button = null;
    }
  }
  return button;
}
