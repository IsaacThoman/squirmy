import type { SearchFilter, SearchItem } from '@squirmy/client-core';

/** A part of Search's results on iOS: its heading, the scope its See All opens, and its results. */
export type ResultGroup = { id: string; title: string; filter?: SearchFilter; items: SearchItem[] };

const kindGroups: Record<SearchItem['type'], { title: string; filter: SearchFilter }> = {
  track: { title: 'Songs', filter: 'track' },
  artist: { title: 'Artists', filter: 'artist' },
  album: { title: 'Albums', filter: 'album' },
  playlist: { title: 'Playlists', filter: 'playlist' },
};

/**
 * Everything found, as Apple Music shows it: the best match alone as the Top Result, then the
 * rest by kind, the kinds in the order of their best match and each kind's results in the
 * server's order. Songs keep their order among the songs, so a song is the same song by its index
 * among them here as in `shown`.
 */
export function resultGroups(shown: readonly SearchItem[]): ResultGroup[] {
  const [top, ...rest] = shown;
  if (!top) return [];
  const groups = new Map<SearchItem['type'], ResultGroup>();
  for (const item of rest) {
    const group = groups.get(item.type);
    if (group) group.items.push(item);
    else groups.set(item.type, { id: item.type, ...kindGroups[item.type], items: [item] });
  }
  return [{ id: 'top', title: 'Top Result', items: [top] }, ...groups.values()];
}
