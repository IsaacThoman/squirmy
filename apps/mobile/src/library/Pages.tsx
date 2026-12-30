import type {
  AlbumDetail, ArtistDetail, Artwork, HistoryItem, HomeResponse, HomeSection, LibraryItem, MixDetail, MixDiscoverResponse, MixSeed, MixSummary,
  MostPlayedWindow, Page, PlaybackContext, SearchResponse, SearchResults, TrackSummary, VersionPickRequest,
} from '@squirmy/contracts';
import { LIKED_SONGS_ID, queryKeys } from '@squirmy/contracts/runtime';
import { useQuery, useQueryClient, type InfiniteData, type QueryClient } from '@tanstack/react-query';
import {
  albumFormat, albumNeedsPreparing, albumNote, albumPresentation, ARTIST_BLOCKED_LABEL, artistSongEmpty, artistSongKinds, artistSongTitles, type ArtistSongKind, canFetch, headingTitle, isArtistBlocked, isPlayable, mixTitle, mostPlayedEmptyDescription, mostPlayedWindowLabel, mostPlayedWindows, releaseSubtitle, songCountLabel,
} from '@squirmy/client-core';
import * as WebBrowser from 'expo-web-browser';
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Platform, Share, useWindowDimensions } from 'react-native';
import { useAccount, useServerUrl, useSignedInApi, useWantlistEnabled, type Api } from '../account/AccountProvider';
import { awaitsTrackList } from '../data/albums';
import { fallbackTint } from '../data/color';
import { isNotFound } from '../data/errors';
import { handedOff, handOff } from '../data/handoff';
import { useLibraryActions, useLiked, useLikeFailure, usePlaylistActions, usePlaylistFailure, useWanted, useWantFailure } from '../data/library';
import { useLibraryStore } from '../library-store/hooks';
import { isArtistSectionKey, releaseGroups, type ReleaseGroup } from '../data/artists';
import { useAlbum, useArtist, useArtistReleases, useArtistSongs, useGenreAlbums, useGenreCovers, useGenreRecommendations, useGenres, useHistory, useHome, useLikedTracks, useMix, usePagePrefetch, usePlaylist, usePresetMix, useSimilarMix, useUpdateSettings, useUserSettings } from '../data/queries';
import type { BrowseProps } from '../Library';
import { useRealtime } from '../data/realtime';
import { useHideTabBarWhile, useTabBarHidden } from '../tabBarHidden';
import { TabWindowInsets } from '../tabChrome';
import { useShareChoices, useShareItem, type ShareLinkTarget } from './shareLink';
import { useAnyPlayable, useAvailabilityFlags, useDownloadActions, useDownloadedAlbum, useDownloadedLikes, useDownloadedPlaylist } from '../downloads/DownloadsProvider';
import { albumCollectionId, likedId as likedDownloadId, playlistCollectionId } from '../downloads/model';
import { useCollectionPlayback, usePlaybackActions } from '../playback';
import { atmosCapable } from '../audioFormats';
import { supportedCodecs } from '../player/engine';
import { type AlbumNavProps, type AlbumPlaybackProps } from './AlbumButtons';
import type { InfoMenu } from './InfoMenuButton';
import { useDownloadControl } from './DownloadControl';
import { playAllFailure, wantFailureLabel, wantFailure as wantFailureMessage } from './failures';
import { heartButton } from './heart';
import { albumCollection, albumTypeLabels, artistCollection, collectionBackdrop, CollectionRail, FailureLine, likedCollection, mixCollection, playlistCollection, QueryState, recentCollection, tapFeedback, type Collection } from './shared';
import { announce, useBriefFailures } from '../inlineFeedback';
import { albumPlaylistSheet } from './collectionActions';
import { useStartGuard } from './pending';
import { useAlbumFormats } from './useAcquireFormats';
import { useVersionPick } from './useVersionPick';
import { versionFailure, versionsButton } from './versions';
import { albumActions, albumMixAvailable, playActions } from './albumActions';
import { playButtons, type PlayButtonsState } from './playButtons';
import { artistMenu } from './artistMenu';
import { useCapabilities } from './capabilities';
import { similarSongsId, similarSongsSeed } from './similarSongs';
import { reportQueued } from './queued';
import { uniqueTracks } from './loadAll';
import { artistFacts, releaseSummary } from './artistFacts';
import { releasesId, songsId, splitId } from './pageIds';
import { albumFooter, discHeading } from './pageText';
import { releaseTile } from './releaseTile';
import { addedByNames, playlistEditsItems, playlistInfoLabel } from './playlistPage';
import { songCount, songCountSentence } from './songCount';
import { useOfflineView } from './useOfflineView';
import { useOverdue } from './useOverdue';
import { emptyCustomMix, emptyHistory, emptyLiked, emptyHomeSongs, emptyMix, emptyPlaylist, emptyTopSongs } from './listEmpty';
import { mixInfo, mixMeta, updatedLabel } from './customMix';
import { mixActions, runChoice } from './mixActions';
import { useMixCommands } from './useMixCommands';
import { useMenuSheet } from '../MenuSheet';
import { TitleMenu, type RowAction } from './BrowseControls';
import { SongList } from './SongList';
import { shortListSeparatorEnd, type SongPageRail, type SongPageSection } from './SongListPage';
import { usePlayAll } from './usePlayAll';
import { PlaylistReorder } from './reorder';
import { SkeletonRows, skeletonRowHeight } from './SkeletonRows';
import { firstScreenRows } from './firstScreen';
import { useTransitionSettled } from './useSettled';
import { AlbumFooter, AlbumTracksBox, BlockedArtistBanner, CollectionGridPage, DetailPage, DiscHeading, ExpandableText, LookingUp, NextPageFooter, PageEmptyState, PageFallback, PageSection, PlaceholderRows, ReadMoreLink, SimilarSongs, TrackSection } from './PageChrome';
import { showAlert } from '../dialog';
import type { WatchTarget } from '../watch/model';
import { useWatchActions } from '../watch/useWatchActions';

/** iPhone and iPad, whose pages differ from Android's in places: a list's count goes under its songs, as Apple Music's does. */
const onIos = Platform.OS === 'ios' && !Platform.isTV;

/** Room between an album's header and its first song. */
const albumSongsGap = 22;

export type PageProps = BrowseProps & { id: string; onBack: () => void };

/** Tiles in a discography rail before "See all"; the rest open on a page of their own. */
const railLimit = 20;
/** Songs in a page's song section before "See all". */
const songLimit = 5;
/** Rows standing in for a playlist's or album's songs when its tile did not say how many. */
const placeholderRows = 8;

/** Placeholder rows the first screen of a page can show, so the rows a push draws reach past the bottom edge. */
function useFirstScreenRows(): number {
  return firstScreenRows(useWindowDimensions().height, skeletonRowHeight);
}

/** Share for an album or playlist page: a public link where the server allows it, else its name. */
function useShare() {
  const shareItem = useShareItem();
  return (target: ShareLinkTarget, text: string) => {
    tapFeedback();
    shareItem(target, text);
  };
}

/** Play and Shuffle for a page's collection (`playButtons`). `within`: as client-core's `collectionPlayback`. */
function usePlayButtons(context: PlaybackContext | null, within?: readonly TrackSummary[]) {
  const actions = usePlaybackActions();
  const playback = useCollectionPlayback(context, within);
  return (state: Omit<PlayButtonsState, 'playback'>, play: (shuffle: boolean) => void) => playButtons({ ...state, playback }, {
    play,
    resume: () => { tapFeedback(); actions.play(); },
    pause: () => { tapFeedback(); actions.pause(); },
  });
}

