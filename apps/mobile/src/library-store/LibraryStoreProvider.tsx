import { queryKeys, type AlbumDetail, type MixDetail, type PlaylistDetail } from '@squirmy/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type PropsWithChildren } from 'react';
import { useAccount, type Api } from '../account/AccountProvider';
import { accountKey } from '../account/accounts';
import { useRealtime } from '../data/realtime';
import { libraryStorage } from './database';
import { LibraryStoreContext } from './hooks';
import { forgetSavedPages } from '../data/cache';
import { attachLibraryStore } from './registry';
import { LibraryStore } from './store';


/**
 * How long after an account opens its saved library is read: the first screen draws
 * without it, and pages need it only once someone opens one.
 */
const startDelayMs = 1500;

/** Roots of the invalidations that move what the store keeps. */
const syncedRoots = new Set(['library', 'likes', 'playlists']);

/**
 * Runs the signed-in account's `LibraryStore`: reads it after the first screen, asks for
 * changes whenever the socket connects or a message says the store is behind, and patches
 * it with what the socket sends (hearts from this device too, through `applyChanges`).
 */
export function LibraryStoreProvider({ children }: PropsWithChildren) {
  const { state, api } = useAccount();
  const queryClient = useQueryClient();
  const { socket, onInvalidate, onChanges } = useRealtime();
  const account = state.status === 'signedIn' ? accountKey(state.server.url, state.user.id) : null;
  // The client changes with the token; the store stays the account's.
  const apiRef = useRef<Api | null>(api);
  apiRef.current = state.status === 'signedIn' ? api : null;
  const [store, setStore] = useState<LibraryStore | null>(null);

  useEffect(() => {
    if (!account) return;
    const sync = () => {
      const current = apiRef.current;
      if (!current) throw new Error('Signed out');
      return current.sync;
    };
    const next = new LibraryStore({
      snapshot: query => sync().snapshot(query),
      changes: query => sync().changes(query),
      tracks: body => sync().tracks(body),
      rows: body => sync().rows(body),
    }, libraryStorage(account));
    const detach = attachLibraryStore(queryClient, next);
    setStore(next);
    const timer = setTimeout(() => void next.start(), startDelayMs);
    return () => {
      clearTimeout(timer);
      next.stop();
      detach();
      setStore(current => (current === next ? null : current));
    };
  }, [account, queryClient]);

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
  useEffect(() => store?.onPulled(({ albums, playlists, mixes, askedAt }) => {
    const index = store.index;
    const untouched = (key: readonly unknown[]) => (queryClient.getQueryState(key)?.dataUpdatedAt ?? 0) <= askedAt;
    for (const id of albums) {
      const album = index.album(id);
      if (album && untouched(queryKeys.album(id))) {
        queryClient.setQueryData<AlbumDetail>(queryKeys.album(id), current => current && { ...album, versions: current.versions, moreBy: current.moreBy });
      }
    }
    for (const id of playlists) {
      const playlist = index.playlist(id);
      if (playlist && untouched(queryKeys.playlist(id))) queryClient.setQueryData<PlaylistDetail>(queryKeys.playlist(id), current => current && playlist);
    }
    for (const id of mixes) {
      const mix = index.mix(id);
      if (mix && untouched(queryKeys.mix(id))) queryClient.setQueryData<MixDetail>(queryKeys.mix(id), current => current && mix);
    }
    forgetSavedPages(key => key[0] !== 'album' && store.covers(key));
  }), [queryClient, store]);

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
