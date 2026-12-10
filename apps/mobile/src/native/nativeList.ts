import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Lists, type ListItem, type ListSnapshot } from '../../modules/lists';
import { snapshotMessage } from './snapshotMessage';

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
 * sends that one row; nothing is sent when nothing changed. A section's ids go out only when
 * they change, and a page added at its end as just the page's ids (`append`): sending every id
 * of a long list again with each page made scrolling it through cost the square of its length.
 */
export function useListData(listId: string, snapshot: ListSnapshot, items: Readonly<Record<string, ListItem>>): { resync: () => void } {
  const sent = useRef({
    items: new Map<string, string>(), objects: new Map<string, ListItem>(), snapshot: '', shape: null as ListSnapshot | null,
    /** Each section's ids as last sent. */
    sections: new Map<string, readonly string[]>(),
  });
  const [resent, setResent] = useState(0);
  useLayoutEffect(() => {
    if (!Lists) return;
    const known = sent.current.items;
    const objects = sent.current.objects;
    const changed: Record<string, ListItem> = {};
    let count = 0;
    for (const id in items) {
      const item = items[id]!;
      // The same object as last sent is the same content: a long list keeps its rows' objects.
      if (objects.get(id) === item) continue;
      objects.set(id, item);
      const json = JSON.stringify(item);
      if (known.get(id) === json) continue;
      known.set(id, json);
      changed[id] = item;
      count++;
    }
    // Content first, so rows the new snapshot brings are drawn with it.
    if (count) void Lists.updateItems(listId, JSON.stringify({ items: changed }));
    // The same snapshot object goes unread: a long list's thousands of row ids aren't looked at again.
    if (snapshot !== sent.current.shape) {
      sent.current.shape = snapshot;
      const message = snapshotMessage(snapshot, sent.current.sections, sent.current.snapshot);
      if (message) {
        sent.current.snapshot = message.rest;
        void Lists.setSnapshot(listId, message.json);
      }
    }
    const removed: string[] = [];
    for (const id of known.keys()) if (!(id in items)) removed.push(id);
    if (removed.length) {
      for (const id of removed) {
        known.delete(id);
        objects.delete(id);
      }
      void Lists.updateItems(listId, JSON.stringify({ items: {}, removed }));
    }
  }, [items, listId, resent, snapshot]);
  // A row the list moved itself (a drag) stays where the user left it only if the data agrees:
  // the snapshot goes out again at once, so a move that is refused, or that changes nothing,
  // puts the row back.
  return useMemo(() => ({
    resync: () => {
      sent.current.snapshot = '';
      sent.current.shape = null;
      sent.current.sections.clear();
      setResent(count => count + 1);
    },
  }), []);
}