export function AlbumScreen({ id, onBack, onOpen, onTrackMenu, link, bottomInset = 155 }: PageProps) {
  const { query: album, checkAgain } = useAlbum(id);
  const kept = useDownloadedAlbum(id);
  // A download kept on the phone has the songs, which the tile's summary does not.
  const data = album.isPlaceholderData ? kept ?? album.data : album.data ?? kept;
  const wanted = useWanted(id, data?.wanted);
  const actions = usePlaybackActions();
  const { offline, viewer } = useAvailabilityFlags();
  const capabilities = useCapabilities();
  const settings = useUserSettings();
  const formats = useAlbumFormats(capabilities.formatPicker && !offline && !album.isPlaceholderData ? album.data : undefined, viewer);
  const pickVersion = useVersionPick();
  const versionPicks = useStartGuard();
  // A pick the server refused says so on the Versions button and under the buttons for a few
  // seconds, as a radio that didn't start does; the menu opens again to try again.
  const versionFailures = useBriefFailures<true>();
  const download = useDownloadActions();
  const liked = useLiked('album', id, data?.liked);
  const likeFailure = useLikeFailure('album', id);
  const wantFailure = useWantFailure(id);
  const { setLiked, setWanted } = useLibraryActions();
  const wantlist = useWantlistEnabled() && capabilities.wantlist;
  const shareAlbum = useShare();
  const shareChoices = useShareChoices();
  const discs = data?.discs;
  const tracks = useMemo(() => discs?.flatMap(disc => disc.tracks) ?? [], [discs]);
  const serverDiscs = album.data?.discs;
  const serverTracks = useMemo(
    () => (serverDiscs ? (serverDiscs === discs ? tracks : serverDiscs.flatMap(disc => disc.tracks)) : undefined),
    [discs, serverDiscs, tracks],
  );
  const control = useDownloadControl(albumCollectionId(id), data?.title ?? '',
    serverTracks, () => download.album(album.data!));
  const [checking, setChecking] = useState(false);
  // The server is still looking up the songs; before its first answer the page has only the tile's summary.
  const lookingUp = !album.isPlaceholderData && awaitsTrackList(album.data);
  const awaiting = album.isPlaceholderData || lookingUp;
  // After a minute of looking the page says the songs are late, and offers to check again.
  const overdue = useOverdue(lookingUp, id);
  const firstScreen = useFirstScreenRows();
  const local = useOfflineView(tracks, data?.trackCount, id);
  // Songs like the album, under its own: the album's Similar songs mix, made by the server at most
  // once a day. Asked for at once (a tile asks as a finger lands), so it is in by the time it shows.
  const similar = useSimilarMix({ type: 'album', id }, {
    enabled: Boolean(capabilities.similarAlbum && album.data && !album.isPlaceholderData && !offline && albumMixAvailable(album.data, viewer)),
  });
  const allVersions = data?.versions;
  const shownId = data?.id;
  const versionsShown = useMemo(() => allVersions?.filter(other => other.id !== shownId) ?? [], [allVersions, shownId]);
  const moreBy = data?.moreBy;
  // Cover rails under the songs: drawn as native UIKit cells on iOS (`SongListPage`), so every
  // album shows them with its songs without waiting for the push to settle.
  const rails = useMemo<SongPageRail[]>(() => {
    const list: SongPageRail[] = [];
    if (versionsShown.length > 0) {
      list.push({
        id: 'versions',
        // iOS sets section titles in title case, as its More by and Similar Songs are.
        title: Platform.OS === 'ios' ? 'Other Versions' : 'Other versions',
        items: versionsShown.map(other => albumCollection(other, link, releaseSubtitle(other))),
      });
    }
    if (moreBy && moreBy.albums.length > 0) {
      list.push({
        id: 'more-by',
        title: `More by ${moreBy.artist.name}`,
        items: moreBy.albums.map(other => albumCollection(other, link, releaseSubtitle(other))),
        onSeeAll: () => { tapFeedback(); onOpen(link('artist', moreBy.artist.id)); },
      });
    }
    return list;
  }, [link, moreBy, onOpen, versionsShown]);
  const playable = useAnyPlayable(tracks);
  // Kept on the watch from the server, so only once there is something on it to play.
  const watchActions = useWatchActions(capabilities.watch && data && playable && !album.isPlaceholderData ? { kind: 'album', id: data.id, title: data.title } : null);
  const albumId = data?.id;
  const albumTitle = data?.title ?? '';
  const albumArtistCredit = data?.artistCredit ?? '';
  const albumContext = useMemo<PlaybackContext>(
    () => ({ type: 'album', id: albumId ?? id, title: albumTitle }),
    [albumId, albumTitle, id],
  );
  // Automatic follows the account's format order, without Dolby Atmos where this device can't decode it.
  const formatOrder = { audioFormats: settings.data?.audioFormats, atmosCapable: atmosCapable(supportedCodecs()) };
  const prepare = Boolean(data) && !offline && !album.isPlaceholderData && albumNeedsPreparing(data!, viewer, formatOrder);
  const play = (shuffle?: boolean, start?: number) => {
    tapFeedback();
    actions.playTracks(tracks, { start, shuffle, context: albumContext, prepare });
  };
  const headerPlay = usePlayButtons(albumContext);
  const albumHandlers = useRef({ play, continueFrom: actions.continueFrom, tracks, context: albumContext, onTrackMenu });
  albumHandlers.current = { play, continueFrom: actions.continueFrom, tracks, context: albumContext, onTrackMenu };
  const sections = useMemo(
    () => (discs && albumId ? albumSections(discs, { id: albumId, artistCredit: albumArtistCredit }, {
      context: albumContext,
      only: local.only,
      onPlay: start => albumHandlers.current.play(undefined, start),
      onContinue: start => albumHandlers.current.continueFrom(albumHandlers.current.tracks, start, albumHandlers.current.context),
      onTrackMenu: track => albumHandlers.current.onTrackMenu(track),
    }) : []),
    [albumArtistCredit, albumContext, albumId, discs, local.only],
  );
  if (!data) return <PageFallback query={album} what="this album" onBack={onBack} />;
  const checkNow = async () => {
    tapFeedback();
    setChecking(true);
    try {
      await checkAgain();
    } finally {
      setChecking(false);
    }
  };
  // The wantlist is for music this viewer can't play; for someone who may fetch music nothing is.
  const unavailable = !awaiting && !playable;
  // Added and removed alike, worded as on web. A refused change was set back; for a few seconds
  // the button says so, and a tap sends it again.
  const wantButton = offline || !wantlist || !unavailable ? [] : [{
    ...wantFailure === undefined
      ? { label: wanted ? 'Remove from wantlist' : 'Add to wantlist', symbol: wanted ? 'star.fill' : 'star' }
      : { label: wantFailureLabel(wantFailure), symbol: 'exclamationmark.circle', failed: true, spoken: wantFailureMessage(wantFailure, data.title) },
    onPress: () => {
      tapFeedback();
      setWanted('album', data.id, !wanted, data.title);
    } }];
  // Play and Shuffle, or the wantlist for an album nothing of which plays.
  const buttons: AlbumPlaybackProps['actions'] = [
    ...headerPlay({ plays: playable, awaiting: awaiting && albumPresentation(data, viewer) === 'normal' }, play),
    ...wantButton,
  ];

  const artistLinks = data.artists.map(artist => ({ name: artist.name, open: () => { tapFeedback(); onOpen(link('artist', artist.id)); } }));
  // The ⋯ menu, as on web: what the buttons do, then the queue, a playlist, the library, the
  // artists, and Share. The placeholder does not know the songs or whether it is saved.
  const menu = albumActions({
    plays: playable, offline, songsKnown: !album.isPlaceholderData && tracks.length > 0, artists: data.artists, share: capabilities.sharing,
    saved: album.isPlaceholderData ? undefined : { liked, failed: likeFailure !== undefined },
    want: wantButton.length ? { wanted, failed: wantFailure !== undefined } : undefined,
  }, {
    play: shuffle => play(shuffle),
    enqueue: placement => {
      if (actions.enqueue(tracks, placement)) reportQueued(data.title, placement);
    },
    openSimilar: capabilities.similarAlbum && albumMixAvailable(data, viewer) ? () => onOpen(link('songs', similarSongsId('album', data.id))) : undefined,
    addToPlaylist: capabilities.playlists ? () => onOpen(albumPlaylistSheet(data.id)) : undefined,
    setSaved: saved => setLiked('album', data.id, saved, data.title),
    setWanted: want => setWanted('album', data.id, want, data.title),
    goToArtist: index => onOpen(link('artist', data.artists[index]!.id)),
    share: capabilities.sharing ? () => shareAlbum({ kind: 'album', id: data.id, title: data.title, by: data.artistCredit, artwork: data.artwork }, `${data.title} · ${data.artistCredit}`) : undefined,
    // iOS: how long the link works is a submenu of Share, then the share sheet.
    shareChoices: capabilities.sharing ? shareChoices({ kind: 'album', id: data.id, title: data.title, by: data.artistCredit, artwork: data.artwork }) : undefined,
  }).concat(watchActions);
  // Which format plays by default, for every song of the album: Audio Format in the ⋯ (a submenu
  // on iOS, a sheet of choices on Android). Picking one updates the album page and plays (and
  // fetches on demand) tracks in that format.
  const versionFailed = versionFailures.failures.has('version');
  const chooseVersion = (pick: VersionPickRequest | null) => {
    tapFeedback();
    versionFailures.drop('version');
    versionPicks.run('version', () => pickVersion('album', data.id, pick).catch(() => {
      versionFailures.fail('version', true);
      announce(versionFailure(data.title));
    }));
  };
  // Only from the server's answer, never from a download kept offline: formats belong to the server.
  const versions = capabilities.formatPicker && album.data && !album.isPlaceholderData && !offline
    ? versionsButton(album.data, { busy: versionPicks.pending('version'), failed: versionFailed }, chooseVersion, {
        viewer,
        formats: formats.data?.items,
        formatsError: formats.isError,
        onRetryFormats: () => { void formats.refetch(); },
        ...formatOrder,
      })
    : false;

  const format = !capabilities.formatPicker || album.isPlaceholderData ? null : albumFormat(data, formatOrder);
  const note = albumNote(data, viewer);
  const footerMeta = albumFooter(data);
  // iOS says the count and length under the songs, as a record's back does (`role: 'count'` keeps it out of the header).
  const footerCount = tracks.length > 0 ? local.summary ?? (onIos ? songCountSentence(tracks.length, data.durationMs) : songCount(tracks, data.durationMs)) : null;
  const hasFooter = Boolean(footerMeta.date || footerMeta.label || data.description || (onIos && footerCount));
  return <DetailPage item={albumCollection(data, link)} tint={data.artwork?.color ?? fallbackTint} backdrop={data.artwork} title={data.title}
    artist={data.artistCredit} artistLinks={artistLinks} explicit={onIos && tracks.some(track => track.explicit)}
    // "Album" goes without saying on an album's page; a single, an EP or a live record says what it is.
    info={[data.type !== 'album' && albumTypeLabels[data.type], data.genres[0], data.year].filter(Boolean).join(' · ')}
    details={[
      // The format in plain words like the facts above it (the pill is Now Playing's), read by its spoken name.
      format && { text: format.label, spoken: format.accessibilityLabel, role: 'fact' },
      note ? { text: note } : null,
      local.detail,
      tracks.length > 0 && { text: local.summary ?? songCount(tracks, data.durationMs), role: 'count' },
    ]}
    buttons={buttons} download={control.line} status={versionFailed && <FailureLine message={versionFailure(data.title)} />}
    nav={[
      // The heart saves the album to the library. The placeholder does not know whether it is saved.
      !album.isPlaceholderData && { id: 'heart', ...heartButton(liked, data.title, likeFailure),
        onPress: () => { tapFeedback(); setLiked('album', data.id, !liked, data.title); } },
      control.nav,
      // Audio Format goes into the ⋯ on every platform (`role: 'versions'`, `headerActions.ts`).
      versions,
      { icon: 'ellipsis', label: `More options for ${data.title}`, menu },
    ]}
    onBack={onBack} onOpen={onOpen} bottomInset={bottomInset}
    // The songs first, as on web; then what the record's back says, description, native rails and Similar songs.
    songs={{
      sections,
      gap: albumSongsGap,
      footer: hasFooter ? <>
        <AlbumFooter album={data} count={footerCount} />
        {data.description ? <ExpandableText text={data.description} lines={6} /> : null}
      </> : false,
      rails,
      after: similar.data ? <SimilarSongs mix={similar.data} albumId={data.id} onOpen={() => onOpen(link('songs', similarSongsId('album', data.id)))}
        onTrackMenu={onTrackMenu} /> : false,
    }}>
    {!tracks.length && <AlbumTracksBox>
      {/* Opened from a tile, the page knows how many songs are coming: rows stand in for them. */}
      {album.isPlaceholderData ? <SkeletonRows numbered count={Math.min(data.trackCount || placeholderRows, firstScreen)} />
        : awaiting && !overdue ? <LookingUp />
          : overdue ? <PageEmptyState icon="music.note" title="Still looking for the songs"
            description="This is taking longer than usual. They will show up here when they arrive."
            action={{ title: 'Check again', onPress: () => void checkNow(), busy: checking }} />
            : <PageEmptyState icon="music.note" title="No songs listed" description="The server doesn’t know this album’s songs yet."
              action={offline ? undefined : { title: 'Check again', onPress: () => void checkNow(), busy: checking }} />}
    </AlbumTracksBox>}
  </DetailPage>;
}

