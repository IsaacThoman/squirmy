import type { AlbumSummary, ArtistSummary, PlaylistSummary } from '@squirmy/contracts';

/**
 * What a tile or row knew of the page it opens: the summary its list showed. The page draws its
 * header from it on its first frame, while the full page loads.
 */
export type PagePreview =
  | { kind: 'album'; summary: AlbumSummary }
  | { kind: 'artist'; summary: ArtistSummary }
  | { kind: 'playlist'; summary: PlaylistSummary };

type Summaries = { album: AlbumSummary; artist: ArtistSummary; playlist: PlaylistSummary };

/** Kept for the pages opened lately, so going back and opening one again finds it too. */
const kept = 32;
const previews = new Map<string, PagePreview>();

/** Hands `preview` to the page about to open: called as the tile is pressed, before the push. */
export function handOff(preview: PagePreview): void {
  const key = `${preview.kind}:${preview.summary.id}`;
  previews.delete(key);
  previews.set(key, preview);
  if (previews.size > kept) previews.delete(previews.keys().next().value!);
}

/** The summary handed to the page of `kind` and `id`, if a tile opened it. */
export function handedOff<K extends PagePreview['kind']>(kind: K, id: string): Summaries[K] | undefined {
  return previews.get(`${kind}:${id}`)?.summary as Summaries[K] | undefined;
}

/** Forgets every preview, for another account. */
export function clearHandoffs(): void {
  previews.clear();
}
