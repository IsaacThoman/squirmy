import { planChanges } from '@squirmy/client-core';
import { queryKeys, type ShareExpiry, type TrackSummary } from '@squirmy/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigationContainerRef, useRouter } from 'expo-router';
import { useCallback, useMemo, useRef } from 'react';
import { useServerUrl, useSharingEnabled, useSignedInApi, useWantlistEnabled } from '../account/AccountProvider';
import { closeSheet } from '../closeSheet';
import { useLibraryActions, useLiked, useLikeFailure, usePlaylistActions, useTrackStore, useWanted, useWantFailure } from '../data/library';
import { useRatingsEnabled } from '../data/queries';
import { applyChanges } from '../data/changes';
import { useRealtime } from '../data/realtime';
import { useCanPlay, useDownloadManager, useTrackDownload, useViewer } from '../downloads/DownloadsProvider';
import { songsId, type TrackDownload } from '../downloads/model';
import { useCurrentTrackState, usePlaybackActions } from '../playback';
import { usePlayerTransition } from '../player/transition';
import { useQueueEdits } from '../player/useQueueEdits';
import { playbackStatus } from '../player/usePlaybackStatus';
import { useCapabilities } from './capabilities';
import { pageHref } from './links';
import { tabIn } from './tabs';
import { reportQueued } from './queued';
import { shareLink } from './shareLink';
import { trackActions, type TrackAction, type TrackActionOptions } from './trackActionList';

export { continueAction, trackActionKey, trackActions, type TrackAction, type TrackActionId, type TrackActionOptions, type TrackActionState } from './trackActionList';

/**
 * Rates a song 1 to 5 stars, or takes its rating away with 0. It shows at once in every cached
 * answer that has the song (the patch the server then sends this user's other devices); a
 * refusal puts the old rating back and the player's status line says so, as the menu has closed.
 */
export function useSetRating() {
  const api = useSignedInApi();
  const capabilities = useCapabilities();
  const queryClient = useQueryClient();
  const tracks = useTrackStore();
  const { emitExternalInvalidation } = useRealtime();
  const sequence = useRef(new Map<string, number>());
  return useCallback((track: TrackSummary, stars: number) => {
    if (!api || !capabilities.ratings) return;
    const token = (sequence.current.get(track.id) ?? 0) + 1;
    sequence.current.set(track.id, token);
    const linked = api.external?.ratingFavorites;
    const patch = (rating: number | null, liked: boolean) => {
      const plan = planChanges([{ kind: 'patch', entity: 'track', id: track.id, fields: linked ? { rating, liked } : { rating } }]);
      tracks.patch(plan.patches);
      applyChanges(queryClient, plan, { own: true });
    };
    patch(stars || null, stars >= 4);
    api.userdata.rate('track', track.id, stars).then(() => {
      if (!linked || sequence.current.get(track.id) !== token) return;
      const keys = [queryKeys.likes(), queryKeys.home(), queryKeys.library()];
      for (const queryKey of keys) void queryClient.invalidateQueries({ queryKey });
      emitExternalInvalidation([queryKeys.likes()], { trackId: track.id, liked: stars >= 4 });
    }, () => {
      if (sequence.current.get(track.id) !== token) return;
      patch(track.rating ?? null, track.liked);
      playbackStatus.report({ message: `Couldn’t rate “${track.title}”` });
    });
  }, [api, capabilities.ratings, emitExternalInvalidation, queryClient, tracks]);
}

/** Whether the track was downloaded on its own, as opposed to with an album or playlist. */
export function useDownloadedOnItsOwn(trackId: string | undefined, download: TrackDownload | undefined) {
  const manager = useDownloadManager();
  return Boolean(download && trackId && manager?.collectionRow(songsId)?.trackIds.includes(trackId));
}

/**
 * Carries out a track's action. Reads only contexts, so a row can hold one without
 * re-rendering as playback, playlists or navigation change; what an action needs is
 * looked up when it runs. Opening a page closes Now Playing first; from inside a sheet
 * the sheet closes too, and another sheet takes its place.
 */