/**
 * An album's songs as a page's sections: one per disc, each under its heading when there is more
 * than one, as each disc's numbering starts again at 1. `onPlay` and `onContinue` take the index
 * in the whole album.
 */
function albumSections(discs: readonly AlbumDetail['discs'][number][], album: { id: string; artistCredit: string }, { context, only, onPlay, onContinue, onTrackMenu }: {
  context: PlaybackContext;
  only?: ReadonlySet<TrackSummary>;
  onPlay: (start: number) => void; onContinue: (start: number) => void; onTrackMenu: (track: TrackSummary) => void;
}): SongPageSection[] {
  const filled = discs.filter(disc => disc.tracks.length);
  let offset = 0;
  return filled.flatMap(disc => {
    const start = offset;
    offset += disc.tracks.length;
    if (only && !disc.tracks.some(track => only.has(track))) return [];
    return {
      id: String(disc.disc),
      heading: filled.length > 1 ? <DiscHeading title={discHeading(disc)} /> : undefined,
      // As the short list an album's songs were, Android's separators stop short of the row's end; iOS's run to it, as a list's do.
      ...Platform.OS === 'ios' ? {} : { separatorTrailing: shortListSeparatorEnd },
      songs: {
        tracks: disc.tracks, only, numbered: true, album, context, onTrackMenu,
        onPlay: index => onPlay(start + index), onContinue: index => onContinue(start + index),
      },
    };
  });
}

/** Liked Songs, listening history, or one of the user's playlists. */
export function PlaylistScreen(props: PageProps) {
  if (props.id === 'liked') return <LikedScreen {...props} />;
  if (props.id === 'recent') return <HistoryScreen {...props} />;
  return <UserPlaylistScreen {...props} />;
}

type PlayAll = ReturnType<typeof usePlayAll<unknown>>;
const likedPage = (api: Api, cursor: string, limit: number) => api.userdata.likes('track', { cursor, limit });
const historyPage = (api: Api, cursor: string, limit: number) => api.userdata.history({ cursor, limit });
/** Each song once, at its latest play: the page lists songs, not every play of them. */
const historyTracks = (items: readonly HistoryItem[]) => uniqueTracks(items.map(item => item.track));

function TrackListPage({ item, title, byline, info, infoMenu, tracks, complete = true, placeholder = false, placeholderCount, playAll, context, empty, loadMore, loadingMore, download, nav, watch, extraMenu, busy, status, meta, props }: {
  item: Collection;
  title: string;
  /** iOS: who the list is of or by, under its title, as an album's artist (a mix's artists, Top Songs' artist). */
  byline?: string;
  info: string;
  infoMenu?: InfoMenu;
  tracks: readonly TrackSummary[];
  /** Every page of the list is loaded, so its count and length are the whole list's. */
  complete?: boolean;
  /** Header came from the tile that opened this page; show skeleton rows instead of empty state until songs arrive. */
  placeholder?: boolean;
  placeholderCount?: number;
  /** Loads the rest of a list shown in part before playing it; without it, `tracks` is played as it is. */
  playAll?: PlayAll;
  context: PlaybackContext;
  empty: { title: string; description: string };
  loadMore: () => void;
  loadingMore: boolean;
  download?: ReturnType<typeof useDownloadControl>;
  nav?: readonly (AlbumNavProps | false)[];
  /** What the menu offers to keep on the Apple Watch, for a list the watch can download. */
  watch?: WatchTarget;
  /** The list's own entries in its ⋯ menu, after what plays it (a mix's Refresh, Edit and Delete). */
  extraMenu?: readonly RowAction[];
  /** What the ⋯ button waits for while one of those entries runs, said in place of its label. */
  busy?: string | null;
  /** Under the header, beside a failure to play the whole list. */
  status?: ReactNode;
  /** Facts after the song count on its line, such as when a custom mix was last made and when it refreshes. */
  meta?: readonly string[];
  props: PageProps;
}) {
  const actions = usePlaybackActions();
  const firstScreen = useFirstScreenRows();
  const playable = useAnyPlayable(tracks);
  const watchActions = useWatchActions(watch && playable ? watch : null);
  /** The whole list, loading the rest of it first when it is shown in part. */
  const withAll = (shuffle: boolean, start: number | undefined, run: (all: readonly TrackSummary[]) => void) => {
    if (playAll) playAll.run(start, shuffle, run);
    else run(tracks);
  };
  const play = (shuffle?: boolean, start?: number) => {
    tapFeedback();
    withAll(Boolean(shuffle), start, all => actions.playTracks(all, { start, shuffle, context }));
  };
  const headerPlay = usePlayButtons(context);
  const stableContext = useMemo(
    () => context,
    [context.type, context.id, context.title],
  );
  const trackListHandlers = useRef({ play, onTrackMenu: props.onTrackMenu, withAll, continueFrom: actions.continueFrom, context: stableContext });
  trackListHandlers.current = { play, onTrackMenu: props.onTrackMenu, withAll, continueFrom: actions.continueFrom, context: stableContext };
  const sections = useMemo<SongPageSection[]>(() => (tracks.length ? [{
    id: 'songs',
    songs: {
      tracks,
      artist: stableContext.type === 'artist' ? stableContext.id ?? undefined : undefined,
      context: stableContext,
      onPlay: start => trackListHandlers.current.play(undefined, start),
      onTrackMenu: track => trackListHandlers.current.onTrackMenu(track),
      onContinue: start => trackListHandlers.current.withAll(false, start, all => trackListHandlers.current.continueFrom(all, start, trackListHandlers.current.context)),
    },
  }] : []), [stableContext, tracks]);
  const totalDurationMs = useMemo(() => tracks.reduce((sum, track) => sum + track.durationMs, 0), [tracks]);
  // The ⋯ menu plays the whole list, as an album's does.
  const menu = [...playActions(playable, {
    play: shuffle => play(shuffle),
    enqueue: placement => {
      const add = (all: readonly TrackSummary[]) => {
        if (actions.enqueue(all, placement)) reportQueued(title, placement);
      };
      if (playAll) playAll.enqueue(actions.countsForQueue, add);
      else add(tracks);
    },
  }).concat(watchActions), ...extraMenu ?? []];
  const waiting = playAll?.busy ? `Loading ${title}` : busy;
  // Playing could load only part of the list: it says so under the header, for a few seconds.
  return <DetailPage item={item} tint={null} backdrop={collectionBackdrop(item)} title={title} artist={byline || undefined} info={info} infoMenu={infoMenu}
    details={onIos
      // iOS: the facts (when a mix was made, when it refreshes) in the header, the count under the songs.
      ? [Boolean(meta?.length) && { text: meta!.join(' · ') }, tracks.length > 0 && { text: songCount(tracks, undefined, complete), role: 'count' }]
      : [(tracks.length > 0 || Boolean(meta?.length)) && { text: [tracks.length > 0 && songCount(tracks, undefined, complete), ...meta ?? []].filter(Boolean).join(' · ') }]}
    buttons={headerPlay({ plays: playable, awaiting: placeholder, busy: playAll?.busy }, play)}
    nav={[
      ...nav ?? [],
      download?.nav ?? false,
      menu.length > 0 && { icon: 'ellipsis', label: waiting || `More options for ${title}`, busy: Boolean(waiting), menu },
    ]} download={download?.line} status={(playAll?.failed || status) && <>
      {playAll?.failed && <FailureLine message={playAllFailure} />}
      {status}
    </>}
    onBack={props.onBack} onEndReached={loadMore} bottomInset={props.bottomInset ?? 155}
    // Keep the song list mounted across placeholder-to-loaded transitions (matching AlbumScreen)
    // so iOS measures the header slot before rows appear instead of swapping scroll containers mid-load.
    songs={{
      sections,
      footer: tracks.length ? <NextPageFooter loading={loadingMore}
        count={onIos ? songCountSentence(tracks.length, totalDurationMs, complete) : null} /> : false,
    }}>
    {/* The header counts the songs, as an album's does. */}
    {tracks.length ? null
      : placeholder ? <PlaceholderRows><SkeletonRows count={Math.min(placeholderCount || placeholderRows, firstScreen)} /></PlaceholderRows>
      : <PageEmptyState icon={item.special === 'liked' ? 'heart' : 'clock.arrow.circlepath'} {...empty} />}
  </DetailPage>;
}

