import type { HistoryItem, PlaybackContext, TrackSummary } from '@squirmy/contracts';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { Alert } from 'react-native';
import { useAccount, type Api } from '../../account/AccountProvider';
import { isNotFound } from '../../data/errors';
import { usePlaylistActions, usePlaylistFailure } from '../../data/library';
import { useHistory, useLikedTracks, usePlaylist } from '../../data/queries';
import { useRealtime } from '../../data/realtime';
import { useAvailability } from '../../downloads/DownloadsProvider';
import { useCapabilities } from '../../library/capabilities';
import { playAllFailure } from '../../library/failures';
import { uniqueTracks } from '../../library/loadAll';
import { collectionBackdrop } from '../../library/shared';
import { emptyHistory, emptyLiked, emptyPlaylist } from '../../library/listEmpty';
import { mosaicCovers } from '../../library/mosaic';
import { addedByNames, playlistEditsItems, playlistInfoLabel } from '../../library/playlistPage';
import { reportQueued } from '../../library/queued';
import { songCount } from '../../library/songCount';
import { usePlayAll } from '../../library/usePlayAll';
import { usePlaybackActions } from '../../playback';
import { PageState, QueryPageState } from '../Page';
import { CollectionArt, type ArtKind } from './CollectionArt';
import { artSize, ListButtons, ListEmptyMessage, TrackListPage } from './TrackListPage';

/** Liked Songs, listening history, or a playlist. */
export function PlaylistPage({ id }: { id: string }) {
  if (id === 'liked') return <LikedPage />;
  if (id === 'recent') return <HistoryPage />;
  return <UserPlaylistPage id={id} />;
}

const likedPage = (api: Api, cursor: string, limit: number) => api.userdata.likes('track', { cursor, limit });
const historyPage = (api: Api, cursor: string, limit: number) => api.userdata.history({ cursor, limit });
/** Each song once, at its latest play: the page lists songs, not every play of them. */
const historyTracks = (items: readonly HistoryItem[]) => uniqueTracks(items.map(item => item.track));
const likedContext: PlaybackContext = { type: 'liked', id: null, title: 'Liked Songs' };
const historyContext: PlaybackContext = { type: 'history', id: null, title: 'Recently Played' };

type ListProps = {
  title: string;
  special: ArtKind;
  facts: string;
  tracks: readonly TrackSummary[];
  /** Every page is in, so the count is the whole list's. */
  complete: boolean;
  playAll: ReturnType<typeof usePlayAll<unknown>>;
  context: PlaybackContext;
  empty: { title: string; description: string };
  loadMore: () => void;
  loadingMore: boolean;
};

/** Liked Songs and history: lists loaded a page at a time, whose Play loads the rest first. */
function PagedListPage({ title, special, facts, tracks, complete, playAll, context, empty, loadMore, loadingMore }: ListProps) {
  const actions = usePlaybackActions();
  const { canPlay } = useAvailability();
  const play = (shuffle: boolean, start?: number) => playAll.run(start, shuffle,
    all => actions.playTracks(all, { start, shuffle, context }));
  // `playAll` is new each render; the rows reach the latest through a ref, so they are not all drawn again.
  const latest = useRef(play);
  latest.current = play;
  const onPlay = useCallback((index: number) => latest.current(false, index), []);
  const playable = tracks.some(canPlay);
  // Queueing, like playing, takes the whole list, loading the rest of it first.
  const enqueue = (placement: 'next' | 'last') => playAll.enqueue(actions.countsForQueue, all => {
    if (actions.enqueue(all, placement)) reportQueued(title, placement);
  });
  const artworks = useMemo(() => special === 'recent'
    ? mosaicCovers(tracks.flatMap(track => track.album?.artwork ?? [])).slice(0, 4) : [], [special, tracks]);
  return <TrackListPage
    art={<CollectionArt artworks={artworks} name={title} special={special} size={artSize} />}
    // Built-in lists have no cover: they sit on their cover's colours, as on the phone.
    backdrop={collectionBackdrop({ special })}
    title={title}
    facts={facts}
    count={tracks.length ? songCount(tracks, undefined, complete) : null}
    buttons={tracks.length > 0 && <ListButtons title={title} songs playable={playable} play={shuffle => play(shuffle)} enqueue={enqueue}
      busy={playAll.busy === 'play' || playAll.busy === 'shuffle' ? playAll.busy : null} />}
    description={playAll.failed ? playAllFailure : null}
    tracks={tracks}
    onPlay={onPlay}
    onEndReached={loadMore}
    loadingMore={loadingMore}
    empty={<ListEmptyMessage {...empty} />}
  />;
}

function LikedPage() {
  const liked = useLikedTracks();
  const playAll = usePlayAll({ list: liked, fetchPage: likedPage, tracksOf: items => [...items] });
  if (!liked.data) return <QueryPageState query={liked} what="your liked songs" />;
  return <PagedListPage title="Liked Songs" special="liked" facts="Playlist" tracks={liked.items} complete={!liked.hasNextPage}
    playAll={playAll} context={likedContext} loadMore={liked.loadMore} loadingMore={liked.isFetchingNextPage}
    empty={emptyLiked('tv')} />;
}

