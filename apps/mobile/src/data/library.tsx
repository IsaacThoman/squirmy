import { ApiError, cachedInLibrary, heartFields, heartRollback, planChanges, TrackStore, type ChangePlan } from '@squirmy/client-core';
import type {
  AlbumDetail, ArtistDetail, CreateCustomMixRequest, LikeEntityType, MixDetail, Page,
  MovePlaylistItemRequest, PlaylistDetail, PlaylistSummary, TrackSummary, UpdateCustomMixRequest, User, WantEntityType,
} from '@squirmy/contracts';
import { changedEntityKey, queryKeys } from '@squirmy/contracts/runtime';
import { useMutation, useQuery, useQueryClient, type InfiniteData, type QueryClient } from '@tanstack/react-query';
import {
  createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type PropsWithChildren,
} from 'react';
import { useAccountKey, useSignedInApi, useWantlistEnabled, type Api } from '../account/AccountProvider';
import { announce, useBriefFailures } from '../inlineFeedback';
import { libraryStoreOf } from '../library-store/registry';
import { heartFailure } from '../library/heart';
import { moveInTurn, type PlaylistReorder } from '../library/reorder';
import { playlistEditFailure, wantFailure } from '../library/failures';
import { accountItem } from './accountStorage';
import { cacheLifetime, forgetSavedPages } from './cache';
import { applyChanges, cachedAnswers } from './changes';
import { persistConfirmed } from './confirmed';
import { LikeQueue, likeRetryDelay, type QueuedLike } from './likeQueue';
import { KeyedValues } from './keyedValues';
import { findTrack, remembersToDrop, withLikedTrack } from './likePatch';
import { useRealtime } from './realtime';
import { useShownSubscription } from '../screenVisibility';
import { useLibraryStore } from '../library-store/hooks';

type LikeKey = `${LikeEntityType}:${string}`;

type PlaylistEditQueueEntry = {
  /** Number of move/remove edits still pending for this playlist. */
  pending: number;
  /** The last server-confirmed playlist snapshot before the remaining pending edits. */
  snapshot: PlaylistDetail | undefined;
  stopSavingSnapshot?: () => void;
  /** Serialized promise chain for this playlist; resolves whether every move in the chain succeeded. */
  chain: Promise<boolean>;
};

/**
 * Standalone files can outlive both the last page that showed a recording and the
 * synced library. Persist confirmed blocks and echoes even if no copy is in memory
 * yet. Optimistic edits stay in memory. Each account has its own store and listeners.
 */
class DeviceTrackStore extends TrackStore {
  private readonly blocks = new Set<(id: string, blocked: boolean) => void>();

  onBlock(listener: (id: string, blocked: boolean) => void): () => void {
    this.blocks.add(listener);
    return () => this.blocks.delete(listener);
  }

  confirmBlocks(patches: ChangePlan['patches']): void {
    for (const [id, fields] of patches) {
      if (typeof fields.blocked === 'boolean') for (const listener of this.blocks) listener(id, fields.blocked);
    }
  }
}

/**
 * What stays the same while the library changes: the stores and the commands. A song row
 * reads its own heart from `likes`, so a heart, a refusal or a realtime message re-renders
 * the rows it concerns rather than every reader of the library.
 */
type LibraryValue = {
  /** The initiating account is still active, even if the page that started an edit has closed. */
  isCurrentSession: () => boolean;
  tracks: DeviceTrackStore;
  /** Hearts changed here (or on another device) since the screens' data was loaded, by `type:id`. */
  likes: KeyedValues<boolean>;
  /**
   * The heart, the one way to save to or remove from the library. It shows at once, and the
   * heart itself is the confirmation; a refusal sets it back and shows on the heart for a few
   * seconds (`useLikeFailure`). `title` names the item there.
   */
  setLiked: (type: LikeEntityType, id: string, liked: boolean, title?: string) => void;
  /**
   * Adds the item to the wantlist or takes it off, the same both ways as on web. It shows at
   * once; a refusal sets it back and shows on the control for a few seconds (`useWantFailure`).
   */
  setWanted: (type: WantEntityType, id: string, wanted: boolean, title: string) => void;
  /** Shows `message` on the playlist's page and announces it; null takes it away, as the next edit does. */
  failPlaylist: (id: string, message: string | null) => void;
  /** Per-playlist queue serializing item move/remove mutations so rapid drags cannot race. */
  playlistEdits: Map<string, PlaylistEditQueueEntry>;
  /** Blocks or unblocks an artist for this user. Shows at once, goes back if the server refuses. */
  setArtistBlocked: (id: string, blocked: boolean, name?: string) => Promise<void>;
  /**
   * Blocks or unblocks a song for this user: it stays listed, grayed out and skipped. Shows at
   * once wherever the song is (lists, pages, the queue), and goes back if the server refuses.
   */
  setTrackBlocked: (id: string, blocked: boolean, title?: string) => Promise<void>;
};

type Wants = {
  /** Whether the item is on the wantlist: as changed here, else as the server lists it (or says so itself, `fromServer`). */
  isWanted: (id: string, fromServer?: boolean) => boolean;
  /** Wantlist changes the server just refused, by id: the value it would not take. */
  failures: ReadonlyMap<string, boolean>;
};