export function useTrackActionRunner(inSheet = false) {
  const router = useRouter();
  const navigation = useNavigationContainerRef();
  const { close } = usePlayerTransition();
  const api = useSignedInApi();
  const capabilities = useCapabilities();
  const actions = usePlaybackActions();
  const { setLiked, setWanted, setArtistBlocked, setTrackBlocked } = useLibraryActions();
  const manager = useDownloadManager();
  const serverUrl = useServerUrl();
  const setRating = useSetRating();
  const live = useRef({ api, capabilities, actions, setLiked, setWanted, setArtistBlocked, setTrackBlocked, manager, close, serverUrl, setRating });
  live.current = { api, capabilities, actions, setLiked, setWanted, setArtistBlocked, setTrackBlocked, manager, close, serverUrl, setRating };

  const perform = useCallback((track: TrackSummary, action: TrackAction, { playlist }: TrackActionOptions = {}) => {
    const { api, capabilities, actions, setLiked, setWanted, setArtistBlocked, setTrackBlocked, manager, serverUrl, setRating } = live.current;
    switch (action.id) {
      case 'play': return actions.playNow(track);
      case 'resume': return actions.play();
      case 'next':
      case 'last':
        if (actions.enqueue([track], action.id)) {
          // The queue isn't on screen: the player's status line, a tap and VoiceOver say it worked.
          return reportQueued(track.title, action.id);
        }
        return undefined;
      case 'like': return setLiked('track', track.id, true, track.title);
      case 'unlike': return setLiked('track', track.id, false, track.title);
      case 'download': return capabilities.canDownload ? void manager?.addTrack(track) : undefined;
      case 'retryDownload': return capabilities.canDownload ? void manager?.retry() : undefined;
      case 'removeDownload': return void manager?.removeTrack(track.id);
      case 'rate': return capabilities.ratings ? setRating(track, action.rating ?? 0) : undefined;
      case 'share': return api && capabilities.sharing ? shareLink(api, serverUrl, { kind: 'track', id: track.id, albumId: track.album?.id ?? null, title: track.title, by: track.artistCredit, artwork: track.album?.artwork }, action.expiresIn) : undefined;
      case 'want': return capabilities.wantlist ? setWanted('track', track.id, true, track.title) : undefined;
      case 'unwant': return capabilities.wantlist ? setWanted('track', track.id, false, track.title) : undefined;
      case 'blockTrack': return capabilities.blocks ? void setTrackBlocked(track.id, true, track.title) : undefined;
      case 'unblockTrack': return capabilities.blocks ? void setTrackBlocked(track.id, false, track.title) : undefined;
      case 'blockArtist':
        return capabilities.blocks && action.artistRef ? void setArtistBlocked(action.artistRef.id, true, action.artistRef.name) : undefined;
      case 'unblockArtist':
        return capabilities.blocks && action.artistRef ? void setArtistBlocked(action.artistRef.id, false, action.artistRef.name) : undefined;
      case 'remove': return playlist?.onRemove?.(playlist.itemId);
      default: return undefined;
    }
  }, []);

  const open = useCallback((action: TrackAction) => {
    const href = action.href ?? (action.page && pageHref(tabIn(navigation.getRootState()), action.page.page, action.page.id));
    if (!href) {
      if (inSheet) closeSheet(router);
      return;
    }
    if (action.sheet) {
      if (inSheet) router.replace(href);
      else router.push(href);
      return;
    }
    if (inSheet) closeSheet(router);
    live.current.close();
    router.navigate(href);
  }, [inSheet, navigation, router]);

  return useMemo(() => ({
    /** The action's command, such as queueing or liking the track. */
    perform,
    /** The page or sheet the action leads to, if any. */
    open,
    run: (track: TrackSummary, action: TrackAction, options?: TrackActionOptions) => {
      perform(track, action, options);
      open(action);
    },
  }), [open, perform]);
}

/**
 * What can be done with `track`, each action with its command bound as `run`. For a
 * single menu or sheet; rows build theirs with `trackActions` from what they already read.
 */
export function useTrackActions(track: TrackSummary | undefined, options: TrackActionOptions = {}): TrackAction[] {
  const liked = useLiked('track', track?.id, track?.liked);
  const { offline } = useRealtime();
  const playable = useCanPlay(track);
  const viewer = useViewer();
  const download = useTrackDownload(track?.id);
  const onItsOwn = useDownloadedOnItsOwn(track?.id, download);
  const current = useCurrentTrackState(track?.id);
  const capabilities = useCapabilities();
  const wantlist = useWantlistEnabled() && capabilities.wantlist;
  const sharing = useSharingEnabled() && capabilities.sharing;
  const ratings = useRatingsEnabled() && capabilities.ratings;
  const wanted = useWanted(track?.id);
  const likeFailure = useLikeFailure('track', track?.id);
  const wantFailure = useWantFailure(track?.id);
  const playlists = usePlaylistActions();
  const edits = useQueueEdits();
  const { perform } = useTrackActionRunner();
  if (!track) return [];
  const playlist = options.playlist && {
    ...options.playlist,
    onRemove: options.playlist.onRemove ?? ((itemId: string) => playlists.removeItem(options.playlist!.id, itemId)),
  };
  // The page the song is shown on is not offered again: no Go to artist, nor Block artist, on that artist's own page.
  return trackActions(track, {
    liked, likeFailure, playable, offline, current, download, onItsOwn, wantlist, wanted, wantFailure, viewer, sharing, ratings,
    canDownload: capabilities.canDownload, blocks: capabilities.blocks, similarSongs: capabilities.similarTrack, playlists: capabilities.playlists,
  },
    { playlist, album: options.album, artist: options.artist, continueHere: options.continueHere })
    .filter(action => {
      if ((action.id === 'play' || action.id === 'resume') && !edits.control) return false;
      if ((action.id === 'next' || action.id === 'last') && !edits.enqueue) return false;
      return true;
    })
    .map(function bind(action): TrackAction {
      return {
        ...action,
        run: (expiresIn?: ShareExpiry) => perform(track, expiresIn === undefined ? action : { ...action, expiresIn }, { playlist }),
        children: action.children?.map(bind),
      };
    });
}

/** Carries out an action from `useTrackActions`: its command, then the page or sheet it leads to. */
export function useRunTrackAction(inSheet: boolean) {
  const { open } = useTrackActionRunner(inSheet);
  return (action: TrackAction) => {
    action.run?.();
    open(action);
  };
}
