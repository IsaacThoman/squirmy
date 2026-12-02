import { queryKeys, type AlbumDetail, type PlaylistDetail } from '@squirmy/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type PropsWithChildren } from 'react';
import { useAccount, type Api } from '../account/AccountProvider';
import { accountKey } from '../account/accounts';
import { useRealtime } from '../data/realtime';
import { libraryStorage } from './database';
import { LibraryStoreContext } from './hooks';
import { attachLibraryStore } from './registry';
import { LibraryStore } from './store';


/**
 * How long after an account opens its saved library is read: the first screen draws
 * without it, and pages need it only once someone opens one.
 */
const startDelayMs = 1500;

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
  // pulls: this device's own patches already reached the cached pages through `applyChanges`,
  // and the store's older copy must not undo an edit the page shows before the server has it.
  useEffect(() => store?.onPulled(({ albums, playlists }) => {
    const index = store.index;
    for (const id of albums) {
      const album = index.album(id);
      if (album) queryClient.setQueryData<AlbumDetail>(queryKeys.album(id), current => current && { ...album, versions: current.versions, moreBy: current.moreBy });
    }
    for (const id of playlists) {
      const playlist = index.playlist(id);
      if (playlist) queryClient.setQueryData<PlaylistDetail>(queryKeys.playlist(id), current => current && playlist);
    }
  }), [queryClient, store]);

  useEffect(() => {
    if (!store) return;
    const stopInvalidations = onInvalidate((_keys, { seq }) => store.behind(seq));
    const stopChanges = onChanges((_plan, { seq }) => store.behind(seq));
    return () => {
      stopInvalidations();
      stopChanges();
    };
  }, [onChanges, onInvalidate, store]);

  return <LibraryStoreContext.Provider value={store}>{children}</LibraryStoreContext.Provider>;
}