const LibraryContext = createContext<LibraryValue | null>(null);
/** Hearts the server just refused, by `type:id`: the value it would not take. */
const LikeFailuresContext = createContext<ReadonlyMap<string, boolean>>(new Map());
const WantsContext = createContext<Wants>({ isWanted: (_id, fromServer = false) => fromServer, failures: new Map() });
/** Playlist edits the server just refused, by playlist id: what the playlist's page says, for a few seconds. */
const PlaylistFailuresContext = createContext<ReadonlyMap<string, string>>(new Map());

const noSummaries = () => Promise.reject(new Error('Signed out'));
const likedTracksKey = [...queryKeys.likes(), 'track'];

/**
 * Shows a heart everywhere at once, as the same `patch` change the server then sends every
 * device of the user (`applyChanges`): every cached answer that carries the item gets the new
 * flag, and Liked Songs gains or loses the track, so nothing has to be fetched again. A
 * hearted track or artist is in the library; an unhearted one may still be (a song of a saved album,
 * or the server's collection for a user who includes it), so `inLibrary` waits for the server's patch then
 * (`heartFields`). A refusal passes the `fields` that put the item back as it was.
 */
type LikePatchEntry = {
  type: LikeEntityType;
  id: string;
  liked: boolean;
  fields: Record<string, unknown>;
};

/**
 * Shows one or more hearts everywhere at once in a single `ChangePlan` pass (`applyChanges`),
 * so flushing a backlog of offline hearts updates the query cache, track store, library store
 * and Liked Songs once instead of once per heart.
 */
function patchLikes(queryClient: QueryClient, tracks: TrackStore, entries: readonly LikePatchEntry[]) {
  if (!entries.length) return;
  const plan = planChanges(entries.map(({ type, id, fields }) => ({ kind: 'patch' as const, entity: type, id, fields })));
  applyChanges(queryClient, plan, { own: true });
  tracks.patch(plan.patches);
  const list = queryClient.getQueryState<InfiniteData<Page<TrackSummary>>>(likedTracksKey);
  if (!list?.data) return;
  let current = list.data;
  let invalidated = false;
  for (const { type, id, liked } of entries) {
    if (type !== 'track') continue;
    let track: TrackSummary | undefined;
    if (liked) {
      // A confirmation usually finds the optimistic addition at the top.
      // withLikedTrack checks the rest of the list before inserting.
      if (current.pages[0]?.items[0]?.id === id) continue;
      for (const answer of cachedAnswers(queryClient)) {
        track = findTrack(answer, id);
        if (track) break;
      }
      // An optimistic removal may just have taken the only query copy out of Liked Songs.
      track ??= tracks.recording(id);
      if (!track) {
        if (!invalidated) {
          invalidated = true;
          void queryClient.invalidateQueries({ queryKey: likedTracksKey, refetchType: 'none' });
        }
        continue;
      }
    }
    current = withLikedTrack(current, id, track ?? null);
  }
  if (current !== list.data) queryClient.setQueryData(likedTracksKey, current, { updatedAt: list.dataUpdatedAt });
}

function patchLike(queryClient: QueryClient, tracks: TrackStore, type: LikeEntityType, id: string, liked: boolean, fields = heartFields(type, liked)) {
  patchLikes(queryClient, tracks, [{ type, id, liked, fields }]);
}

/**
 * What the user keeps: hearts (their library), the wantlist and the track summaries every
 * screen shares. Hearts apply at once. Made offline, they wait in a queue (kept across
 * launches) and are sent when the server is back. One the server refuses (a 500 included)
 * rolls back and says so on the heart, as on web; so does one that still cannot reach the
 * server after a few tries while the app is online (`likeRetryDelay`).
 */
