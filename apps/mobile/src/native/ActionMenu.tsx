import { createViewModifierEventListener, type ModifierConfig } from '@expo/ui/swift-ui/modifiers';
import { useMemo, useRef, type ReactElement, type ReactNode } from 'react';
import { NativeActionMenu } from '../../modules/menus';
import { menuEntriesJson, type MenuEntry } from './menuEntries';

export type { MenuEntry } from './menuEntries';

/**
 * A SwiftUI menu built from data: on `tap` of `anchor` (a menu button, as Expo UI's `Menu`
 * with a label) or on a long press of it (`longPress`, as Expo UI's `ContextMenu` around it).
 * The entries go to the native side as one prop and become menu items only when the menu
 * opens, where Expo UI makes a native view (and React element) of every entry of every menu
 * up front: dozens per song row, most of a list's mounts. `children`, Expo UI menu items, come
 * after the entries, for the few menus with entries of their own kind (a submenu that shows
 * the playback speed). Inside a `Host`, as any Expo UI view.
 */
export function ActionMenu({ trigger, entries, onSelect, anchor, tapOnly, updatesWhileOpen, modifiers, children }: {
  trigger: 'tap' | 'longPress';
  /**
   * The `anchor` is a `Button` that should run only on a tap (no `buttonStyle` of its own): a
   * finger that moves, such as a swipe across a list row, never presses it.
   */
  tapOnly?: boolean;
  /** Keep the visible items of an iOS tap menu in sync with the current playback session. */
  updatesWhileOpen?: boolean;
  entries: readonly MenuEntry[];
  /** Called with the chosen entry's `id`. */
  onSelect: (id: string) => void;
  /** What the menu opens from: one Expo UI view. */
  anchor: ReactElement;
  modifiers?: ModifierConfig[];
  children?: ReactNode;
}) {
  const json = useMemo(() => menuEntriesJson(entries), [entries]);
  // The latest handler, without a new native prop on each render.
  const select = useRef(onSelect);
  select.current = onSelect;
  const events = useMemo(() => modifiers && createViewModifierEventListener(modifiers), [modifiers]);
  return <NativeActionMenu entries={json} trigger={trigger} tapOnly={tapOnly} updatesWhileOpen={updatesWhileOpen} modifiers={modifiers} {...events}
    onSelect={event => select.current(event.nativeEvent.id)}>
    {anchor}
    {children}
  </NativeActionMenu>;
}
