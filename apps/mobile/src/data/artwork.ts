import { artworkUrl } from '@squirmy/client-core';
import type { Artwork } from '@squirmy/contracts';
import type { ImageSource } from 'expo-image';
import { createContext, createElement, use, useCallback, useEffect, useMemo, useState, useSyncExternalStore, type PropsWithChildren } from 'react';
import { PixelRatio } from 'react-native';
import { useServerUrl, useSignedInApi } from '../account/AccountProvider';
import { ArtworkPreviewContext, ArtworkPreviews } from './artworkPreview';
import { useDownloadManager } from '../downloads/DownloadsProvider';
import { useStreamingCache } from '../streamingCache/context';
import { KeptArtwork, type ArtworkKeeper } from './keptArtwork';
import { useRealtime } from './realtime';
import { useShownSubscription } from '../screenVisibility';

/** The size covers are kept at with downloads. */
const keptSize = 600;

const KeptArtworkContext = createContext<KeptArtwork | null>(null);

/** The covers kept with downloads and cached tracks, for every `useArtworkImage` below it. */
export function KeptArtworkProvider({ children }: PropsWithChildren) {
  const downloads = useDownloadManager();
  const cache = useStreamingCache();
  const { offline } = useRealtime();
  const [store] = useState(() => new KeptArtwork());
  const server = useServerUrl();
  const external = useSignedInApi()?.external;
  const previews = useMemo(() => external ? new ArtworkPreviews(server, store) : null, [external, server, store]);
  const value = useMemo(() => previews ? { previews, offline } : null, [previews, offline]);
  useEffect(() => {
    store.setKeepers([downloads, cache].filter((keeper): keeper is NonNullable<typeof keeper> & ArtworkKeeper => Boolean(keeper)));
  }, [cache, downloads, store]);
  useEffect(() => store.setOffline(offline), [offline, store]);
  useEffect(() => () => store.dispose(), [store]);
  return createElement(KeptArtworkContext, { value: store }, createElement(ArtworkPreviewContext, { value }, children));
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
  const kept = useSyncExternalStore(useShownSubscription(subscribe), () => (store && artworkId ? usableCopy(store, artworkId, pixels) : null));
  return useMemo(() => {
    const uri = kept ?? artworkUrl(serverUrl, artwork, pixels);
    if (!artwork || !uri) return null;
    return { source: { uri, cacheKey: cacheKey(artwork.id, uri) }, placeholder: artwork.thumbhash ? { thumbhash: artwork.thumbhash } : undefined };
  }, [artwork, kept, pixels, serverUrl]);
}

/** The key expo-image caches a cover's source under, which a native list loads it under too. */
function cacheKey(artworkId: string, uri: string): string {
  // A Subsonic URL can contain an API key or a different salt on every render.
  if (artworkId[14] === '8') return `${artworkId}:${/[?&](?:size|maxWidth|width)=(\d+)/i.exec(uri)?.[1] ?? 'original'}`;
  return `${artworkId}:${uri.slice(uri.lastIndexOf('/') + 1)}`;
}

/**
 * `useArtworkImage`'s source for many covers at once, for a native list that loads its own
 * (`modules/lists`): the same rendition (160 px for a row), kept copy and cache key `Cover`
 * would use, so the list and expo-image share one cache entry. The function changes when a
 * kept cover comes or goes, or the connection does (`KeptArtwork.subscribeAll`).
 */
export function useArtworkSources(): (artwork: Artwork, size: number) => { uri: string; key: string; thumbhash?: string } | undefined {
  const serverUrl = useServerUrl();
  const store = use(KeptArtworkContext);
  const subscribe = useCallback((listener: () => void) => (store ? store.subscribeAll(listener) : noSubscription()), [store]);
  const version = useSyncExternalStore(useShownSubscription(subscribe), () => store?.version() ?? 0);
  return useCallback((artwork: Artwork, size: number) => {
    void version;
    const pixels = size * PixelRatio.get();
    const uri = (store ? usableCopy(store, artwork.id, pixels) : null) ?? artworkUrl(serverUrl, artwork, pixels);
    return uri ? { uri, key: cacheKey(artwork.id, uri), ...artwork.thumbhash ? { thumbhash: artwork.thumbhash } : {} } : undefined;
  }, [serverUrl, store, version]);
}