export function LibraryProvider({ children }: PropsWithChildren) {
  const api = useSignedInApi();
  const account = useAccountKey();
  const queryClient = useQueryClient();
  const store = useLibraryStore();
  const { onInvalidate, onChanges, offline, expectEcho, emitExternalInvalidation } = useRealtime();
  // One store per account, reading the current client: a new client (a token or server
  // update) must not drop the cached summaries or rebuild what is built on the store.
  // The query client survives account switches. Only the current session may finish an edit against it.
  const activeApi = useRef(api);
  useLayoutEffect(() => {
    activeApi.current = api;
    return () => { activeApi.current = null; };
  }, [api]);
  const tracks = useMemo(() => new DeviceTrackStore(body => activeApi.current?.catalog.trackSummaries(body) ?? noSummaries()), [account]);
  const playlistEdits = useMemo(() => {
    void account;
    return new Map<string, PlaylistEditQueueEntry>();
  }, [account]);
  const queue = useMemo(() => api && account ? new LikeQueue(likeStorage(account), async ({ type, id, liked }) => {
    // The server patches this phone too (it already shows the change, so that echo is not
    // refetched) and invalidates the lists that gain or lose the item: the library's, Liked
    // Songs and Home. A reconnect refreshes them if that is missed.
    const cancelEcho = api.external ? undefined : expectEcho(changedEntityKey(type, id));
    try {
      const result = await (liked ? api.userdata.like(type, id) : api.userdata.unlike(type, id));
      if (api.external && activeApi.current === api) {
        const keys = [queryKeys.likes(), queryKeys.library(), queryKeys.home()];
        for (const queryKey of keys) void queryClient.invalidateQueries({ queryKey });
        emitExternalInvalidation([queryKeys.likes()], type === 'track' ? { trackId: id, liked } : undefined);
      }
      return result;
    } catch (error) {
      cancelEcho?.();
      throw error;
    }
  }) : null, [account, api, emitExternalInvalidation, expectEcho, queryClient]);
  const [likes] = useState(() => new KeyedValues<boolean>());
  useEffect(() => likes.replace(queue?.pending.map(like => [`${like.type}:${like.id}`, like.liked] as const) ?? []), [likes, queue]);

  // Forgetting a heart that is not remembered, or remembering the one that is, changes nothing and tells no one.
  const remember = useCallback((key: LikeKey, liked: boolean | undefined) => likes.set(key, liked), [likes]);

  // Another device changed a like: the pages refetch on their own, so only the cached
  // track summaries (queue rows, Now Playing) need the new value, and what this device
  // remembered for albums and artists gives way to the server's.
  useEffect(() => {
    let live = true;
    const stop = onInvalidate((keys, { own }) => {
      if (own) return;
      for (const key of keys) {
        const [root, id] = key;
        if (root === 'home' && id === 'mix' && typeof key[2] === 'string') {
          remember(`mix:${key[2]}`, undefined);
          continue;
        }
        if (typeof id !== 'string') continue;
        if (root === 'track' && api) {
          api.catalog.track(id).then(track => {
            if (!live) return;
            tracks.prime([track]);
            remember(`track:${id}`, track.liked);
          }, () => undefined);
        } else if (root === 'album' || root === 'artist') {
          remember(`${root}:${id}`, undefined);
        }
      }
    });
    return () => {
      live = false;
      stop();
    };
  }, [api, onInvalidate, remember, tracks]);

  const activeQueue = useRef(queue);
  activeQueue.current = queue;
  const isOffline = useRef(offline);
  isOffline.current = offline;
  const retry = useRef<{ timer?: ReturnType<typeof setTimeout>; failedTries: number }>({ failedTries: 0 });
  const { failures: likeFailures, fail: failLike, drop: dropLikeFailure } = useBriefFailures<boolean>();
  const flush = useCallback(() => {
    if (!queue) return;
    clearTimeout(retry.current.timer);
    void queue.flush().then(({ applied, refused }) => {
      if (activeQueue.current !== queue) return;
      const pendingKeys = queue.pending.length ? new Set(queue.pending.map(item => `${item.type}:${item.id}`)) : null;
      const isPending = (like: QueuedLike) => Boolean(pendingKeys?.has(`${like.type}:${like.id}`));
      const ratingFavorites = Boolean(activeApi.current?.external?.ratingFavorites);

      // The server has these now, and every cached copy (query cache, library store and track store)
      // is patched in one batch before dropping the local overrides, so readers never snap back
      // while the socket echoes are still batched or in flight.
      const settledApplied = applied.filter(like => !isPending(like));
      const settledRefused = refused.filter(like => !isPending(like));
      const batch: LikePatchEntry[] = [];
      for (const like of settledApplied) {
        const base = heartFields(like.type, like.liked);
        const fields = like.type === 'track' && ratingFavorites ? { ...base, rating: like.liked ? 5 : null } : base;
        batch.push({ type: like.type, id: like.id, liked: like.liked, fields });
      }
      for (const like of settledRefused) {
        batch.push({ type: like.type, id: like.id, liked: !like.liked, fields: heartRollback(like.type, like.liked, like.inLibrary) });
      }
      if (batch.length) patchLikes(queryClient, tracks, batch);
      for (const like of settledApplied) remember(`${like.type}:${like.id}`, undefined);
      const notifyRefusal = (like: QueuedLike) => {
        remember(`${like.type}:${like.id}`, undefined);
        // The heart shows it, and a tap on it sends the same change again.
        failLike(`${like.type}:${like.id}`, like.liked);
        announce(heartFailure(like.liked, like.title));
      };
      settledRefused.forEach(notifyRefusal);

      // Offline, the reconnect sends what is left, however long that takes: hearts made on
      // a plane wait for the ground. Online, the server could not be reached, so try again a
      // few times, then give up and say so rather than show a heart that never saved.
      if (!queue.pending.length || isOffline.current) {
        retry.current.failedTries = 0;
        return;
      }
      const delay = likeRetryDelay(++retry.current.failedTries);
      clearTimeout(retry.current.timer);
      if (delay === null) {
        retry.current.failedTries = 0;
        const dropped = queue.giveUp();
        if (dropped.length) {
          patchLikes(queryClient, tracks, dropped.map(like => ({
            type: like.type, id: like.id, liked: !like.liked, fields: heartRollback(like.type, like.liked, like.inLibrary),
          })));
          dropped.forEach(notifyRefusal);
        }
      } else {
        retry.current.timer = setTimeout(flush, delay);
      }
    });
  }, [failLike, queryClient, queue, remember, tracks]);
  useEffect(() => {
    if (!offline) flush();
  }, [flush, offline]);
  useEffect(() => () => clearTimeout(retry.current.timer), [queue]);

  /** Applies a heart at once and queues it. Offline it waits in the queue: that is not a failure, so nothing says so. */
  const change = useCallback((like: QueuedLike) => {
    if (!queue) return;
    const { type, id, liked } = like;
    // The queue keeps the first membership for a refusal, even if a removal becomes
    // a save offline. The synced library and queue can outlive every cached page.
    let inLibrary: boolean | undefined;
    if ('inLibrary' in heartFields(type, true)) {
      inLibrary = cachedInLibrary(cachedAnswers(queryClient), id) ?? (type === 'track'
        ? (store?.index.recording(id) ?? tracks.recording(id))?.inLibrary
        : store?.index.artists.get(id)?.inLibrary);
    }
    dropLikeFailure(`${type}:${id}`);
    remember(`${type}:${id}`, liked);
    patchLike(queryClient, tracks, type, id, liked);
    queue.add(inLibrary === undefined ? like : { ...like, inLibrary });
    flush();
  }, [dropLikeFailure, flush, queryClient, queue, remember, store, tracks]);
  const setLiked = useCallback((type: LikeEntityType, id: string, liked: boolean, title?: string) =>
    change({ type, id, liked, ...title !== undefined && { title } }), [change]);

  // What the server announces reaches the queue rows, Now Playing and the lock screen too.
  // A heart from another device is the server's latest word on the item:
  // what this device remembered gives way to it, unless a change made here is still on its way.
  useEffect(() => onChanges((plan, { remoteLikes, previousMembership }) => {
    // An earlier tap already committed. Keep its membership for rollback without
    // displaying it over the newer tap while the request is in flight.
    if (previousMembership) queue?.confirmMembership(previousMembership);
    tracks.patch(plan.patches);
    tracks.confirmBlocks(plan.patches);
    const drop = remembersToDrop(remoteLikes, key => Boolean(queue?.pending.some(like => `${like.type}:${like.id}` === key)));
    for (const key of drop) remember(key as LikeKey, undefined);
  }), [onChanges, queue, remember, tracks]);

  // What is on the wantlist, for menus and album pages to offer adding or removing. Only
  // asked for while the server has the wantlist on; the first page holds what anyone keeps.
  const wantlistOn = useWantlistEnabled();
  const wants = useQuery({
    queryKey: queryKeys.wants(),
    queryFn: () => api!.userdata.wants({ limit: 200 }),
    enabled: Boolean(api) && wantlistOn,
  });
  const wantedIds = useMemo(() => new Set(wants.data?.items.map(item => item.type === 'album' ? item.album.id : item.track.id)), [wants.data]);
  // Changes made here, shown until the server's list has them.
  const [wantChanges, setWantChanges] = useState<ReadonlyMap<string, boolean>>(new Map());
  useEffect(() => {
    setWantChanges(current => current.size ? new Map() : current);
  }, [account]);
  const changeWant = useCallback((id: string, wanted: boolean | undefined) => setWantChanges(current => {
    if (wanted === undefined ? !current.has(id) : current.get(id) === wanted) return current;
    const next = new Map(current);
    if (wanted === undefined) next.delete(id);
    else next.set(id, wanted);
    return next;
  }), []);

  const { failures: wantFailures, fail: failWant, drop: dropWantFailure } = useBriefFailures<boolean>();
  const wantSeq = useRef(new Map<string, number>());
  const setWanted = useCallback((type: WantEntityType, id: string, wanted: boolean, title: string) => {
    if (!api) return;
    const seq = (wantSeq.current.get(id) ?? 0) + 1;
    wantSeq.current.set(id, seq);
    dropWantFailure(id);
    changeWant(id, wanted);
    const patchAlbum = (value: boolean) => {
      if (type === 'album') queryClient.setQueryData<AlbumDetail>(queryKeys.album(id), album => album && { ...album, wanted: value });
    };
    patchAlbum(wanted);
    (wanted ? api.userdata.want(type, id) : api.userdata.unwant(type, id)).then(
      () => {
        if (activeApi.current !== api) return;
        return queryClient.invalidateQueries({ queryKey: queryKeys.wants() }).then(() => {
          if (activeApi.current === api && wantSeq.current.get(id) === seq) changeWant(id, undefined);
        });
      },
      () => {
        if (activeApi.current !== api || wantSeq.current.get(id) !== seq) return;
        changeWant(id, undefined);
        patchAlbum(!wanted);
        // The control shows it, and a tap on it sends the same change again.
        failWant(id, wanted);
        announce(wantFailure(wanted, title));
      },
    );
  }, [api, changeWant, dropWantFailure, failWant, queryClient]);

  // Kept here rather than in the page: a removal made from a song's menu sheet is told on the playlist's page beneath it.
  const { failures: playlistFailures, fail: failPlaylistEdit, drop: dropPlaylistFailure } = useBriefFailures<string>();
  const failPlaylist = useCallback((id: string, message: string | null) => {
    if (message === null) return dropPlaylistFailure(id);
    failPlaylistEdit(id, message);
    announce(message);
  }, [dropPlaylistFailure, failPlaylistEdit]);

  const setArtistBlocked = useCallback(async (id: string, blocked: boolean, name?: string) => {
    if (!api || activeApi.current !== api) return;
    const previousMe = queryClient.getQueriesData<User>({ queryKey: queryKeys.me() });
    const previousArtist = queryClient.getQueryData<ArtistDetail>(queryKeys.artist(id));
    queryClient.setQueriesData<User>({ queryKey: queryKeys.me() }, current => {
      if (!current) return current;
      const next = blocked
        ? [id, ...(current.blockedArtistIds ?? []).filter(existing => existing !== id)]
        : (current.blockedArtistIds ?? []).filter(existing => existing !== id);
      return { ...current, blockedArtistIds: next };
    });
    queryClient.setQueryData<ArtistDetail>(queryKeys.artist(id), current => current && {
      ...current,
      blocked,
    });
    try {
      if (blocked) await api.userdata.blockArtist(id);
      else await api.userdata.unblockArtist(id);
    } catch {
      if (activeApi.current !== api) return;
      for (const [key, data] of previousMe) queryClient.setQueryData(key, data);
      if (previousArtist) queryClient.setQueryData(queryKeys.artist(id), previousArtist);
      announce(blocked ? `Couldn’t block ${name ?? 'this artist'}. Try again.` : `Couldn’t unblock ${name ?? 'this artist'}. Try again.`);
    } finally {
      if (activeApi.current === api) void Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.me() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.blockedArtists() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.artist(id) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.home() }),
      ]);
    }
  }, [api, queryClient]);

  // The same `patch` change the server then sends every device, so the song grays where it is.
  const setTrackBlocked = useCallback(async (id: string, blocked: boolean, title?: string) => {
    if (!api || activeApi.current !== api) return;
    const show = (value: boolean) => {
      const plan = planChanges([{ kind: 'patch', entity: 'track', id, fields: { blocked: value } }]);
      applyChanges(queryClient, plan, { own: true, provisional: true });
      tracks.patch(plan.patches);
      return plan;
    };
    const plan = show(blocked);
    try {
      if (blocked) await api.userdata.blockTrack(id);
      else await api.userdata.unblockTrack(id);
    } catch {
      if (activeApi.current !== api) return;
      show(!blocked);
      announce(blocked ? `Couldn’t block ${title ? `“${title}”` : 'this song'}. Try again.` : `Couldn’t unblock ${title ? `“${title}”` : 'this song'}. Try again.`);
      return;
    } finally {
      // Station and mix pictures leave blocked songs out.
      if (activeApi.current === api) void queryClient.invalidateQueries({ queryKey: queryKeys.home() });
    }
    if (activeApi.current !== api) return;
    libraryStoreOf(queryClient)?.patch(plan);
    tracks.confirmBlocks(plan.patches);
  }, [api, queryClient, tracks]);

  const isCurrentSession = useMemo(() => {
    const current = cacheLifetime();
    return () => api !== null && activeApi.current === api && current();
  }, [api]);
  const value = useMemo<LibraryValue>(() => ({
    isCurrentSession,
    tracks, likes, setLiked, setWanted, failPlaylist, playlistEdits, setArtistBlocked, setTrackBlocked,
  }), [failPlaylist, isCurrentSession, likes, playlistEdits, setArtistBlocked, setLiked, setTrackBlocked, setWanted, tracks]);
  const wantState = useMemo<Wants>(() => ({
    isWanted: (id, fromServer = false) => wantChanges.get(id) ?? (fromServer || wantedIds.has(id)),
    failures: wantFailures,
  }), [wantChanges, wantFailures, wantedIds]);

  return (
    <LibraryContext.Provider value={value}>
      <LikeFailuresContext.Provider value={likeFailures}>
        <WantsContext.Provider value={wantState}>
          <PlaylistFailuresContext.Provider value={playlistFailures}>{children}</PlaylistFailuresContext.Provider>
        </WantsContext.Provider>
      </LikeFailuresContext.Provider>
    </LibraryContext.Provider>
  );
}

