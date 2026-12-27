import type { AlbumSummary, ArtistSummary, MixSummary, PlaylistSummary } from '@squirmy/contracts';

/**
 * What a tile or row knew of the page it opens: the summary its list showed. The page draws its
 * header from it on its first frame, while the full page loads.
 */
export type PagePreview =
  | { kind: 'album'; summary: AlbumSummary }
  | { kind: 'artist'; summary: ArtistSummary }
  | { kind: 'playlist'; summary: PlaylistSummary }
  | { kind: 'mix'; summary: MixSummary };

type Summaries = { album: AlbumSummary; artist: ArtistSummary; playlist: PlaylistSummary; mix: MixSummary };

/** Kept for the pages opened lately, so going back and opening one again finds it too. */
const kept = 32;
const previews = new Map<string, PagePreview>();

function storePreview(key: string, preview: PagePreview): void {
  previews.delete(key);
  previews.set(key, preview);
  if (previews.size > kept) previews.delete(previews.keys().next().value!);
}

/** Hands `preview` to the page about to open: called as the tile is pressed, before the push. */
export function handOff(preview: PagePreview): void {
  storePreview(`${preview.kind}:${preview.summary.id}`, preview);
  if (preview.kind === 'mix' && preview.summary.presetSlug) {
    storePreview(`mix:preset:${preview.summary.presetSlug}`, preview);
  }
}

/** The summary handed to the page of `kind` and `id`, if a tile opened it. */
export function handedOff<K extends PagePreview['kind']>(kind: K, id: string): Summaries[K] | undefined {
  return previews.get(`${kind}:${id}`)?.summary as Summaries[K] | undefined;
}

/** The prefetch target id for `preview` (`preset:<slug>` for lazy presets), or null when not directly prefetchable. */
export function previewTargetId(preview: PagePreview): string | null {
  if (preview.kind !== 'mix') return preview.summary.id;
  if (preview.summary.presetSlug) return `preset:${preview.summary.presetSlug}`;
  if (preview.summary.seed?.type === 'artist' && preview.summary.trackCount === 0) return null;
  return preview.summary.id;
}

/** Forgets every preview, for another account. */
export function clearHandoffs(): void {
  previews.clear();
}