const likedWatch: WatchTarget = { kind: 'liked', id: LIKED_SONGS_ID, title: 'Liked Songs' };

function LikedScreen(props: PageProps) {
  const liked = useLikedTracks();
  const capabilities = useCapabilities();
  // The device's library holds every liked song: the page opens with the first of them and
  // takes the rest once its push has finished, so its list is laid out whole once, out of the
  // zoom's way, and doesn't grow (and lay out every row again) as it is scrolled.
  const settled = useTransitionSettled();
  const { showAll } = liked;
  useEffect(() => {
    if (settled) showAll?.();
  }, [settled, showAll]);
  const playAll = usePlayAll({ list: liked, fetchPage: likedPage, tracksOf: items => [...items] });
  const kept = useDownloadedLikes();
  const download = useDownloadActions();
  const tracks = liked.data ? liked.items : kept;
  const allLiked = liked.all ?? liked.items;
  const control = useDownloadControl(likedDownloadId, 'Liked Songs',
    allLiked, () => download.liked(allLiked));
  // Kept songs stand in when the list can't load; with none, the page says why and offers to try again.
  if (!tracks || (liked.isError && !liked.data && !tracks.length)) return <PageFallback query={liked} what="your liked songs" onBack={props.onBack} />;
  // The songs kept on this device stand in whole; the server's list is whole once its last page is in.
  return <TrackListPage item={likedCollection(props.link)} title="Liked Songs" info="Playlist" tracks={tracks} download={control}
    watch={capabilities.watch ? likedWatch : undefined}
    complete={!liked.data || !liked.hasNextPage}
    playAll={liked.data ? playAll : undefined}
    context={{ type: 'liked', id: null, title: 'Liked Songs' }} loadMore={liked.loadMore} loadingMore={liked.isFetchingNextPage}
    empty={emptyLiked('phone')} props={props} />;
}

function HistoryScreen(props: PageProps) {
  const history = useHistory();
  const playAll = usePlayAll({ list: history, fetchPage: historyPage, tracksOf: historyTracks, history: true });
  const tracks = useMemo(() => historyTracks(history.items), [history.items]);
  if (!history.data) return <PageFallback query={history} what="your history" onBack={props.onBack} />;
  return <TrackListPage item={recentCollection(props.link)} title="Recently Played" info="Listening history"
    tracks={tracks} complete={!history.hasNextPage} playAll={playAll} context={{ type: 'history', id: null, title: 'Recently Played' }}
    loadMore={history.loadMore} loadingMore={history.isFetchingNextPage}
    empty={emptyHistory} props={props} />;
}

function UserPlaylistScreen({ id, onBack, onOpen, onTrackMenu, link, bottomInset = 155 }: PageProps) {
  const { state } = useAccount();
  const capabilities = useCapabilities();
  const sharePlaylist = useShare();
  const shareChoices = useShareChoices();
  const playlist = usePlaylist(id);
  const kept = useDownloadedPlaylist(id);
  // Opened from a tile, the page has the tile's summary until the playlist loads: no songs yet.
  const placeholder = playlist.isPlaceholderData && !kept;
  const loaded = playlist.isPlaceholderData ? undefined : playlist.data;
  // Deleted on another device: the server's 404 wins over the copy loaded before it and over
  // a downloaded one, so the page says it is gone and offers nothing to edit.
  const data = isNotFound(playlist.error) ? undefined : (playlist.isPlaceholderData ? kept ?? playlist.data : playlist.data ?? kept);
  const actions = usePlaybackActions();
  const { offline } = useRealtime();
  const edits = usePlaylistActions();
  // A removal, move or deletion the server refused: put back, and said under the header.
  const failure = usePlaylistFailure(id);
  const download = useDownloadActions();
  const [editing, setEditing] = useState(false);
  const reorder = useRef<PlaylistReorder | null>(null);
  const [deleting, setDeleting] = useState(false);
  const control = useDownloadControl(playlistCollectionId(id), data?.name ?? '',
    loaded?.items.map(item => item.track), () => download.playlist(loaded!));
  const items = data?.items;
  const tracks = useMemo(() => items?.map(item => item.track) ?? [], [items]);
  const local = useOfflineView(tracks, placeholder ? undefined : data?.trackCount, id);
  const playable = useAnyPlayable(tracks);
  const watchActions = useWatchActions(capabilities.watch && data && loaded && playable ? { kind: 'playlist', id: data.id, title: data.name } : null);
  // The kept copy has no item ids, and edits need the server.
  const viewer = state.status === 'signedIn' ? state.user.id : null;
  const mine = Boolean(data) && capabilities.playlists && data!.ownerId === viewer && Boolean(loaded) && !offline;
  const editsItems = Boolean(data) && capabilities.playlists && playlistEditsItems(data!, { viewer, loaded: Boolean(loaded), offline });
  const firstScreen = useFirstScreenRows();
  const play = (shuffle?: boolean, start?: number) => {
    if (!data) return;
    tapFeedback();
    actions.playTracks(tracks, { start, shuffle, context: { type: 'playlist', id: data.id, title: data.name } });
  };
  const itemIds = useMemo(() => items?.map(item => item.itemId) ?? [], [items]);
  // The order now, for the bar's buttons: a SwiftUI button can keep the handler it was first given.
  const currentIds = useRef(itemIds);
  currentIds.current = itemIds;
  // With fewer than two songs left there is nothing to reorder, and no button to finish with.
  const canReorder = capabilities.playlistReorderOwnerOnly ? mine : editsItems;
  const reorderable = canReorder && tracks.length > 1;
  useEffect(() => {
    if (editing && !reorderable) {
      reorder.current = null;
      setEditing(false);
    }
  }, [editing, reorderable]);
  // iPhone: the tab bar and mini-player step aside while reordering, so neither covers a drag handle.
  useHideTabBarWhile(editing);
  const windowInsets = useContext(TabWindowInsets);
  const listBottom = useTabBarHidden() && editing && windowInsets ? windowInsets.bottom : bottomInset;
  const names = useMemo(() => (capabilities.playlistCollaborators && data ? addedByNames(data) : undefined), [capabilities.playlistCollaborators, data]);
  const playlistId = data?.id;
  const playlistName = data?.name;
  const playlistContext = useMemo<PlaybackContext | undefined>(
    () => (playlistId && playlistName !== undefined ? { type: 'playlist', id: playlistId, title: playlistName } : undefined),
    [playlistId, playlistName],
  );
  const headerPlay = usePlayButtons(playlistContext ?? null);
  const playlistHandlers = useRef({ play, onTrackMenu, edits, editsItems, itemIds, id });
  playlistHandlers.current = { play, onTrackMenu, edits, editsItems, itemIds, id };
  const playlistSections = useMemo<SongPageSection[]>(() => [{
    id: 'songs',
    songs: {
      tracks, only: local.only,
      addedByNames: names,
      context: playlistContext,
      onPlay: start => playlistHandlers.current.play(undefined, start),
      onTrackMenu: (track, index) => {
        const h = playlistHandlers.current;
        h.onTrackMenu(track, h.editsItems ? { id: h.id, itemId: h.itemIds[index]! } : undefined);
      },
      playlist: editsItems ? {
        id, itemIds, editing,
        onMove: (itemId, toIndex) => {
          const ids = currentIds.current;
          const from = ids.indexOf(itemId);
          const target = ids[toIndex];
          if (from < 0 || !target || target === itemId) return;
          const next = ids.filter(entry => entry !== itemId);
          next.splice(toIndex, 0, itemId);
          reorder.current?.drop(ids, next);
          currentIds.current = next;
          playlistHandlers.current.edits.move(id, itemId, toIndex, { itemId: target, side: from < toIndex ? 'after' : 'before' });
        },
        onRemove: itemId => playlistHandlers.current.edits.removeItem(id, itemId),
      } : undefined,
    },
  }], [editing, editsItems, id, itemIds, local.only, names, playlistContext, tracks]);
  if (!data) return <PageFallback query={playlist} what="this playlist" onBack={onBack} />;
  const rename = () => onOpen({ pathname: '/name-playlist', params: { mode: 'rename', id: data.id, name: data.name } });
  const remove = () => showAlert(`Delete “${data.name}”?`, 'This can’t be undone.', [
    { text: 'Cancel', style: 'cancel' },
    // The page waits for the server, so a refusal is told here, on the playlist still there.
    { text: 'Delete Playlist', style: 'destructive', onPress: () => {
      setDeleting(true);
      edits.remove(data.id).then(
        () => { if (edits.isCurrentSession()) onBack(); },
        () => { if (edits.isCurrentSession()) setDeleting(false); },
      );
    } },
  ]);
  // The ⋯ menu, as an album's: play the playlist, queue it, keep it on the Apple Watch, and for its owner rename or delete it.
  const menu = [
    ...playActions(playable, {
      play: shuffle => play(shuffle),
      enqueue: placement => {
        if (actions.enqueue(tracks, placement)) reportQueued(data.name, placement);
      },
    }),
    ...watchActions,
    ...mine ? [
      // Android's menus are sentence case; iOS's title case.
      { title: 'Rename', icon: 'pencil', onPress: rename },
      { title: Platform.OS === 'android' ? 'Delete playlist' : 'Delete Playlist', icon: 'trash', destructive: true, onPress: remove },
    ] : [],
  ];

  const playlistItem = playlistCollection(data, link);
  const playlistInfo = playlistInfoLabel(data, { collaborative: capabilities.playlistCollaborators });
  const updated = onIos && updatedLabel(data.updatedAt).replace(/(\d+) days ago$/, '$1\u00a0days\u00a0ago');
  return <DetailPage item={playlistItem} tint={data.artworks[0]?.color ?? null} backdrop={collectionBackdrop(playlistItem)} title={data.name}
    // The tile's summary counts the songs too, so the header is the same before and after they load.
    details={[
      tracks.length > 0 ? { text: local.summary ?? songCount(tracks, data.durationMs), role: 'count' }
        : placeholder && data.trackCount > 0 && { text: songCountLabel(data.trackCount, { durationMs: data.durationMs, complete: true }), role: 'count' },
      local.detail,
    ]}
    // Whose it is under the title, only when it is someone else's (as Apple Music's), then what it is
    // with when it last changed ("Playlist · Updated today").
    artist={state.status === 'signedIn' && data.ownerId === state.user.id ? undefined : data.ownerName}
    info={updated ? `${playlistInfo}\u00a0· ${updated}` : playlistInfo}
    description={data.description}
    buttons={headerPlay({ plays: playable, awaiting: placeholder && data.trackCount > 0 }, play)}
    download={control.line} status={failure && <FailureLine message={failure} />}
    nav={[
      control.nav,
      reorderable && { icon: editing ? 'checkmark' : 'arrow.up.arrow.down', role: 'reorder',
        label: editing ? 'Finish reordering' : 'Reorder songs', selected: editing, onPress: () => {
          tapFeedback();
          reorder.current = editing ? null : new PlaylistReorder(currentIds.current);
          setEditing(!editing);
        },
        // iOS: ✕ undoes our own drags once they have been saved.
        // Starting again stops the moves that put it back.
        cancel: { label: 'Cancel reordering', onPress: () => {
          tapFeedback();
          const draft = reorder.current;
          reorder.current = null;
          setEditing(false);
          if (draft) void edits.restoreOrder(id, draft, () => reorder.current !== null);
        } } },
      // While the playlist is deleted the button waits for the server, with nothing to choose.
      deleting ? { icon: 'ellipsis', label: `Deleting ${data.name}`, busy: true, onPress: () => undefined }
        : menu.length > 0 && { icon: 'ellipsis', label: `More options for ${data.name}`, menu },
      capabilities.sharing && (mine || data.isPublic) && { icon: 'square.and.arrow.up', role: 'share', label: `Share ${data.name}`, onPress: () => sharePlaylist({ kind: 'playlist', id: data.id, title: data.name, artwork: data.artworks[0] }, data.name),
        // iOS: Share in ⋯ is a submenu of how long the link works.
        menu: shareChoices({ kind: 'playlist', id: data.id, title: data.name, artwork: data.artworks[0] }) },
    ]}
    onBack={onBack} bottomInset={listBottom} songs={tracks.length ? { sections: playlistSections,
      footer: onIos && <NextPageFooter loading={false} count={local.summary ?? songCountSentence(tracks.length, data.durationMs)} /> } : undefined}>
    {tracks.length ? null
      : placeholder ? <PlaceholderRows><SkeletonRows count={Math.min(data.trackCount || placeholderRows, firstScreen)} /></PlaceholderRows>
      : <PageEmptyState icon="music.note.list" {...emptyPlaylist(onIos ? 'ios' : 'other')} />}
  </DetailPage>;
}