function HistoryPage() {
  const history = useHistory();
  const playAll = usePlayAll({ list: history, fetchPage: historyPage, tracksOf: historyTracks, history: true });
  const tracks = useMemo(() => historyTracks(history.items), [history.items]);
  if (!history.data) return <QueryPageState query={history} what="your history" />;
  return <PagedListPage title="Recently Played" special="recent" facts="Listening history" tracks={tracks} complete={!history.hasNextPage}
    playAll={playAll} context={historyContext} loadMore={history.loadMore} loadingMore={history.isFetchingNextPage}
    empty={emptyHistory} />;
}

/**
 * One of the user's playlists, someone's public one, or one shared with you to work on. Its
 * owner and collaborators with edit rights remove songs from their menus; More queues it, and
 * for its owner deletes it.
 */
function UserPlaylistPage({ id }: { id: string }) {
  const { state } = useAccount();
  const capabilities = useCapabilities();
  const router = useRouter();
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const playlist = usePlaylist(id);
  const actions = usePlaybackActions();
  const { canPlay } = useAvailability();
  const { offline } = useRealtime();
  const edits = usePlaylistActions();
  const failure = usePlaylistFailure(id);
  // Deleted on another device: the server's 404 wins over the copy loaded before it.
  const data = isNotFound(playlist.error) ? undefined : playlist.data;
  const items = data?.items;
  const tracks = useMemo(() => items?.map(item => item.track) ?? [], [items]);
  const keys = useMemo(() => items?.map(item => item.itemId), [items]);
  const viewer = state.status === 'signedIn' ? state.user.id : null;
  const mine = capabilities.playlists && Boolean(data) && data!.ownerId === viewer && !offline;
  // The owner, or a collaborator with edit rights, removes songs from their menus, as on the phone.
  const editsItems = capabilities.playlists && Boolean(data) && playlistEditsItems(data!, { viewer, loaded: true, offline });
  const addedBy = useMemo(() => capabilities.playlistCollaborators && data ? addedByNames(data) : undefined, [capabilities.playlistCollaborators, data]);
  const context = useMemo((): PlaybackContext => ({ type: 'playlist', id, title: data?.name ?? '' }), [data?.name, id]);
  const play = useCallback((shuffle: boolean, start?: number) => actions.playTracks(tracks, { start, shuffle, context }), [actions, context, tracks]);
  const onPlay = useCallback((index: number) => play(false, index), [play]);
  const rowMenu = useCallback((index: number) => (editsItems && keys?.[index] ? { playlist: { id, itemId: keys[index]! } } : undefined), [editsItems, id, keys]);

  if (!data) {
    if (isNotFound(playlist.error)) return <PageState title="Couldn’t load this playlist" message="This playlist was deleted." />;
    return <QueryPageState query={playlist} what="this playlist" />;
  }
  const playable = tracks.some(canPlay);
  const remove = () => Alert.alert(`Delete “${data.name}”?`, 'This can’t be undone.', [
    { text: 'Cancel', style: 'cancel' },
    // The page waits for the server, so a refusal is told here, on the playlist still there.
    { text: 'Delete playlist', style: 'destructive', onPress: () => void edits.remove(data.id).then(() => { if (mounted.current && edits.isCurrentSession() && router.canGoBack()) router.back(); }, () => undefined) },
  ]);
  // The ⋯ menu, as the phone's: queue the playlist (`playActions`), and for its owner delete it.
  const enqueue = (placement: 'next' | 'last') => {
    if (actions.enqueue(tracks, placement)) reportQueued(data.name, placement);
  };
  const more = mine ? [{ title: 'Delete playlist', icon: 'trash', destructive: true, onPress: remove }] : [];

  return <TrackListPage
    art={<CollectionArt artworks={data.artworks} name={data.name} size={artSize} />}
    backdrop={collectionBackdrop({ artworks: data.artworks, special: 'playlist' })}
    title={data.name}
    credit={state.status === 'signedIn' && data.ownerId === state.user.id ? undefined : data.ownerName}
    facts={playlistInfoLabel(data, { collaborative: capabilities.playlistCollaborators })}
    count={tracks.length ? songCount(tracks, data.durationMs) : null}
    buttons={tracks.length > 0 || more.length > 0
      ? <ListButtons title={data.name} songs={tracks.length > 0} playable={playable} play={shuffle => play(shuffle)} enqueue={enqueue} more={more} /> : undefined}
    description={failure ?? data.description}
    tracks={tracks}
    keys={keys}
    addedBy={addedBy}
    rowMenu={rowMenu}
    onPlay={onPlay}
    empty={<ListEmptyMessage {...emptyPlaylist('other')} />}
  />;
}