function likeStorage(account: string) {
  const item = accountItem<QueuedLike[]>('likes', account);
  return { load: () => item.read() ?? [], save: (likes: readonly QueuedLike[]) => item.write([...likes]) };
}

function useLibrary(): LibraryValue {
  const library = useContext(LibraryContext);
  if (!library) throw new Error('useLibrary must be used inside LibraryProvider');
  return library;
}

export function useTrackStore(): DeviceTrackStore {
  return useLibrary().tracks;
}

/** A track's summary from the shared store, fetched in a batch when it is not there yet. */
export function useTrack(trackId: string | null | undefined, albumId: string | null | undefined): TrackSummary | undefined {
  const { tracks } = useLibrary();
  const resolvedAlbumId = albumId ?? null;
  const getSnapshot = useCallback(
    () => (trackId ? tracks.peek(trackId, resolvedAlbumId) : undefined),
    [resolvedAlbumId, trackId, tracks],
  );
  const summary = useSyncExternalStore(useShownSubscription(tracks.subscribe), getSnapshot);
  useEffect(() => {
    if (trackId && !summary) tracks.get(trackId, resolvedAlbumId);
  }, [resolvedAlbumId, summary, trackId, tracks]);
  return summary;
}

/**
 * Whether the heart is on (the user saved it to their library), counting changes not yet
 * reflected in `liked` from the server.
 */