const noTracks: readonly TrackSummary[] = [];
const artistSongSections = [{ options: artistSongKinds }];
const songHeading = (kind: ArtistSongKind) => headingTitle(artistSongTitles[kind]);

export function ArtistScreen({ id, onBack, onOpen, onTrackMenu, link, bottomInset = 155 }: PageProps) {
  const artist = useArtist(id);
  const [scrolled, setScrolled] = useState(false);
  const settled = useTransitionSettled(scrolled);
  const actions = usePlaybackActions();
  const { offline, viewer } = useAvailabilityFlags();
  const capabilities = useCapabilities();
  const [kind, setKind] = useState<ArtistSongKind>('top');
  const personal = useArtistSongs(artist.data?.id ?? id, kind, kind !== 'top');
  const likeFailure = useLikeFailure('artist', id);
  const { setLiked, setArtistBlocked } = useLibraryActions();
  const data = artist.data;
  const liked = useLiked('artist', id, data?.liked);
  const placeholder = artist.isPlaceholderData;
  const blocked = capabilities.blocks && (Boolean(data?.blocked) || isArtistBlocked(id, viewer));
  const serverUrl = useServerUrl();
  const songs = kind === 'top' ? data?.topTracks : personal.data?.tracks;
  const songsPlay = useAnyPlayable(songs ?? noTracks);
  // Another list than the top songs plays under the artist too: paused on a song that is not in it, Play starts it.
  const headerPlay = usePlayButtons(data ? { type: 'artist', id: data.id, title: data.name } : null, kind === 'top' ? undefined : songs);
  if (!data) return <PageFallback query={artist} what="this artist" onBack={onBack} />;
  const selected = songs ?? [];
  const context: PlaybackContext = { type: 'artist', id: data.id, title: data.name };
  const play = (shuffle?: boolean, start?: number) => {
    if (blocked) return;
    tapFeedback();
    actions.playTracks(selected, { start, shuffle, context });
  };
  const toggleBlocked = () => { void setArtistBlocked(data.id, !blocked, data.name); };
  const playable = !blocked && (selected.some(track => isPlayable(track, viewer)) || data.ownedReleaseCount > 0 || (canFetch(viewer) && data.releaseCount > 0));
  const moreMenu = artistMenu({
    offline, placeholder, blocked, playable, topSongs: selected.length,
    similar: capabilities.similarArtist, share: capabilities.sharing, blocks: capabilities.blocks,
  }, {
    play: shuffle => play(shuffle),
    enqueue: placement => {
      if (actions.enqueue(selected, placement)) reportQueued(data.name, placement);
    },
    similarSongs: () => onOpen(link('songs', similarSongsId('artist', data.id))),
    // Artists have no share link of their own: the system's share sheet with the artist's page on the server's web app.
    share: () => {
      tapFeedback();
      void Share.share({ message: `${data.name}\n${serverUrl}/artist/${encodeURIComponent(data.id)}` });
    },
    toggleBlocked,
  });

  const releases = placeholder ? null : releaseSummary(data);
  // The disambiguation ("60s band from the UK") tells same-name artists apart, as on web.
  return <DetailPage item={{ ...artistCollection(data, link), dim: blocked }} tint={null} title={data.name}
    // On the picture's blurred colours, as an album page is on its cover's; the banner's foot fades into them.
    backdrop={data.image ?? null} hero
    details={[releases ? { text: releases } : null]}
    // Someone who may not fetch music is told how much of the discography plays, as on web.
    info={artistFacts(data, { blocked, placeholder, viewer })}
    // The artist plays the songs listed under their name, as from the ⋯ menu, on the TV and on web.
    buttons={headerPlay({ plays: !blocked && !placeholder && songsPlay, awaiting: !blocked && placeholder }, play)}
    nav={[
      // The heart saves (follows) the artist, which puts it in the library. The placeholder
      // does not know whether the artist is saved.
      !placeholder && { id: 'heart', ...heartButton(liked, data.name, likeFailure), onPress: () => { tapFeedback(); setLiked('artist', data.id, !liked, data.name); } },
      moreMenu.length > 0 && { icon: 'ellipsis', label: `More options for ${data.name}`, menu: moreMenu },
    ]}
    onBack={onBack} onScrollBegin={scrolled ? undefined : () => setScrolled(true)} bottomInset={bottomInset}>
    {blocked && <BlockedArtistBanner name={data.name} onUnblock={() => void setArtistBlocked(data.id, false, data.name)} />}
    {/* Opened from a tile, the header is the tile's; rows stand in for the top songs until the page loads. */}
    {placeholder ? <TrackSection title="Top Songs"><SkeletonRows count={songLimit} /></TrackSection>
      : <>
        {(data.topTracks.length > 0 || kind !== 'top') && <TrackSection title={songHeading(kind)}
          control={capabilities.external ? undefined : <TitleMenu title={songHeading(kind)} section hint="Chooses which songs by this artist to show"
            sections={artistSongSections} value={kind} label={songHeading} onChange={setKind} />}
          onSeeAll={songs ? () => onOpen(link('songs', songsId(kind, data.id))) : undefined}>
          {!songs ? <QueryState query={personal} what="these songs" />
            : songs.length ? <SongList key={kind} tracks={songs.slice(0, songLimit)} artist={data.id} forceUnavailable={blocked ? ARTIST_BLOCKED_LABEL : undefined}
              context={context} onPlay={start => play(undefined, start)} onContinue={start => actions.continueFrom(songs, start, context)} onTrackMenu={track => onTrackMenu(track)} />
              : <PageEmptyState icon={kind === 'liked' ? 'heart' : 'clock.arrow.circlepath'} title="No songs yet" description={artistSongEmpty[kind]} />}
        </TrackSection>}
        <ArtistBody artist={data} blocked={blocked} settled={settled} link={link} onOpen={onOpen} />
      </>}
  </DetailPage>;
}

