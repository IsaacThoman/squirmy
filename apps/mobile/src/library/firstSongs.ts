/**
 * An album's discs with their songs up to `limit` in all, the discs past it left out: what a
 * page draws while it is pushed. Every song without a limit.
 */
export function firstSongs<T extends { tracks: readonly unknown[] }>(discs: readonly T[], limit: number | undefined): readonly T[] {
  if (limit === undefined) return discs;
  const kept: T[] = [];
  let left = limit;
  for (const disc of discs) {
    if (left <= 0) break;
    kept.push(disc.tracks.length <= left ? disc : { ...disc, tracks: disc.tracks.slice(0, left) });
    left -= disc.tracks.length;
  }
  return kept;
}
