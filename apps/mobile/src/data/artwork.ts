import { artworkUrl } from '@squirmy/client-core';
import type { Artwork } from '@squirmy/contracts';
import type { ImageSource } from 'expo-image';
import { createContext, createElement, use, useCallback, useEffect, useMemo, useState, useSyncExternalStore, type PropsWithChildren } from 'react';
import { PixelRatio } from 'react-native';
import { useServerUrl } from '../account/AccountProvider';
import { useDownloadManager } from '../downloads/DownloadsProvider';
import { useStreamingCache } from '../streamingCache/context';
import { KeptArtwork, type ArtworkKeeper } from './keptArtwork';
import { useRealtime } from './realtime';

/** The size covers are kept at with downloads. */
const keptSize = 600;

const KeptArtworkContext = createContext<KeptArtwork | null>(null);

/** The covers kept with downloads and cached tracks, for every `useArtworkImage` below it. */
export function KeptArtworkProvider({ children }: PropsWithChildren) {
  const downloads = useDownloadManager();
  const cache = useStreamingCache();
  const { offline } = useRealtime();
  const [store] = useState(() => new KeptArtwork());
  useEffect(() => {
    store.setKeepers([downloads, cache].filter((keeper): keeper is NonNullable<typeof keeper> & ArtworkKeeper => Boolean(keeper)));
  }, [cache, downloads, store]);
  useEffect(() => store.setOffline(offline), [offline, store]);
  useEffect(() => () => store.dispose(), [store]);
  return createElement(KeptArtworkContext, { value: store }, children);
}

const noSubscription = () => () => undefined;

/** The kept copy to show for a view of `pixels`: when it is sharp enough, or whenever the server cannot be reached. */
function usableCopy(store: KeptArtwork, artworkId: string, pixels: number): string | null {
  const uri = store.uri(artworkId);
  return uri && (store.isOffline() || pixels <= keptSize) ? uri : null;
}

/**
 * The rendition of `artwork` for a view `size` points wide, with its ThumbHash as the
 * placeholder shown until it loads. A cover kept with a download is used when it is sharp
 * enough, or whenever the server cannot be reached. Null without artwork. Re-renders only
 * when this cover's kept copy comes or goes, not on every change to the downloads.
 */
export function useArtworkImage(artwork: Artwork | null | undefined, size: number): { source: ImageSource; placeholder?: ImageSource } | null {
  const serverUrl = useServerUrl();
  const store = use(KeptArtworkContext);
  const pixels = size * PixelRatio.get();
  const artworkId = artwork?.id;
  const subscribe = useCallback(
    (listener: () => void) => (store && artworkId ? store.subscribe(artworkId, listener) : noSubscription()),
    [artworkId, store],
  );
  const kept = useSyncExternalStore(subscribe, () => (store && artworkId ? usableCopy(store, artworkId, pixels) : null));
  return useMemo(() => {
    const uri = kept ?? artworkUrl(serverUrl, artwork, pixels);
    if (!artwork || !uri) return null;
    return { source: { uri, cacheKey: `${artwork.id}:${uri.slice(uri.lastIndexOf('/') + 1)}` }, placeholder: artwork.thumbhash ? { thumbhash: artwork.thumbhash } : undefined };
  }, [artwork, kept, pixels, serverUrl]);
}
