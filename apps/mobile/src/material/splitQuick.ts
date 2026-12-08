/**
 * A sheet's entries split into its quick row and the list under it. A lone quick entry stays in
 * the list: a row of one button reads as a stray control.
 */
export function splitQuick<T extends { quick?: boolean }>(entries: readonly T[]): { quick: T[]; rest: T[] } {
  const quick = entries.filter(entry => entry.quick);
  if (quick.length < 2) return { quick: [], rest: [...entries] };
  return { quick, rest: entries.filter(entry => !entry.quick) };
}