export function useLiked(type: LikeEntityType, id: string | undefined, liked: boolean | undefined): boolean {
  const { likes } = useLibrary();
  const changed = useSyncExternalStore(useShownSubscription(likes.subscribe), () => id ? likes.get(`${type}:${id}`) : undefined);
  return changed ?? liked ?? false;
}

/** Hearts changed here or on another device since the screens' data was loaded, by `type:id`. */
export function useLikeChanges(): ReadonlyMap<string, boolean> {
  const { likes } = useLibrary();
  return useSyncExternalStore(useShownSubscription(likes.subscribe), likes.all);
}

/** The change to the item's heart that the server just refused, if any: the value it would not take. */
export function useLikeFailure(type: LikeEntityType, id: string | undefined): boolean | undefined {
  const likeFailures = useContext(LikeFailuresContext);
  return id ? likeFailures.get(`${type}:${id}`) : undefined;
}

/** Every heart change the server just refused, by `type:id`, for a list that builds its menus from what it already read. */
export function useLikeFailures(): ReadonlyMap<string, boolean> {
  return useContext(LikeFailuresContext);
}

/** The wantlist change the server just refused for the item, if any: the value it would not take. */
export function useWantFailure(id: string | undefined): boolean | undefined {
  const { failures } = useContext(WantsContext);
  return id ? failures.get(id) : undefined;
}