/**
 * What follows the songs on an artist page, as on web: the discography, similar
 * artists, then About. Each rail stops at `railLimit` tiles, with "See all" for the rest: a
 * long discography (thousands of releases for a composer) mounted in full froze the app.
 */
function ArtistBody({ artist, blocked, settled, link, onOpen }: {
  artist: ArtistDetail; blocked: boolean;
  /**
   * The push has landed: until then only the top songs and the first rail (the first screen) are
   * drawn, and the other rails, similar artists and About follow.
   */
  settled: boolean;
} & Pick<PageProps, 'link' | 'onOpen'>) {
  const groups = useMemo(() => releaseGroups(artist), [artist]);
  const prefetchVisible = useVisiblePrefetch(settled);
  return <>
    {(settled ? groups : groups.slice(0, 1)).map(group => <PageSection key={group.key} title={group.title}
      onSeeAll={group.total > Math.min(group.albums.length, railLimit)
        ? () => onOpen(link('releases', releasesId(artist.id, group.key))) : undefined}>
      {/* Gray only what does not play for this viewer (`albumPresentation`, applied by the rail), or everything when blocked. */}
      <ReleaseRail group={group} artistId={artist.id} blocked={blocked} link={link} onVisible={prefetchVisible} />
    </PageSection>)}
    {settled && artist.similar.length > 0 && <PageSection title="Similar Artists">
      <CollectionRail items={artist.similar.map(similar => artistCollection(similar, link))} size={110} wideSize={150} />
    </PageSection>}
    {/* Three lines, with More for the rest, and Read more for where the biography comes from. */}
    {settled && artist.bio && <PageSection title="About">
      <ExpandableText text={artist.bio} lines={3} flush link={artist.bioUrl ? <ReadMoreLink onPress={() => { tapFeedback(); void WebBrowser.openBrowserAsync(artist.bioUrl!); }} /> : undefined} />
    </PageSection>}
  </>;
}

/** One heading of an artist's discography as a rail, the first `railLimit` of it. */
function ReleaseRail({ group, artistId, blocked, link, onVisible }: {
  group: ReleaseGroup; artistId: string; blocked: boolean; link: PageProps['link']; onVisible: (items: readonly Collection[]) => void;
}) {
  const items = useMemo(() => group.albums.slice(0, railLimit).map(album => releaseTile(album, group.key, link, artistId, blocked)),
    [artistId, blocked, group, link]);
  return <CollectionRail items={items} onVisible={onVisible} />;
}

/** Releases on screen at once, at most, whose pages are fetched ahead. */
const prefetchedPerPage = 12;

/**
 * Fetches ahead the album pages of the release tiles on screen (`usePagePrefetch`'s `later`),
 * once the page has `settled`, so a tap on one finds its songs there. At most
 * `prefetchedPerPage` per page: scrolling far along a discography does not fetch all of it.
 */
function useVisiblePrefetch(settled: boolean) {
  const prefetch = usePagePrefetch();
  const seen = useRef(new Set<string>());
  const waiting = useRef<readonly Collection[]>([]);
  const fetchAhead = useCallback((items: readonly Collection[]) => {
    for (const item of items) {
      if (item.kind !== 'album' || item.dim || seen.current.has(item.key) || seen.current.size >= prefetchedPerPage) continue;
      seen.current.add(item.key);
      prefetch('album', item.key, { later: true });
    }
  }, [prefetch]);
  useEffect(() => {
    if (!settled) return;
    fetchAhead(waiting.current);
    waiting.current = [];
  }, [fetchAhead, settled]);
  return useCallback((items: readonly Collection[]) => {
    if (settled) fetchAhead(items);
    else waiting.current = [...waiting.current, ...items];
  }, [fetchAhead, settled]);
}

/**
 * Every release under one heading of an artist's discography, from "See all": paged from the
 * server for one of its sections.
 */
export function ReleasesScreen({ id, onBack, link, bottomInset = 155 }: PageProps) {
  const [artistId, key] = splitId(id);
  const artist = useArtist(artistId);
  const { viewer } = useAvailabilityFlags();
  const capabilities = useCapabilities();
  const { setArtistBlocked } = useLibraryActions();
  const blocked = capabilities.blocks && (Boolean(artist.data?.blocked) || isArtistBlocked(artistId, viewer));
  const group = useMemo(() => artist.data && releaseGroups(artist.data).find(item => item.key === key), [artist.data, key]);
  const paged = isArtistSectionKey(key) && Boolean(artist.data);
  const releases = useArtistReleases(artistId, isArtistSectionKey(key) ? key : 'album', paged);
  const albums = paged ? releases.items : group?.albums ?? [];
  const items = useMemo(() => albums.map(album => releaseTile(album, key, link, artistId, blocked)), [albums, artistId, blocked, key, link]);
  const loading = !artist.data || artist.isPlaceholderData;
  return <CollectionGridPage title={group?.title ?? 'Releases'} detail={artist.data?.name} sections={[{ items }]} onBack={onBack}
    bottomInset={bottomInset}
    onEndReached={paged ? releases.loadMore : undefined} loadingMore={paged && releases.isFetchingNextPage}
    header={<>
      {blocked && <BlockedArtistBanner name={artist.data?.name ?? 'this artist'} onUnblock={() => void setArtistBlocked(artistId, false, artist.data?.name)} />}
      {loading ? <QueryState query={{ ...artist, isPending: artist.isPending || artist.isPlaceholderData }} what="these releases" />
        : paged && !releases.data ? <QueryState query={releases} what="these releases" />
          : !albums.length && <PageEmptyState icon="square.stack" title="Nothing here" description="This artist has no releases under this heading." />}
    </>} />;
}

/** Every song of a section that shows only its first few (an artist's top songs, or a Home row), or a mix's. */
export function SongsScreen(props: PageProps) {
  const { external } = useCapabilities();
  const [source, ref] = splitId(props.id);
  if (source === 'mix') return <SavedMixScreen mixId={ref} props={props} />;
  if (source === 'preset') return <PresetMixScreen slug={ref} props={props} />;
  const seed = similarSongsSeed(source, ref);
  if (seed) return <SimilarMixScreen seed={seed} props={props} />;
  if (source === 'home') return <HomeSongsScreen sectionId={ref} props={props} />;
  if (external) return <TopSongsScreen artistId={ref} props={props} />;
  const kind = artistSongKinds.find(value => value === source) ?? 'top';
  return <ArtistSongsScreen artistId={ref} kind={kind} props={props} />;
}

function SavedMixScreen({ mixId, props }: { mixId: string; props: PageProps }) {
  return <MixScreen mix={useMix(mixId)} props={props} />;
}

function PresetMixScreen({ slug, props }: { slug: string; props: PageProps }) {
  return <MixScreen mix={usePresetMix(slug)} props={props} />;
}

function SimilarMixScreen({ seed, props }: { seed: MixSeed; props: PageProps }) {
  return <MixScreen mix={useSimilarMix(seed)} props={props} />;
}

function sameArtworks(a: readonly Artwork[], b: readonly Artwork[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) {
    if (a[index]!.id !== b[index]!.id || a[index]!.color !== b[index]!.color || a[index]!.thumbhash !== b[index]!.thumbhash) return false;
  }
  return true;
}

function sameMixSeed(a: MixSeed | null, b: MixSeed | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.type === b.type && a.id === b.id;
}

function matchesMixSummary(item: MixSummary, detail: MixDetail): boolean {
  if (item.id === detail.id) return true;
  if (detail.presetSlug && item.presetSlug === detail.presetSlug) return true;
  if (detail.seed && item.seed && item.seed.type === detail.seed.type && item.seed.id === detail.seed.id) return true;
  return false;
}

