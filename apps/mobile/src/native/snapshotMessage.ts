import type { ListSnapshot } from '../../modules/lists';

/** Maximum leading items scanned when detecting a front pop (`dropFirst`, e.g. track advance or skip ahead). */
const maxDropScan = 64;
/** Minimum unchanged prefix+suffix length before emitting a middle `splice` instead of full `items`. */
const minSpliceKept = 16;

/**
 * The `setSnapshot` message for `snapshot`, given each section's ids as last sent (`sentIds`,
 * updated here) and the rest of the last snapshot as JSON (`sentRest`); null when nothing
 * changed. A section's ids are left out when they are the ones sent, sent as `append` when a
 * page was added at the end, `dropFirst` (+ optional `append`) when leading items popped (track
 * advance or rolling history), or `splice` for small middle edits in long sections.
 */
export function snapshotMessage(snapshot: ListSnapshot, sentIds: Map<string, readonly string[]>, sentRest: string): { json: string; rest: string } | null {
  let idsChanged = false;
  const sections = snapshot.sections.map(section => {
    const before = sentIds.get(section.id);
    const ids = section.items;
    if (before && sameIds(before, ids)) return { ...section, items: undefined };
    idsChanged = true;
    if (before) {
      if (ids.length > before.length && startsWith(ids, before)) {
        return { ...section, items: undefined, append: ids.slice(before.length) };
      }
      const delta = sectionDelta(before, ids);
      if (delta) return { ...section, items: undefined, ...delta };
    }
    return section;
  });
  // The rest (the sections' order and settings, the list's own): small, compared as JSON.
  const rest = JSON.stringify({ ...snapshot, sections: snapshot.sections.map(section => ({ ...section, items: undefined })) });
  if (!idsChanged && rest === sentRest) return null;
  sentIds.clear();
  for (const section of snapshot.sections) sentIds.set(section.id, section.items);
  return { json: JSON.stringify({ ...snapshot, sections }), rest };
}

type SectionDelta =
  | { dropFirst: number; append?: readonly string[] }
  | { splice: { at: number; delete: number; insert?: readonly string[] } };

function sectionDelta(before: readonly string[], ids: readonly string[]): SectionDelta | null {
  if (before.length === 0 || ids.length === 0) return null;
  // Front pop (track advance popping from `upNext`) or rolling window (`history`/`previous` cap).
  const limit = Math.min(before.length - 1, maxDropScan);
  const head = ids[0]!;
  for (let drop = 1; drop <= limit; drop++) {
    if (before[drop] !== head) continue;
    const remain = before.length - drop;
    if (ids.length < remain) continue;
    if (!matchesSlice(before, drop, ids, 0, remain)) continue;
    if (ids.length === remain) return { dropFirst: drop };
    if (ids.length - remain < ids.length) return { dropFirst: drop, append: ids.slice(remain) };
  }
  // Single contiguous edit in a long section (e.g. removing or inserting an entry in a 5k queue).
  if (before.length < minSpliceKept) return null;
  const minLen = Math.min(before.length, ids.length);
  let prefix = 0;
  while (prefix < minLen && before[prefix] === ids[prefix]) prefix++;
  let suffix = 0;
  const maxSuffix = minLen - prefix;
  while (suffix < maxSuffix && before[before.length - 1 - suffix] === ids[ids.length - 1 - suffix]) suffix++;
  const kept = prefix + suffix;
  const insLen = ids.length - kept;
  if (kept < minSpliceKept || insLen >= ids.length / 2) return null;
  const del = before.length - kept;
  return {
    splice: {
      at: prefix,
      delete: del,
      ...insLen > 0 ? { insert: ids.slice(prefix, prefix + insLen) } : {},
    },
  };
}

function matchesSlice(a: readonly string[], aStart: number, b: readonly string[], bStart: number, length: number): boolean {
  for (let i = 0; i < length; i++) if (a[aStart + i] !== b[bStart + i]) return false;
  return true;
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a === b || (a.length === b.length && startsWith(b, a));
}

/** Whether `ids` begins with every id of `start`, in order. */
function startsWith(ids: readonly string[], start: readonly string[]): boolean {
  for (let index = 0; index < start.length; index++) if (ids[index] !== start[index]) return false;
  return true;
}