/** What the playlist's page says about an edit the server just refused, for a few seconds. */
export function usePlaylistFailure(id: string | undefined): string | undefined {
  const playlistFailures = useContext(PlaylistFailuresContext);
  return id ? playlistFailures.get(id) : undefined;
}

export function useLibraryActions() {
  const { setLiked, setWanted, setArtistBlocked, setTrackBlocked } = useLibrary();
  return { setLiked, setWanted, setArtistBlocked, setTrackBlocked };
}

/** Whether the item is on the wantlist; `fromServer` is what its own page says, if anything. */
export function useWanted(id: string | undefined, fromServer?: boolean): boolean {
  const { isWanted } = useContext(WantsContext);
  return id ? isWanted(id, fromServer) : false;
}

type AddChange = { id: string; tracks: readonly TrackSummary[]; anyway?: boolean };

/** What adding answered: `skipped` when the playlist already had some of the songs, so the server left them out. */
export type AddResult = { added: number; skipped: boolean };

/**
 * Playlist edits. Each one updates the cached playlist from the server's answer. Creating,
 * renaming and adding are made from sheets, which wait for the answer and show a refusal
 * themselves; a refused move, removal or deletion is shown on the playlist's page
 * (`usePlaylistFailure`), and a move or removal goes back to how it was.
 */
