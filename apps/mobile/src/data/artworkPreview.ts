import { artworkUrl } from '@squirmy/client-core';
import type { Artwork } from '@squirmy/contracts';
import { Image } from 'expo-image';
import { createContext, use, useCallback, useEffect, useMemo, useReducer, useState, useSyncExternalStore } from 'react';
import { thumbHashToAverageRGBA } from 'thumbhash';
import type { KeptArtwork } from './keptArtwork';

type Preview = { id: string; thumbhash: string; color: string };
const pixels = 160;

async function sample(id: string, uri: string, cacheKey: string): Promise<Preview> {
  // Use the same cache key as list covers. Generating directly from a URL would
  // bypass the shared cache and can fail for downloaded file:// artwork.
  const image = await Image.loadAsync({ uri, cacheKey }, { maxWidth: 100, maxHeight: 100 });
  try {
    const thumbhash = await Image.generateThumbhashAsync(image);
    const bytes = Uint8Array.from(atob(thumbhash), c => c.charCodeAt(0));
    if (bytes.length < 5) throw new Error('Missing artwork preview');
    const { r, g, b } = thumbHashToAverageRGBA(bytes);
    const color = '#' + [r, g, b].map(value => Math.round(value * 255).toString(16).padStart(2, '0')).join('');
    return { id, thumbhash, color };
  } finally {
    image.release();
  }
}

/** Full-page surfaces and genre cards can ask for the same preview at once. */
export class ArtworkPreviews {
  private readonly ready = new Map<string, Preview>();
  private readonly pending = new Map<string, Promise<Preview | null>>();

  constructor(readonly server: string, readonly kept: KeptArtwork) {}

  get(id: string) { return this.ready.get(id); }

  load(id: string, local: string | null, offline: boolean): Promise<Preview | null> {
    const cached = this.get(id);
    if (cached) return Promise.resolve(cached);
    const key = id + (local ? ':file' : offline ? ':disk' : ':server');
    const pending = this.pending.get(key);
    if (pending) return pending;
    const read = async () => {
      if (local) {
        const preview = await sample(id, local, id + ':original').catch(() => null);
        if (preview) return preview;
      }
      const external = id[14] === '8';
      const cacheKey = external ? `${id}:${pixels}` : `${id}:${pixels}.webp`;
      if (offline) {
        const keys = external ? [cacheKey] : [cacheKey, `${id}:300.webp`, `${id}:600.webp`];
        for (const candidate of keys) {
          const path = await Image.getCachePathAsync(candidate);
          if (path) {
            const preview = await sample(id, 'file://' + path, candidate).catch(() => null);
            if (preview) return preview;
          }
        }
        return null;
      }
      const uri = artworkUrl(this.server, { id, thumbhash: null, color: null }, pixels);
      return uri ? sample(id, uri, cacheKey) : null;
    };
    const work = read().then(preview => {
      if (preview) {
        if (this.ready.size >= 128) this.ready.delete(this.ready.keys().next().value!);
        this.ready.set(id, preview);
      }
      return preview;
    }).catch(() => null).finally(() => this.pending.delete(key));
    this.pending.set(key, work);
    return work;
  }
}

export const ArtworkPreviewContext = createContext<{ previews: ArtworkPreviews; offline: boolean } | null>(null);
const noop = () => {};
const empty = () => null;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const previewId = (artwork: Artwork | null | undefined) => artwork && !artwork.thumbhash && uuid.test(artwork.id) ? artwork.id : null;

/**
 * External covers and lazy Squirmy remote covers can arrive without a server ThumbHash.
 * Sample a small cached rendition on-device and keep the derived values out of the query cache.
 */
export function useArtworkPreview(artwork: Artwork | null | undefined) {
  const context = use(ArtworkPreviewContext);
  const previews = context?.previews;
  const offline = context?.offline ?? false;
  const id = previewId(artwork);
  const subscribe = useCallback((notify: () => void) => id && previews ? previews.kept.subscribe(id, notify) : noop, [id, previews]);
  const local = useSyncExternalStore(subscribe, () => id && previews ? previews.kept.uri(id) : null, empty);
  const [loaded, setLoaded] = useState<Preview | null>(null);
  const ready = id && previews ? previews.get(id) : undefined;
  useEffect(() => {
    if (!id || !previews || ready) return;
    let active = true;
    void previews.load(id, local, offline).then(result => {
      if (active && result) setLoaded(result);
    });
    return () => { active = false; };
  }, [id, previews, local, offline, ready]);
  const preview = ready ?? (previews && loaded?.id === id ? loaded : null);
  return useMemo(() => artwork && preview
    ? { ...artwork, thumbhash: preview.thumbhash, color: artwork.color ?? preview.color }
    : artwork, [artwork, preview]);
}

/** iOS draws all six genre cards in one native view, with one band of colour per cover. */
export function useGenrePreviews<T extends { artwork?: Artwork | null }>(items: readonly T[]): readonly T[] {
  const context = use(ArtworkPreviewContext);
  const previews = context?.previews;
  const offline = context?.offline ?? false;
  // Parents rebuild the items (and signed URLs) on every keystroke. Key by stable cover IDs.
  const ids = context ? items.map(item => previewId(item.artwork)).filter(Boolean).join(',') : '';
  const [revision, refresh] = useReducer(n => n + 1, 0);
  useEffect(() => {
    if (!previews || !ids) return;
    let current = true;
    for (const id of new Set(ids.split(','))) {
      void previews.load(id, previews.kept.uri(id), offline).then(result => {
        if (result && current) refresh();
      });
    }
    return () => { current = false; };
  }, [previews, offline, ids]);
  return useMemo(() => {
    void revision;
    if (!previews || !ids) return items;
    return items.map(item => {
      const id = previewId(item.artwork);
      const preview = id && previews.get(id);
      return preview ? { ...item, artwork: { ...item.artwork, ...preview } } : item;
    });
  }, [previews, ids, items, revision]);
}
