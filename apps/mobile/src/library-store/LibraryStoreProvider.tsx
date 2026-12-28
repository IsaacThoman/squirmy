import type { AlbumDetail, MixDetail, PlaylistDetail } from '@squirmy/contracts';
import { queryKeys } from '@squirmy/contracts/runtime';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, type PropsWithChildren } from 'react';
import { useAccount, type Api } from '../account/AccountProvider';
import { accountKey } from '../account/accounts';
import { useRealtime } from '../data/realtime';
import { libraryStorage } from './database';
import { LibraryStoreContext } from './hooks';
import { forgetSavedPageKeys } from '../data/cache';
import { attachLibraryStore } from './registry';
import { LibraryStore, type Pulled } from './store';


/**
 * Roots of the invalidations that move what the store keeps.
 */
const syncedRoots = new Set(['library', 'likes', 'playlists']);

/**
 * Runs the signed-in account's `LibraryStore`: reads it right after the first frame paints,
 * asks for changes whenever the socket connects or a message says the store is behind, and
 * patches it with what the socket sends (hearts from this device too, through `applyChanges`).
 */
export function LibraryStoreProvider({ children }: PropsWithChildren) {
  const { state, api } = useAccount();
  const queryClient = useQueryClient();
  const { socket, onInvalidate, onChanges } = useRealtime();
  const account = state.status === 'signedIn' && !state.server.external ? accountKey(state.server.url, state.user.id) : null;
  // The client changes with the token; the store stays the account's.
  const apiRef = useRef<Api | null>(api);
  apiRef.current = state.status === 'signedIn' ? api : null;

  const store = useMemo(() => {
    if (!account) return null;
    const sync = () => {
      const current = apiRef.current;
      if (!current) throw new Error('Signed out');
      return current.sync;
    };
    return new LibraryStore({
      snapshot: query => sync().snapshot(query),
      changes: query => sync().changes(query),
      tracks: body => sync().tracks(body),
      rows: body => sync().rows(body),
    }, libraryStorage(account));
  }, [account]);

  useEffect(() => {
    if (!store) return;
    const detach = attachLibraryStore(queryClient, store);
    let cancelled = false;
    // Use `setTimeout(..., 0)` instead of `requestAnimationFrame`: on headless/locked CarPlay
    // launches iOS pauses CADisplayLink, which would stall SQLite hydration until unlock, while
    // a zero-delay macrotask still yields past the initial render commit.
    const timer = setTimeout(() => {
      void store.start().then(() => {
        if (!cancelled) hydrateEmptyQueries(queryClient, store);
      });
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      store.stop();
      detach();
    };
  }, [queryClient, store]);

  // Messages missed while the socket was down are in the changes since the store's position.
  useEffect(() => {
    if (!store || !socket) return;
    const connected = () => store.setLive(true);
    const disconnected = () => store.setLive(false);
    socket.on('connect', connected);
    socket.on('disconnect', disconnected);
    if (socket.connected) connected();
    return () => {
      socket.off('connect', connected);
      socket.off('disconnect', disconnected);
      store.setLive(false);
    };
  }, [socket, store]);

  // Open pages follow what a pull brought, so they need not ask the server themselves. Only
  // pulls: this device's own patches already reached the cached pages through `applyChanges`.
  // A page changed here since the pull asked the server (an edit shown before the server has
  // it) keeps what it shows: the store's copy may predate the edit. Playlists the store keeps
  // are not saved apart in the persisted cache, where an older copy would be read before them;
  // a library album's saved page stays for its other versions and More by, the only parts of
  // it read back once the store has the album (`restorePages`).
  useEffect(() => store?.onPulled(pulled => syncPulledQueries(queryClient, store, pulled)), [queryClient, store]);

  useEffect(() => {
    if (!store) return;
    const stopInvalidations = onInvalidate((keys, { seq }) => {
      if (seq !== undefined) store.behind(seq);
      // The server could not log the change; it still said the library moved, so ask.
      else if (keys.some(key => syncedRoots.has(String(key[0])))) store.requestPull();
    });
    const stopChanges = onChanges((_plan, { seq }) => store.behind(seq));
    return () => {
      stopInvalidations();
      stopChanges();
    };
  }, [onChanges, onInvalidate, store]);

  return <LibraryStoreContext.Provider value={store}>{children}</LibraryStoreContext.Provider>;
}

/**
 * Populates any already-mounted empty album, playlist, or mix queries once SQLite finishes loading.
 * TanStack Query only evaluates `initialData` when a query is first created, so a screen opened
 * before `store.start()` finished would otherwise stay empty waiting on the network.
 */
function hydrateEmptyQueries(queryClient: QueryClient, store: LibraryStore): void {
  const index = store.index;
  if (!index.loaded) return;
  const freshAt = store.freshAt();
  for (const query of queryClient.getQueryCache().getAll()) {
    if (query.state.data !== undefined) continue;
    const key = query.queryKey;
    const [root, second, third] = key;
    if (key.length === 2 && root === 'album' && typeof second === 'string') {
      const album = index.album(second);
      if (album) queryClient.setQueryData<AlbumDetail>(key, album, { updatedAt: 0 });
    } else if (key.length === 2 && root === 'playlists' && typeof second === 'string') {
      const playlist = index.playlist(second);
      if (playlist) queryClient.setQueryData<PlaylistDetail>(key, playlist, { updatedAt: freshAt });
    } else if (key.length === 3 && root === 'home' && second === 'mix' && typeof third === 'string') {
      const mix = index.mix(third);
      if (mix) queryClient.setQueryData<MixDetail>(key, mix, { updatedAt: freshAt });
    }
  }
}

/**
 * Updates cached album, playlist and mix queries from a completed store pull. When a large pull
 * (such as an initial snapshot) names more entities than React Query currently holds, walks the
 * open query cache instead of hashing thousands of uncached query keys.
 */
export function syncPulledQueries(queryClient: QueryClient, store: LibraryStore, { albums, playlists, mixes, askedAt }: Pulled): void {
  const index = store.index;
  const totalIds = albums.length + playlists.length + mixes.length;
  const openQueries = totalIds > 0 ? queryClient.getQueryCache().getAll() : [];

  if (totalIds > openQueries.length) {
    let albumSet: Set<string> | undefined;
    let playlistSet: Set<string> | undefined;
    let mixSet: Set<string> | undefined;
    for (const query of openQueries) {
      if (query.state.data === undefined || query.state.dataUpdatedAt > askedAt) continue;
      const key = query.queryKey;
      const [root, second, third] = key;
      if (key.length === 2 && root === 'album' && typeof second === 'string' && albums.length > 0) {
        albumSet ??= new Set(albums);
        if (!albumSet.has(second)) continue;
        const album = index.album(second);
        if (album) queryClient.setQueryData<AlbumDetail>(key, current => current && { ...album, versions: current.versions, moreBy: current.moreBy });
      } else if (key.length === 2 && root === 'playlists' && typeof second === 'string' && playlists.length > 0) {
        playlistSet ??= new Set(playlists);
        if (!playlistSet.has(second)) continue;
        const playlist = index.playlist(second);
        if (playlist) queryClient.setQueryData<PlaylistDetail>(key, current => current && playlist);
      } else if (key.length === 3 && root === 'home' && second === 'mix' && typeof third === 'string' && mixes.length > 0) {
        mixSet ??= new Set(mixes);
        if (!mixSet.has(third)) continue;
        const mix = index.mix(third);
        if (mix) queryClient.setQueryData<MixDetail>(key, current => current && mix);
      }
    }
  } else {
    const cachedUntouched = (key: readonly unknown[]) => {
      const state = queryClient.getQueryState(key);
      return state?.data !== undefined && state.dataUpdatedAt <= askedAt;
    };
    for (const id of albums) {
      const key = queryKeys.album(id);
      if (!cachedUntouched(key)) continue;
      const album = index.album(id);
      if (album) {
        queryClient.setQueryData<AlbumDetail>(key, current => current && { ...album, versions: current.versions, moreBy: current.moreBy });
      }
    }
    for (const id of playlists) {
      const key = queryKeys.playlist(id);
      if (!cachedUntouched(key)) continue;
      const playlist = index.playlist(id);
      if (playlist) queryClient.setQueryData<PlaylistDetail>(key, current => current && playlist);
    }
    for (const id of mixes) {
      const key = queryKeys.mix(id);
      if (!cachedUntouched(key)) continue;
      const mix = index.mix(id);
      if (mix) queryClient.setQueryData<MixDetail>(key, current => current && mix);
    }
  }

  if (playlists.length || mixes.length) {
    const covered: (readonly unknown[])[] = [];
    for (const id of playlists) {
      const key = queryKeys.playlist(id);
      if (store.covers(key)) covered.push(key);
    }
    for (const id of mixes) {
      const key = queryKeys.mix(id);
      if (store.covers(key)) covered.push(key);
    }
    if (covered.length) forgetSavedPageKeys(covered);
  }
}