export function usePlaylistActions() {
  const api = useSignedInApi();
  const queryClient = useQueryClient();
  const { isCurrentSession, failPlaylist, playlistEdits, tracks: trackStore } = useLibrary();
  // A mounted mutation observer otherwise replaces a pending edit's callbacks with the next account's.
  const mutationKey = ['playlists', 'edit', useAccountKey()];
  const { emitExternalInvalidation } = useRealtime();
  const store = useLibraryStore();
  const playlistsChanged = () => {
    void queryClient.invalidateQueries({ queryKey: [...queryKeys.playlists(), 'list'] });
    void queryClient.invalidateQueries({ queryKey: queryKeys.home() });
    if (api?.external) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.libraryItems() });
      emitExternalInvalidation([queryKeys.playlists()]);
    } else {
      store?.requestPull();
    }
  };
  const settle = (playlist: PlaylistDetail | PlaylistSummary) => {
    if (!isCurrentSession()) return;
    if ('items' in playlist) {
      queryClient.setQueryData(queryKeys.playlist(playlist.id), playlist);
      store?.absorbPlaylist(playlist);
    }
    playlistsChanged();
  };
  const cached = (id: string) => queryClient.getQueryData<PlaylistDetail>(queryKeys.playlist(id));
  const run = <T,>(work: (api: Api) => Promise<T>) => api && isCurrentSession() ? work(api) : Promise.reject(new Error('Signed out'));

  const create = useMutation({
    mutationKey,
    mutationFn: (name: string) => run(api => api.userdata.createPlaylist({ name })),
    onSuccess: settle,
  });
  const rename = useMutation({
    mutationKey,
    mutationFn: ({ id, name }: { id: string; name: string }) => run(api => api.userdata.updatePlaylist(id, { name })),
    onSuccess: summary => {
      if (!isCurrentSession()) return;
      queryClient.setQueryData<PlaylistDetail>(queryKeys.playlist(summary.id), playlist => playlist && { ...playlist, ...summary });
      settle(summary);
    },
  });
  const remove = useMutation({
    mutationKey,
    mutationFn: (id: string) => run(api => api.userdata.deletePlaylist(id)),
    onMutate: id => { if (isCurrentSession()) failPlaylist(id, null); },
    onSuccess: (_ok, id) => {
      if (!isCurrentSession()) return;
      queryClient.removeQueries({ queryKey: queryKeys.playlist(id) });
      // Nor does its saved page come back when something opens it again.
      forgetSavedPages(key => key[0] === queryKeys.playlist(id)[0] && key[1] === id);
      playlistsChanged();
    },
    onError: (_error, id) => { if (isCurrentSession()) failPlaylist(id, playlistEditFailure('delete')); },
  });
  // Without `anyway`, tracks the playlist already has are left out.
  const add = useMutation({
    mutationKey,
    mutationFn: ({ id, tracks, anyway }: AddChange) => run(api => api.userdata.addPlaylistItems(id, {
      tracks: tracks.map(track => ({ trackId: track.id, albumId: track.album?.id ?? null })),
      skipDuplicates: !anyway,
    })),
    onSuccess: settle,
  });
  /**
   * Moves and removals show at once and serialize per playlist so rapid consecutive drags never
   * overtake each other on the wire; stale responses skip overwriting the cache while another
   * mutation for the same playlist is still pending, and a refusal puts it back.
   */
  const enqueueEdit = (change: { id: string } & (MovePlaylistItemRequest | { itemId: string; toIndex?: never })): Promise<PlaylistDetail> => {
    if (!isCurrentSession()) return Promise.reject(new Error('Signed out'));
    const { id, ...edit } = change;
    const { itemId, toIndex } = edit;
    failPlaylist(id, null);
    let entry = playlistEdits.get(id);
    if (!entry) {
      entry = { pending: 0, snapshot: undefined, chain: Promise.resolve(true) };
      playlistEdits.set(id, entry);
    }
    const currentEntry = entry;
    const previous = queryClient.getQueryData<PlaylistDetail>(queryKeys.playlist(id));
    if (entry.pending === 0) {
      entry.snapshot = previous;
      entry.stopSavingSnapshot = persistConfirmed(queryClient, queryKeys.playlist(id), () => currentEntry.snapshot);
    }
    entry.pending += 1;
    if (previous) {
      const items = previous.items.filter(item => item.itemId !== itemId);
      const moved = previous.items.find(item => item.itemId === itemId);
      if (toIndex !== undefined && moved) items.splice(toIndex, 0, moved);
      queryClient.setQueryData(queryKeys.playlist(id), { ...previous, items, trackCount: items.length });
    }
    void queryClient.cancelQueries({ queryKey: queryKeys.playlist(id) });

    let resolveEdit!: (playlist: PlaylistDetail) => void;
    let rejectEdit!: (error: unknown) => void;
    const result = new Promise<PlaylistDetail>((resolve, reject) => {
      resolveEdit = resolve;
      rejectEdit = reject;
    });
    const nextChain = currentEntry.chain.then(async earlier => {
      try {
        const playlist = await run(api => toIndex === undefined
          ? api.userdata.removePlaylistItem(id, itemId)
          : api.userdata.movePlaylistItem(id, edit));
        currentEntry.pending -= 1;
        if (currentEntry.pending === 0) {
          currentEntry.stopSavingSnapshot?.();
          currentEntry.snapshot = undefined;
          settle(playlist);
        } else {
          // Keep the latest server-confirmed order for rollback if a later queued edit fails.
          currentEntry.snapshot = playlist;
        }
        resolveEdit(playlist);
        return earlier;
      } catch (error) {
        currentEntry.pending -= 1;
        if (currentEntry.pending === 0) currentEntry.stopSavingSnapshot?.();
        if (!isCurrentSession()) {
          rejectEdit(error);
          return false;
        }
        if (currentEntry.pending === 0) {
          if (currentEntry.snapshot) queryClient.setQueryData(queryKeys.playlist(id), currentEntry.snapshot);
          currentEntry.snapshot = undefined;
          void queryClient.invalidateQueries({ queryKey: queryKeys.playlist(id) });
        }
        const staleUndo = edit.toIndex !== undefined && edit.expectedSource && error instanceof ApiError
          && (error.code === 'playlist_changed' || error.code === 'playlist_item_not_found');
        failPlaylist(id, playlistEditFailure(staleUndo ? 'staleUndo' : toIndex === undefined ? 'remove' : 'move'));
        rejectEdit(error);
        return false;
      }
    });
    currentEntry.chain = nextChain;
    void nextChain.then(() => {
      if (currentEntry.chain === nextChain && currentEntry.pending === 0) playlistEdits.delete(id);
    });
    return result;
  };

  return {
    isCurrentSession,
    create: (name: string) => create.mutateAsync(name),
    rename: (id: string, name: string) => rename.mutateAsync({ id, name }),
    /** Resolves once the server has deleted it; a refusal is shown on the playlist's page. */
    remove: (id: string) => remove.mutateAsync(id),
    /**
     * Whether the playlist already has the track, from its cached page; undefined when
     * that page has not been loaded.
     */
    has: (id: string, trackId: string) => cached(id)?.items.some(item => item.track.id === trackId),
    /**
     * The tracks the playlist has already, from its page, which is loaded first when it is not
     * cached (as on web, a minute-old copy is current enough: the server's invalidations refresh
     * it). Empty when it can't be loaded: the server still leaves duplicates out.
     */
    repeated: async (id: string, tracks: readonly TrackSummary[]): Promise<TrackSummary[]> => {
      const detail = api ? await queryClient.fetchQuery({ queryKey: queryKeys.playlist(id), queryFn: async () => {
        const playlist = await api.userdata.playlist(id);
        trackStore.prime(playlist.items.map(item => item.track));
        return playlist;
      }, staleTime: 60_000 })
        .catch(() => undefined) : cached(id);
      const there = new Set(detail?.items.map(item => item.track.id));
      return tracks.filter(track => there.has(track.id));
    },
    /**
     * Adds the tracks, leaving out ones the playlist has unless `anyway` (the person chose to
     * add them again). Resolves once the server has answered; rejects when it refused.
     */
    add: async (playlist: Pick<PlaylistSummary, 'id'> & Partial<Pick<PlaylistSummary, 'trackCount'>>, tracks: readonly TrackSummary[],
      options: { anyway?: boolean } = {}): Promise<AddResult> => {
      const before = cached(playlist.id)?.items.length ?? playlist.trackCount;
      const answer = await add.mutateAsync({ id: playlist.id, tracks, anyway: options.anyway });
      // The answer is the whole playlist, so fewer new items than songs sent is how a skipped duplicate shows.
      const added = before === undefined ? tracks.length : Math.max(0, answer.items.length - before);
      return { added, skipped: !options.anyway && added < tracks.length };
    },
    move: (id: string, itemId: string, toIndex: number, anchor?: MovePlaylistItemRequest['anchor']) => {
      void enqueueEdit({ id, itemId, toIndex, anchor }).catch(() => undefined);
    },
    /**
     * Undoes this listener's drags (iOS reordering's ✕) with the fewest moves, once
     * the moves still on their way have been answered, one move at a time. Stops at the first
     * refusal, whose message stays on the page; makes none when one of the moves it waited for was
     * refused, since the order is then not the one they left; and stops before any move once `stop`
     * says so (reordering started again).
     */
    restoreOrder: async (id: string, draft: PlaylistReorder, stop?: () => boolean) => {
      const dragged = await playlistEdits.get(id)?.chain;
      if (!isCurrentSession() || dragged === false || stop?.()) return;
      const current = cached(id)?.items.map(item => item.itemId);
      if (!current) return;
      // Each restore move also queues through `enqueueEdit`, so a later ✕ waits for these too.
      await moveInTurn(draft.restores(current), move => enqueueEdit({ id, ...move }), stop);
    },
    /** Removes the item at once, with no Undo: the song can be added again from its menu. */
    removeItem: (id: string, itemId: string) => {
      void enqueueEdit({ id, itemId }).catch(() => undefined);
    },
  };
}

