import { createViewModifierEventListener, type ModifierConfig } from '@expo/ui/swift-ui/modifiers';
import { useMemo, useRef, type ReactElement } from 'react';
import { NativeSwipeRow } from '../../modules/menus';

/** A swipe action: an SF Symbol drawn alone on `tint`, or red when `destructive`. `title` is what VoiceOver reads. */
export type SwipeEntry = { id: string; title: string; icon: string; tint?: string; destructive?: boolean };

/**
 * A row of a SwiftUI `List` with swipe actions, as Expo UI's `SwipeActions` with icon-only
 * buttons. The actions go to the native side as data, where Expo UI makes a native view of
 * each button and edge for every row whether or not it is ever swiped. An edge without
 * actions (`undefined`) does not swipe. `modifiers` go on the row, such as its list row insets.
 */
export function SwipeRow({ leading, trailing, leadingFullSwipe = true, trailingFullSwipe = true, onSelect, modifiers, children }: {
  leading?: readonly SwipeEntry[];
  trailing?: readonly SwipeEntry[];
  leadingFullSwipe?: boolean;
  trailingFullSwipe?: boolean;
  /** Called with the chosen action's `id`. */
  onSelect: (id: string) => void;
  modifiers?: ModifierConfig[];
  children: ReactElement;
}) {
  const select = useRef(onSelect);
  select.current = onSelect;
  const events = useMemo(() => modifiers && createViewModifierEventListener(modifiers), [modifiers]);
  return <NativeSwipeRow leading={leading && JSON.stringify(leading)} trailing={trailing && JSON.stringify(trailing)}
    leadingFullSwipe={leadingFullSwipe} trailingFullSwipe={trailingFullSwipe} modifiers={modifiers} {...events}
    onSelect={event => select.current(event.nativeEvent.id)}>
    {children}
  </NativeSwipeRow>;
}
