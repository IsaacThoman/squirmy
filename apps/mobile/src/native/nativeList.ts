import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Lists, type ListItem, type ListSnapshot } from '../../modules/lists';

let lists = 0;

/** An id for one mounted native list (`NativeList`'s `listId`); what was sent for it is dropped when it unmounts. */
export function useListId(name: string): string {
  const id = useRef<string | null>(null);
  id.current ??= `${name}-${++lists}`;
  const listId = id.current;
  useEffect(() => () => { void Lists?.release(listId); }, [listId]);
  return listId;
}

/**
 * Keeps a native list's data in step with `snapshot` and `items`, sending only what changed:
 * the rows whose content changed (as JSON, decoded natively off the main thread), then the
 * sections and row ids when they changed, then the rows that left. A heart toggled on one song
 * sends that one row; nothing is sent when nothing changed.
 */
export function useListData(listId: string, snapshot: ListSnapshot, items: Readonly<Record<string, ListItem>>): { resync: () => void } {
  const sent = useRef({ items: new Map<string, string>(), snapshot: '' });
  useLayoutEffect(() => {
    if (!Lists) return;
    const known = sent.current.items;
    const changed: Record<string, ListItem> = {};
    let count = 0;
    for (const id in items) {
      const item = items[id]!;
      const json = JSON.stringify(item);
      if (known.get(id) === json) continue;
      known.set(id, json);
      changed[id] = item;
      count++;
    }
    // Content first, so rows the new snapshot brings are drawn with it.
    if (count) void Lists.updateItems(listId, JSON.stringify({ items: changed }));
    const shape = JSON.stringify(snapshot);
    if (shape !== sent.current.snapshot) {
      sent.current.snapshot = shape;
      void Lists.setSnapshot(listId, shape);
    }
    const removed = [...known.keys()].filter(id => !(id in items));
    if (removed.length) {
      for (const id of removed) known.delete(id);
      void Lists.updateItems(listId, JSON.stringify({ items: {}, removed }));
    }
  }, [items, listId, snapshot]);
  // A row the list moved itself (a drag) is where the user left it until the data says otherwise:
  // the next snapshot goes out even if it is the one sent before the move.
  return useMemo(() => ({ resync: () => { sent.current.snapshot = ''; } }), []);
}