/**
 * Custom mix edits. Each answer that carries the mix is cached as its page and handed to the
 * library store (a custom mix is always in the library), and the lists that show it are read
 * again: the Library's, its Mixes, Home and Liked. The store also asks the server what changed,
 * so a new mix shows in the Library at once and a deleted one leaves it.
 */
export function useCustomMixActions() {
  const api = useSignedInApi();
  const queryClient = useQueryClient();
  const store = useLibraryStore();
  const { isCurrentSession, tracks } = useLibrary();
  const run = <T,>(work: (api: Api) => Promise<T>) => api && isCurrentSession() ? work(api) : Promise.reject(new Error('Signed out'));
  const lists = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.customMixes() });
    void queryClient.invalidateQueries({ queryKey: queryKeys.likes() });
    void queryClient.invalidateQueries({ queryKey: queryKeys.libraryItems() });
    // Home's rails, not the mix pages under it: the one just answered is current.
    void queryClient.invalidateQueries({ queryKey: queryKeys.home(), predicate: query => query.queryKey[1] !== 'mix' });
    store?.requestPull();
  };
  const settle = (mix: MixDetail, runsFor?: string) => {
    if (!isCurrentSession()) return mix;
    if (runsFor) void queryClient.invalidateQueries({ queryKey: queryKeys.mixRuns(runsFor) });
    tracks.prime(mix.tracks);
    queryClient.setQueryData(queryKeys.mix(mix.id), mix);
    store?.absorbMix(mix);
    lists();
    return mix;
  };

  return {
    isCurrentSession,
    /** Makes a mix and its first run; resolves with it. */
    create: (request: CreateCustomMixRequest) => run(api => api.radio.createMix(request)).then(settle),
    /** Changes a mix's name, recipe or schedule; the server makes it again with the new recipe. */
    update: (id: string, request: UpdateCustomMixRequest) => run(api => api.radio.updateMix(id, request)).then(settle),
    /** Makes the mix again now, with fresh picks. */
    refresh: (id: string) => run(api => api.radio.refreshMix(id)).then(mix => settle(mix, id)),
    /** Puts back an earlier run of the mix. */
    restore: (id: string, runId: string) => run(api => api.radio.restoreMixRun(id, runId)).then(mix => settle(mix, id)),
    /** Saves the mix's songs as a playlist of their own, which stays as it is; resolves with the playlist. */
    snapshot: (id: string, name?: string) => run(api => api.radio.snapshotMix(id, name ? { name } : {})).then(playlist => {
      if (!isCurrentSession()) return playlist;
      void queryClient.invalidateQueries({ queryKey: [...queryKeys.playlists(), 'list'] });
      void queryClient.invalidateQueries({ queryKey: queryKeys.libraryItems() });
      store?.requestPull();
      return playlist;
    }),
    /** Deletes the mix; resolves once the server has. */
    remove: (id: string) => run(api => api.radio.deleteMix(id)).then(() => {
      if (!isCurrentSession()) return;
      queryClient.removeQueries({ queryKey: queryKeys.mix(id) });
      forgetSavedPages(key => key[0] === 'home' && key[1] === 'mix' && key[2] === id);
      lists();
    }),
  };
}
