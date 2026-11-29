import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from 'react';

/** Which row of one list holds focus, for the separators beside it. */
type FocusedRow = {
  get: () => number | null;
  set: (index: number | null) => void;
  subscribe: (listener: () => void) => () => void;
};

function focusedRow(): FocusedRow {
  let focused: number | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => focused,
    set: index => {
      if (index === focused) return;
      focused = index;
      listeners.forEach(listener => listener());
    },
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

const RowsContext = createContext<FocusedRow | null>(null);

/**
 * One list of rows whose separators know their neighbours: a separator hides beside the focused
 * row, above it as well as under it, so the line never cuts across the lifted focus platter.
 * Rows inside give their `index` to `useRowSeparator`.
 */
export function SeparatedRows({ children }: { children: ReactNode }) {
  const [rows] = useState(focusedRow);
  return <RowsContext.Provider value={rows}>{children}</RowsContext.Provider>;
}

/** Whether the separator under a row is hidden: the row is focused, or the one under it is. */
export function separatorHidden(focused: number | null, index: number): boolean {
  return focused === index || focused === index + 1;
}

/**
 * For the row at `index` in `SeparatedRows`: whether the separator under it shows, and what to
 * call as the row gains or loses focus. Outside such a list, or without an index, only the row's
 * own focus hides it.
 */
export function useRowSeparator(index: number | undefined, focused: boolean) {
  const rows = useContext(RowsContext);
  const grouped = rows && index !== undefined ? rows : null;
  const hidden = useSyncExternalStore(grouped?.subscribe ?? noSubscription,
    () => grouped ? separatorHidden(grouped.get(), index!) : false);
  return {
    hidden: hidden || focused,
    onFocusChange: (now: boolean) => {
      if (!grouped) return;
      if (now) grouped.set(index!);
      else if (grouped.get() === index) grouped.set(null);
    },
  };
}

const noSubscription = () => () => undefined;
