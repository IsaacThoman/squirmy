import { memo, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { NativeRecycledPool, NativeRecycledRows, NativeRecycledSlot } from '../../modules/menus';
import { recycledWindow, slotItems } from './recycling';
import type { SwipeEntry } from './SwipeRow';

/** Where an item is drawn. A row hands it to its `RecycledRow`. */
export type RecycledSlot = { itemKey: string; index: number; revision: number };

const noKeys: readonly string[] = [];

export type RecycledRowsProps<T> = {
  /** Replace the array to change the items; the same array keeps every row. */
  data: readonly T[];
  /** A key for each item, unique in `data`. */
  keyExtractor: (item: T, index: number) => string;
  /**
   * Draws an item: a `RecycledRow` given `slot`. A slot is handed other items as the list
   * scrolls, so a row's own state carries over to them. Keep the function the same
   * (`useCallback`): a new one redraws every row.
   */
  children: (info: { item: T; index: number; slot: RecycledSlot }) => ReactElement;
  /** The height of a row before it is drawn. */
  estimatedItemSize?: number;
  /** Rows drawn ahead on each side of those on screen. */
  overscanCount?: number;
  /** Called with the dragged rows' indices and where they were dropped, counted before they were taken out. */
  onMove?: (sourceIndices: number[], destination: number) => void;
  /** Every row's distance from the list's leading and trailing edges (`listRowInsets`). */
  insets?: { leading: number; trailing: number };
  separatorTint?: string;
  /** The keys of the rows without a separator under them. Keep the array the same while they are (`useMemo`). */
  hiddenSeparators?: readonly string[];
  /** Whether a long swipe runs a row's first action on that edge. */
  leadingFullSwipe?: boolean;
  trailingFullSwipe?: boolean;
};

/**
 * The rows of a long SwiftUI `List` (inside it, in a `Host`), drawn only near the screen and
 * handed other items as it scrolls. Expo UI's recycling `List.ForEach` does the same, but `List`
 * looked through every one of its rows (thousands, in a long playlist) each time a row was handed
 * another item, many times a second while it scrolled. Here a row's root is the same whatever it
 * shows: the traits `List` reads from it are the list's props, and only a row's item and its
 * swipe actions (`RecycledRow`) follow its slot. See `modules/menus/ios/RecycledRows.swift`.
 */
export function RecycledRows<T>({
  data, keyExtractor, children: renderRow, estimatedItemSize = 64, overscanCount = 10, onMove, insets, separatorTint,
  hiddenSeparators = noKeys, leadingFullSwipe = true, trailingFullSwipe = true,
}: RecycledRowsProps<T>) {
  // Keys follow `data` only: an inline `keyExtractor` would otherwise give every row a new revision on each render.
  const keyFor = useRef(keyExtractor);
  keyFor.current = keyExtractor;
  const itemKeys = useMemo(() => data.map((item, index) => keyFor.current(item, index)), [data]);
  const [state, setState] = useState({ keys: itemKeys, first: 0, last: 0, revision: 0, capacity: 0 });
  let current = state;
  if (state.keys !== itemKeys) {
    // New items: keep the window on the item that was first in it, under a new revision.
    const previous = state.keys[state.first];
    const anchor = previous === undefined ? 0 : Math.max(0, itemKeys.indexOf(previous));
    const lastIndex = Math.max(0, data.length - 1);
    current = { ...state, keys: itemKeys, first: Math.min(anchor, lastIndex), last: Math.min(anchor + state.last - state.first, lastIndex), revision: state.revision + 1 };
    setState(current);
  }
  const { start, capacity } = recycledWindow(data.length, current.first, current.last, overscanCount, current.capacity);
  // Moves come from the list as it was drawn: one made before the items changed is dropped.
  const committed = useRef(current.revision);
  useLayoutEffect(() => {
    committed.current = current.revision;
  }, [current.revision]);
  const move = useRef(onMove);
  move.current = onMove;

  const rows = slotItems(start, capacity).map((index, slot) => (
    <SlotRow key={slot} item={data[index] as T} index={index} itemKey={itemKeys[index]!} revision={current.revision} render={renderRow} />
  ));
  // Any change of these props makes `List` look through every row again: they change only with the items or the song playing.
  return (
    <NativeRecycledRows itemKeys={itemKeys} revision={current.revision} estimatedItemSize={estimatedItemSize} moveEnabled={Boolean(onMove)}
      insetLeading={insets?.leading} insetTrailing={insets?.trailing} separatorTint={separatorTint} hiddenSeparators={hiddenSeparators}
      leadingFullSwipe={leadingFullSwipe} trailingFullSwipe={trailingFullSwipe}
      onMove={({ nativeEvent }) => {
        if (nativeEvent.revision === committed.current) move.current?.(nativeEvent.sourceIndices, nativeEvent.destination);
      }}
      onWindowChange={({ nativeEvent: event }) => setState(previous => {
        if (event.revision !== previous.revision || !Number.isSafeInteger(event.first) || !Number.isSafeInteger(event.last)) return previous;
        const maximum = Math.max(0, previous.keys.length - 1);
        const first = Math.max(0, Math.min(event.first, maximum));
        const last = Math.max(first, Math.min(event.last, maximum));
        const next = recycledWindow(previous.keys.length, first, last, overscanCount, previous.capacity).capacity;
        return first === previous.first && last === previous.last && next === previous.capacity ? previous : { ...previous, first, last, capacity: next };
      })}>
      <NativeRecycledPool>{rows}</NativeRecycledPool>
    </NativeRecycledRows>
  );
}

type SlotRowProps<T> = { item: T; index: number; itemKey: string; revision: number; render: RecycledRowsProps<T>['children'] };

// A slot whose item did not change is not redrawn when the window moves.
const SlotRow = memo(function SlotRow<T>({ item, index, itemKey, revision, render }: SlotRowProps<T>) {
  return render({ item, index, slot: { itemKey, index, revision } });
}) as <T>(props: SlotRowProps<T> & { key: number }) => ReactElement;

/** The root of a row of `RecycledRows`: its item (one Expo UI view) and the item's swipe actions. */
export function RecycledRow({ slot, leading, trailing, onSwipe, children }: {
  slot: RecycledSlot;
  /** Swipe actions; an edge without any does not swipe. */
  leading?: readonly SwipeEntry[];
  trailing?: readonly SwipeEntry[];
  /** Called with the chosen swipe action's `id`. */
  onSwipe?: (id: string) => void;
  children: ReactNode;
}) {
  const select = useRef(onSwipe);
  select.current = onSwipe;
  return <NativeRecycledSlot itemKey={slot.itemKey} index={slot.index} revision={slot.revision}
    leading={leading?.length ? JSON.stringify(leading) : undefined} trailing={trailing?.length ? JSON.stringify(trailing) : undefined}
    onSwipe={event => select.current?.(event.nativeEvent.id)}>
    {children}
  </NativeRecycledSlot>;
}
