import type { ListSnapshot } from '../../modules/lists';

/**
 * The `setSnapshot` message for `snapshot`, given each section's ids as last sent (`sentIds`,
 * updated here) and the rest of the last snapshot as JSON (`sentRest`); null when nothing
 * changed. A section's ids are left out when they are the ones sent, and only the ids added at
 * its end go when it grew by a page (`append`).
 */
export function snapshotMessage(snapshot: ListSnapshot, sentIds: Map<string, readonly string[]>, sentRest: string): { json: string; rest: string } | null {
  let idsChanged = false;
  const sections = snapshot.sections.map(section => {
    const before = sentIds.get(section.id);
    const ids = section.items;
    if (before && sameIds(before, ids)) return { ...section, items: undefined };
    idsChanged = true;
    if (before && ids.length > before.length && startsWith(ids, before)) return { ...section, items: undefined, append: ids.slice(before.length) };
    return section;
  });
  // The rest (the sections' order and settings, the list's own): small, compared as JSON.
  const rest = JSON.stringify({ ...snapshot, sections: snapshot.sections.map(section => ({ ...section, items: undefined })) });
  if (!idsChanged && rest === sentRest) return null;
  sentIds.clear();
  for (const section of snapshot.sections) sentIds.set(section.id, section.items);
  return { json: JSON.stringify({ ...snapshot, sections }), rest };
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a === b || (a.length === b.length && startsWith(b, a));
}

/** Whether `ids` begins with every id of `start`, in order. */
function startsWith(ids: readonly string[], start: readonly string[]): boolean {
  for (let index = 0; index < start.length; index++) if (ids[index] !== start[index]) return false;
  return true;
}
