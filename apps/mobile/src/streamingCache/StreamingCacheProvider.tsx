import { artworkUrl, streamUrl } from '@squirmy/client-core';
import { useCallback, useEffect, useMemo, useRef, useState, type PropsWithChildren } from 'react';
import { useAccountKey, useServerUrl, useSignedInApi } from '../account/AccountProvider';
import { audioFormatsChanged, audioFormatsKey } from '../audioFormats';
import { accountItem } from '../data/accountStorage';
import { onBackgroundFlush } from '../data/backgroundFlush';
import { useTrackStore } from '../data/library';
import { useUserSettings } from '../data/queries';
import { useRealtime } from '../data/realtime';
import { useDownloadManager } from '../downloads/DownloadsProvider';
import { downloadNetwork } from '../downloads/files';
import { useLibraryStore } from '../library-store/hooks';
import { playbackRequest, supportedCodecs } from '../player/engine';
import { StreamingCacheContext } from './context';
import { cacheIndex } from './database';
import { cacheFiles } from './files';
import { StreamingCache, type CacheSource } from './manager';
import { engineStreams } from './streams';
import { savedLimit } from '../downloads/model';
import { defaultLimitBytes, limitOptions } from './model';

/** Covers are kept at the size the lock screen uses, as downloads keep them. */
const keptArtSize = 600;

/** The size limit, kept on this device only. */
const limitItem = accountItem<number>('cacheLimit', 'device');

function storedLimit(): number {
  const stored = savedLimit(limitItem.read());
  return limitOptions.some(option => option.value === stored) ? stored! : defaultLimitBytes;
}

/**
 * The streaming cache of the signed-in account. It follows the user's streaming quality
 * for the network it is on and the device's size limit (shared with the other accounts'
 * caches), and fetches only while the server is reachable. What it holds stays when the
 * account signs out or another one is opened. `PlaybackProvider` tells it what the session
 * will play next. With the native engine it keeps what the engine streams, and downloads
 * take its whole files instead of fetching them again.
 */
export function StreamingCacheProvider({ children }: PropsWithChildren) {
  const api = useSignedInApi();
  const account = useAccountKey();
  const serverUrl = useServerUrl();
  const settings = useUserSettings().data;
  const tracks = useTrackStore();
  const downloads = useDownloadManager();
  const library = useLibraryStore();
  const { offline, socket } = useRealtime();
  // Start with the default limit to avoid opening ExpoSQLiteStorage synchronously during the initial restoring render.
  const [limitBytes, setLimitBytes] = useState(defaultLimitBytes);
  // Read when a fetch runs: a renewed API client or track store must not restart the cache and its fetches.
  const live = useRef({ api, tracks, downloads, library, serverUrl, settings });
  live.current = { api, tracks, downloads, library, serverUrl, settings };

  // Built once per account without a post-mount setState cascade across consumers.
  const created = useMemo(() => {
    if (!account) return null;
    const source: CacheSource = {
      describe: (trackId, albumId, quality) => {
        const current = live.current.api;
        if (!current) return Promise.reject(new Error('Signed out'));
        // As the player asks, so the cached file is the one that would have streamed.
        return current.streaming.playback(trackId, { albumId: albumId ?? undefined, quality, ...playbackRequest(), intent: 'cache' });
      },
      url: descriptor => streamUrl(live.current.serverUrl, descriptor),
      track: async (trackId, albumId) => {
        const { api, tracks } = live.current;
        const known = tracks.peek(trackId, albumId);
        if (known || !api) return known ?? null;
        const { tracks: found } = await api.catalog.trackSummaries({ tracks: [{ id: trackId, albumId }] });
        // Each profile has its own store. A late answer carries the previous listener's likes and blocks.
        if (live.current.tracks !== tracks) return null;
        tracks.prime(found);
        return found[0] ?? null;
      },
      artworkUrl: artwork => artworkUrl(live.current.serverUrl, artwork, keptArtSize),
    };
    const network = downloadNetwork();
    const next = new StreamingCache({
      account, index: cacheIndex(account), files: cacheFiles({ external: Boolean(live.current.api?.external) }), network, source,
      streams: engineStreams() ?? undefined,
      settings: {
        limitBytes: defaultLimitBytes,
        wifiQuality: live.current.settings?.qualityWifi ?? 'original',
        cellularQuality: live.current.settings?.qualityCellular ?? 'high',
      },
      downloaded: trackId => live.current.downloads?.isDownloaded(trackId) ?? false,
      libraryBlocked: trackId => {
        const index = live.current.library?.index;
        return index?.loaded ? index.recording(trackId)?.blocked : undefined;
      },
      codecs: supportedCodecs,
    });
    return { cache: next, network };
  }, [account]);
  const cache = created?.cache ?? null;

  useEffect(() => {
    if (!created) return;
    const { cache: next, network } = created;
    const savedLimitBytes = storedLimit();
    if (savedLimitBytes !== defaultLimitBytes) {
      next.setSettings({ limitBytes: savedLimitBytes });
      setLimitBytes(current => current === savedLimitBytes ? current : savedLimitBytes);
    }
    // The index is read off the JavaScript thread; until it is, the cache holds nothing and
    // playback waits for it (`ready`).
    next.start().catch(error => console.warn('[cache] couldn’t read the streaming cache’s index; it stays empty until the next launch', error));
    const stopBlocks = tracks.onBlock((id, blocked) => next.setBlocked(id, blocked));
    const stopFlushing = onBackgroundFlush(() => next.flush());
    return () => {
      stopFlushing();
      stopBlocks();
      next.dispose();
      network.dispose();
    };
  }, [created, tracks]);

  // A download of a track the cache holds in that very stream takes the file instead of fetching it.
  useEffect(() => {
    if (!cache || !downloads) return;
    downloads.setStreamingCache(cache);
    return () => downloads.setStreamingCache(null);
  }, [cache, downloads]);

  // Cached tracks show in the queue with no connection.
  useEffect(() => {
    if (!cache) return;
    let current = true;
    void cache.ready.then(() => {
      if (current) tracks.prime(cache.tracks(), { onlyMissing: true });
    });
    return () => { current = false; };
  }, [cache, tracks]);

  useEffect(() => {
    if (settings) cache?.setSettings({ wifiQuality: settings.qualityWifi, cellularQuality: settings.qualityCellular });
  }, [cache, settings?.qualityWifi, settings?.qualityCellular]);

  // The audio format order (and which formats are fetched) changes which file the server chooses
  // for albums held in more than one format.
  const formatsKey = audioFormatsKey(settings?.audioFormats);
  useEffect(() => {
    if (!cache || !account || formatsKey === null) return;
    const item = accountItem<string>('audioFormatsCache', account);
    const previous = item.read();
    if (previous === formatsKey) return;
    item.write(formatsKey);
    if (audioFormatsChanged(previous, formatsKey)) cache.recheckAll();
  }, [account, cache, formatsKey]);

  const online = Boolean(socket || api?.external) && !offline;
  useEffect(() => cache?.setOnline(online), [cache, online]);

  const setLimit = useCallback((bytes: number) => {
    limitItem.write(bytes);
    setLimitBytes(bytes);
    cache?.setSettings({ limitBytes: bytes });
  }, [cache]);

  const value = useMemo(() => ({ cache, limitBytes, setLimit }), [cache, limitBytes, setLimit]);
  return <StreamingCacheContext.Provider value={value}>{children}</StreamingCacheContext.Provider>;
}