function mergeMixSummary(existing: MixSummary, detail: MixDetail): MixSummary {
  const next: MixSummary = {
    ...existing,
    id: detail.id,
    description: detail.description,
    artworks: detail.artworks,
    trackCount: detail.trackCount,
    durationMs: detail.durationMs,
    generatedAt: detail.generatedAt,
    liked: detail.liked,
    ...(detail.seed !== undefined ? { seed: detail.seed } : {}),
    ...(detail.presetSlug !== undefined ? { presetSlug: detail.presetSlug } : {}),
    ...(detail.presetCategory !== undefined ? { presetCategory: detail.presetCategory } : {}),
  };
  const unchanged = existing.id === next.id
    && existing.description === next.description
    && existing.trackCount === next.trackCount
    && existing.durationMs === next.durationMs
    && existing.generatedAt === next.generatedAt
    && existing.liked === next.liked
    && existing.presetSlug === next.presetSlug
    && existing.presetCategory === next.presetCategory
    && sameMixSeed(existing.seed, next.seed)
    && sameArtworks(existing.artworks, next.artworks);
  return unchanged ? existing : next;
}

function patchMixList(items: readonly MixSummary[], detail: MixDetail): MixSummary[] | null {
  let changed = false;
  const next = items.map(item => {
    if (!matchesMixSummary(item, detail)) return item;
    const merged = mergeMixSummary(item, detail);
    if (merged === item) return item;
    changed = true;
    return merged;
  });
  return changed ? next : null;
}

function patchSearchResults(results: SearchResults, detail: MixDetail): SearchResults {
  if (!results.mixes?.length) return results;
  const idMap = new Map<string, string>();
  let changed = false;
  const mixes = results.mixes.map(item => {
    if (!matchesMixSummary(item, detail)) return item;
    const merged = mergeMixSummary(item, detail);
    if (merged === item) return item;
    changed = true;
    if (item.id !== merged.id) idMap.set(item.id, merged.id);
    return merged;
  });
  if (!changed) return results;
  const mixRank = idMap.size && results.mixRank
    ? results.mixRank.map(entry => {
        const mapped = idMap.get(entry.id);
        return mapped ? { ...entry, id: mapped } : entry;
      })
    : results.mixRank;
  return { ...results, mixes, ...(mixRank !== undefined ? { mixRank } : {}) };
}

function patchSearchResponse(response: SearchResponse, detail: MixDetail): SearchResponse {
  const library = patchSearchResults(response.library, detail);
  const catalog = response.catalog ? patchSearchResults(response.catalog, detail) : response.catalog;
  if (library === response.library && catalog === response.catalog) return response;
  return { ...response, library, catalog };
}

/**
 * Propagates a settled, materialized mix's summary fields into cached Mixes catalog, Home,
 * library, saved-mix, search and handoff entries so swiping back or reopening shows the real
 * covers and timestamp instead of stale unmaterialized preview artwork.
 */
export function syncMaterializedMix(queryClient: QueryClient, detail: MixDetail): void {
  const generatedMs = new Date(detail.generatedAt).getTime();
  if (Number.isNaN(generatedMs) || generatedMs <= 0) return;

  queryClient.setQueryData<MixDiscoverResponse>(queryKeys.mixDiscover(), current => {
    if (!current) return current;
    let changed = false;
    const sections = current.sections.map(section => {
      const items = patchMixList(section.items, detail);
      if (!items) return section;
      changed = true;
      return { ...section, items };
    });
    return changed ? { ...current, sections } : current;
  });

  queryClient.setQueryData<HomeResponse>(queryKeys.home(), current => {
    if (!current) return current;
    let changed = false;
    const sections = current.sections.map(section => {
      if (section.kind === 'items') {
        let sectionChanged = false;
        const items = section.items.map(entry => {
          if (entry.kind !== 'mix' || !matchesMixSummary(entry.mix, detail)) return entry;
          const next = mergeMixSummary(entry.mix, detail);
          if (next === entry.mix) return entry;
          sectionChanged = true;
          return { ...entry, mix: next };
        });
        if (!sectionChanged) return section;
        changed = true;
        return { ...section, items };
      }
      if (section.kind === 'tracks' && section.mix && matchesMixSummary(section.mix, detail)) {
        const next = mergeMixSummary(section.mix, detail);
        if (next === section.mix) return section;
        changed = true;
        return { ...section, mix: next };
      }
      return section;
    });
    return changed ? { ...current, sections } : current;
  });

  queryClient.setQueryData<InfiniteData<Page<MixSummary>>>([...queryKeys.likes(), 'mix'], current => {
    if (!current || !Array.isArray(current.pages)) return current;
    let changed = false;
    const pages = current.pages.map(page => {
      const items = patchMixList(page.items, detail);
      if (!items) return page;
      changed = true;
      return { ...page, items };
    });
    return changed ? { ...current, pages } : current;
  });

  queryClient.setQueriesData<InfiniteData<Page<LibraryItem>>>({ queryKey: queryKeys.libraryItems() }, current => {
    if (!current || !Array.isArray(current.pages)) return current;
    let changed = false;
    const pages = current.pages.map(page => {
      let pageChanged = false;
      const items = page.items.map(entry => {
        if (entry.kind !== 'mix' || !matchesMixSummary(entry.mix, detail)) return entry;
        const next = mergeMixSummary(entry.mix, detail);
        if (next === entry.mix) return entry;
        pageChanged = true;
        return { ...entry, mix: next };
      });
      if (!pageChanged) return page;
      changed = true;
      return { ...page, items };
    });
    return changed ? { ...current, pages } : current;
  });

  queryClient.setQueriesData<unknown>({ queryKey: queryKeys.search() }, (current: unknown) => {
    if (!current || typeof current !== 'object') return current;
    if ('pages' in current && Array.isArray((current as InfiniteData<SearchResponse>).pages)) {
      const data = current as InfiniteData<SearchResponse>;
      let changed = false;
      const pages = data.pages.map(page => {
        if (!page || typeof page !== 'object' || !('library' in page)) return page;
        const next = patchSearchResponse(page, detail);
        if (next === page) return page;
        changed = true;
        return next;
      });
      return changed ? { ...data, pages } : current;
    }
    if ('library' in current) {
      return patchSearchResponse(current as SearchResponse, detail);
    }
    return current;
  });

  const existingHandOff = handedOff('mix', detail.id)
    ?? (detail.presetSlug ? handedOff('mix', `preset:${detail.presetSlug}`) : undefined);
  if (existingHandOff) {
    const next = mergeMixSummary(existingHandOff, detail);
    if (next !== existingHandOff) handOff({ kind: 'mix', summary: next });
  }
}

/**
 * A mix made for the user: Play, Shuffle, its songs, and Save as playlist. A mix the server made
 * has a heart to save it to the library; a custom mix is always there, and says when it is made
 * again instead, with Refresh now, Edit mix, its past runs and Delete mix in its menu.
 */
function MixScreen({ mix, fallback, props }: { mix: ReturnType<typeof useMix>; fallback?: MixDetail; props: PageProps }) {
  const data = mix.data ?? fallback;
  const settledMix = !mix.isPlaceholderData ? mix.data : undefined;
  const queryClient = useQueryClient();
  const store = useLibraryStore();
  const api = useSignedInApi();
  const capabilities = useCapabilities();
  const { offline } = useRealtime();
  const settings = useUserSettings();
  const updateSettings = useUpdateSettings();
  const windowFailures = useBriefFailures();
  const liked = useLiked('mix', data?.id, data?.liked);
  const likeFailure = useLikeFailure('mix', data?.id);
  const { setLiked } = useLibraryActions();
  const commands = useMixCommands();
  const runsSheet = useMenuSheet();
  const custom = capabilities.customMixes && Boolean(data?.custom);
  const runs = useQuery({
    queryKey: queryKeys.mixRuns(data?.id ?? ''),
    queryFn: () => api!.radio.mixRuns(data!.id),
    enabled: Boolean(api && data) && custom && !offline,
  });
  useEffect(() => {
    if (!settledMix) return;
    syncMaterializedMix(queryClient, settledMix);
    store?.absorbMix(settledMix);
  }, [queryClient, settledMix, store]);
  if (!data) return <PageFallback query={mix} what="this mix" onBack={props.onBack} />;
  const past = runs.data?.items ?? [];
  const mostPlayedWindow = !capabilities.external ? (data.mostPlayedWindow ? (settings.data?.mostPlayedWindow ?? data.mostPlayedWindow) : undefined) : undefined;
  const windowFailed = windowFailures.failures.has('mostPlayedWindow');
  const chooseWindow = (next: MostPlayedWindow) => {
    if (next === mostPlayedWindow) return;
    tapFeedback();
    windowFailures.drop('mostPlayedWindow');
    updateSettings.mutate({ mostPlayedWindow: next }, {
      onError: () => {
        windowFailures.fail('mostPlayedWindow', true);
        announce('Couldn’t change the time range. Try again.');
      },
    });
  };
  const windowLabel = mostPlayedWindow ? mostPlayedWindowLabel(mostPlayedWindow, { titleCase: onIos }) : null;
  const windowChoices = mostPlayedWindow
    ? mostPlayedWindows.map(option => ({
        id: option,
        title: mostPlayedWindowLabel(option, { titleCase: onIos }),
        checked: option === mostPlayedWindow,
        onPress: () => chooseWindow(option),
      }))
    : undefined;
  const infoMenu: InfoMenu | undefined = mostPlayedWindow && windowLabel && windowChoices && !offline
    ? {
        prefix: 'Mix',
        value: windowLabel,
        label: `Time range, ${windowLabel}`,
        heading: onIos ? 'Time Range' : 'Time range',
        icon: 'clock',
        choices: windowChoices,
      }
    : undefined;
  const windowNav: AlbumNavProps | false = mostPlayedWindow && windowLabel && windowChoices && !offline
    ? {
        icon: windowFailed ? 'exclamationmark.circle' : 'clock',
        role: 'timeRange',
        busy: updateSettings.isPending,
        failed: windowFailed,
        label: windowFailed ? 'Couldn’t change the time range. Try again.' : `Time range, ${windowLabel}`,
        choices: [{ options: windowChoices }],
      }
    : false;
  const extraMenu = mixActions({ custom }, { offline, titleCase: Platform.OS === 'ios', featured: true, snapshot: capabilities.mixSnapshot }, {
    refresh: () => commands.refresh(data),
    edit: () => props.onOpen({ pathname: '/custom-mix', params: { id: data.id } }),
    snapshot: () => commands.snapshot(data, playlistId => props.onOpen(props.link('playlist', playlistId))),
    runs: past.length ? () => runsSheet.open(Platform.OS === 'ios' ? 'Past Runs' : 'Past runs', past.map(run => ({
      ...runChoice(run), onPress: () => commands.restore(data, run),
    })), 'Choose a run to put back.') : undefined,
    remove: () => commands.remove(data, props.onBack),
  });
  const busy = commands.busy === data.id ? `Updating ${data.name}` : null;
  // Only the server's names take title case. Keep the dot with the artist on the cover and in the heading.
  let title = onIos && !data.custom ? headingTitle(mixTitle(data.name)) : data.name;
  if (onIos && data.artistSongs) {
    const { kind } = data.artistSongs;
    const suffix = ` · ${artistSongTitles[kind]}`;
    if (data.name.endsWith(suffix)) title = `${data.name.slice(0, -suffix.length)} · ${songHeading(kind)}`;
  }
  const displayTitle = onIos && data.artistSongs ? title.replaceAll(' · ', '\u00a0· ') : title;
  // iOS: its artists (or a custom mix's description) under the title, then what it is and when it was made.
  const header = onIos
    // One fact about time: when it refreshes, or for Most Played its active window, or when it last refreshed.
    ? {
        byline: mixInfo(data),
        info: mostPlayedWindow && windowLabel
          ? `Mix · ${windowLabel}`
          : ['Mix', ...custom ? mixMeta(data).slice(-1) : [updatedLabel(data.generatedAt)]].filter(Boolean).join(' · '),
        infoMenu,
      }
    : {
        info: mixInfo(data),
        infoMenu,
        meta: mostPlayedWindow && windowLabel && offline ? [`Mix · ${windowLabel}`] : mixMeta(data),
      };
  const placeholder = Boolean(mix.isPlaceholderData && !fallback);
  return <TrackListPage item={mixCollection(data, props.link)} title={displayTitle} {...header} tracks={data.tracks}
    placeholder={placeholder} placeholderCount={data.trackCount || placeholderRows}
    nav={[
      ...custom || !capabilities.saveMix ? [] : [{ id: 'heart', ...heartButton(liked, title, likeFailure), onPress: () => { tapFeedback(); setLiked('mix', data.id, !liked, data.name); } }],
      windowNav,
    ]}
    status={<>
      {custom && data.lastRunError && <FailureLine message={`The last refresh failed: ${data.lastRunError}`} />}
      {windowFailed && <FailureLine message="Couldn’t change the time range. Try again." />}
      {runsSheet.sheet}
    </>}
    extraMenu={extraMenu} busy={busy}
    context={{ type: 'mix', id: data.id, title }} loadMore={noop} loadingMore={false}
    watch={capabilities.watch ? { kind: 'mix', id: data.id, title: data.name } : undefined}
    empty={mostPlayedWindow
      ? { title: 'No songs yet', description: mostPlayedEmptyDescription(mostPlayedWindow) }
      : data.artistSongs ? { title: 'No songs yet', description: artistSongEmpty[data.artistSongs.kind] }
        : custom ? emptyCustomMix : emptyMix}
    props={props} />;
}

function ArtistSongsScreen({ artistId, kind, props }: { artistId: string; kind: ArtistSongKind; props: PageProps }) {
  return <MixScreen mix={useArtistSongs(artistId, kind)} props={props} />;
}

function TopSongsScreen({ artistId, props }: { artistId: string; props: PageProps }) {
  const artist = useArtist(artistId);
  if (!artist.data || artist.isPlaceholderData) return <PageFallback query={artist} what="these songs" onBack={props.onBack} />;
  const data = artist.data;
  // A cover made of the list's name and its songs' covers (`madeCover`), square as a list's is;
  // the artist's round portrait in a list's cover slot reads as a missing picture.
  const item = { ...artistCollection(data, props.link), artwork: null, round: false, made: true, artworks: data.topTracks.flatMap(track => track.album?.artwork ?? []) };
  return <TrackListPage item={item} title="Top Songs" {...onIos ? { byline: data.name, info: '' } : { info: data.name }} tracks={data.topTracks}
    context={{ type: 'artist', id: data.id, title: data.name }} loadMore={noop} loadingMore={false}
    empty={emptyTopSongs} props={props} />;
}

function HomeMixScreen({ mixId, fallback, props }: { mixId: string; fallback?: MixDetail; props: PageProps }) {
  return <MixScreen mix={useMix(mixId)} fallback={fallback} props={props} />;
}

function HomeSongsScreen({ sectionId, props }: { sectionId: string; props: PageProps }) {
  const home = useHome();
  const [remembered, setRemembered] = useState<{ sectionId: string; mixId: string } | null>(null);
  const section = home.data?.sections.find((item): item is Extract<HomeSection, { kind: 'tracks' }> => item.kind === 'tracks' && item.id === sectionId);
  const liveMixId = section?.mix?.id ?? null;
  if (liveMixId && (remembered?.sectionId !== sectionId || remembered.mixId !== liveMixId)) {
    setRemembered({ sectionId, mixId: liveMixId });
  }
  const mixId = liveMixId ?? (remembered?.sectionId === sectionId ? remembered.mixId : null);
  if (mixId) {
    const fallback: MixDetail | undefined = section?.mix ? { ...section.mix, tracks: section.tracks } : undefined;
    return <HomeMixScreen mixId={mixId} fallback={fallback} props={props} />;
  }
  if (!section) return <PageFallback query={home} what="these songs" onBack={props.onBack} />;
  const item: Collection = {
    key: section.id, kind: 'playlist', special: 'playlist', title: section.title, subtitle: 'Home', href: props.link('songs', props.id),
    // A cover made of its name and its songs' covers (`madeCover`).
    made: true, artworks: section.tracks.flatMap(track => track.album?.artwork ?? []),
  };
  return <TrackListPage item={item} title={onIos ? headingTitle(section.title) : section.title} info="From Home" tracks={section.tracks}
    context={{ type: 'other', id: section.id, title: section.title }} loadMore={noop} loadingMore={false}
    empty={emptyHomeSongs} props={props} />;
}

const noop = () => undefined;

/**
 * One genre, from the genre tiles on Search: albums of it recommended for the user (which may
 * be on demand), then the user's own albums of it.
 */
const noGenres: readonly string[] = [];

export function GenreScreen({ id, onBack, link, bottomInset = 155 }: PageProps) {
  const capabilities = useCapabilities();
  const albums = useGenreAlbums(id);
  const recommended = useGenreRecommendations(id);
  const items = useMemo(() => albums.items.map(album => albumCollection(album, link)), [albums.items, link]);
  const picks = useMemo(() => capabilities.genreRecommendations ? (recommended.data ?? []).map(album => albumCollection(album, link)) : [], [capabilities.genreRecommendations, link, recommended.data]);
  // Both in one grid of the same tiles; the user's own albums are headed only under picks.
  const sections = useMemo(() => [
    { title: 'Recommended', items: picks },
    { title: picks.length ? 'In your library' : undefined, items },
  ], [items, picks]);
  // Android: its cover, the first album's, which Search's card showed (cached there) and the page is coloured from. iOS's page is plain.
  const cover = useGenreCovers(Platform.OS === 'android' ? [id] : noGenres)[0];
  // iOS: as many tiles stand in as the genre has albums, from Search's list of genres.
  const expected = useGenres(onIos).data?.find(genre => genre.name === id)?.albumCount;
  const recommendedLoading = capabilities.genreRecommendations && recommended.isPending && recommended.fetchStatus !== 'paused';
  const showSkeleton = onIos && !picks.length && (albums.isPending || (!albums.items.length && recommendedLoading));
  return <CollectionGridPage title={id} sections={sections} onBack={onBack} bottomInset={bottomInset} genre={Platform.OS === 'android' ? cover?.artwork ?? null : undefined} expected={expected}
    onEndReached={albums.loadMore} loadingMore={albums.isFetchingNextPage} loading={showSkeleton}
    footer={!albums.data ? <QueryState query={albums} what={id} />
      : !albums.items.length && !picks.length
        ? recommendedLoading
          ? <QueryState query={recommended} what={id} />
          : <PageEmptyState icon="square.stack" title="No albums yet" description={`Albums tagged ${id} show up here.`} />
        : null} />;
}

