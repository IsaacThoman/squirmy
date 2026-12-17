import { artistSongEmpty, artistSongKinds, headingTitle, mixCoverName, type ArtistSongKind } from '@squirmy/client-core';
import type { Artwork, HomeSection, MixDetail, MixSeed, PlaybackContext, TrackSummary } from '@squirmy/contracts';
import { useCallback, useMemo, type ReactElement, type ReactNode } from 'react';
import { useLibraryActions, useLiked, useLikeFailure } from '../../data/library';
import { useArtist, useArtistSongs, useHome, useMix, useSimilarMix } from '../../data/queries';
import { useAvailability } from '../../downloads/DownloadsProvider';
import { useCapabilities } from '../../library/capabilities';
import { collectionBackdrop } from '../../library/shared';
import { emptyCustomMix, emptyHomeSongs, emptyMix, emptyTopSongs, type ListEmpty } from '../../library/listEmpty';
import type { RowAction } from '../../library/BrowseControls';
import { mixInfo, mixMeta, updatedLabel } from '../../library/customMix';
import { mixActions } from '../../library/mixActions';
import { useMixCommands } from '../../library/useMixCommands';
import { useRealtime } from '../../data/realtime';
import { useOpenPage } from '../menus';
import { reportQueued } from '../../library/queued';
import { similarSongsSeed } from '../../library/similarSongs';
import type { TrackActionOptions } from '../../library/trackActions';
import { usePlaybackActions } from '../../playback';
import { PageState, QueryPageState } from '../Page';
import { CollectionArt } from './CollectionArt';
import { splitId } from '../../library/pageIds';
import { artSize, ListButtons, ListEmptyMessage, SaveButton, TrackListPage } from './TrackListPage';

/** Every song of a section that shows only its first few (an artist's top songs, or a Home row), or a mix's. */
export function SongsPage({ id }: { id: string }) {
  const { external } = useCapabilities();
  const [source, ref] = splitId(id);
  if (source === 'mix') return <SavedMixSongs mixId={ref} />;
  const seed = similarSongsSeed(source, ref);
  if (seed) return <SimilarMixSongs seed={seed} />;
  if (source === 'home') return <HomeSongs sectionId={ref} />;
  if (external) return <TopSongs artistId={ref} />;
  const kind = artistSongKinds.find(value => value === source) ?? 'top';
  return <ArtistSongs artistId={ref} kind={kind} />;
}

function ArtistSongs({ artistId, kind }: { artistId: string; kind: ArtistSongKind }) {
  return <MixSongs mix={useArtistSongs(artistId, kind)} />;
}

function SavedMixSongs({ mixId }: { mixId: string }) {
  return <MixSongs mix={useMix(mixId)} />;
}

function SimilarMixSongs({ seed }: { seed: MixSeed }) {
  return <MixSongs mix={useSimilarMix(seed)} />;
}

/**
 * A mix made for the user, with a heart to save it to the library and Save as playlist in its
 * menu. A custom mix is always in the library: it says when it is made again instead, and its
 * menu refreshes it now too (it is edited on the phone or the web).
 */
function MixSongs({ mix }: { mix: ReturnType<typeof useMix> }) {
  if (!mix.data) return <QueryPageState query={mix} what="this mix" />;
  return <MixList mix={mix.data} />;
}

function MixList({ mix }: { mix: MixDetail }) {
  const liked = useLiked('mix', mix.id, mix.liked);
  const likeFailure = useLikeFailure('mix', mix.id);
  const { setLiked } = useLibraryActions();
  const { offline } = useRealtime();
  const capabilities = useCapabilities();
  const commands = useMixCommands();
  const open = useOpenPage();
  const title = mixCoverName(mix.name, mix.custom);
  const context = useMemo((): PlaybackContext => ({ type: 'mix', id: mix.id, title }), [mix.id, title]);
  const busy = commands.busy === mix.id;
  const custom = mix.custom && capabilities.customMixes;
  const refresh = () => commands.refresh(mix);
  const more = mixActions({ custom }, { offline, titleCase: true, snapshot: capabilities.mixSnapshot }, {
    refresh, snapshot: () => commands.snapshot(mix, playlistId => open('playlist', playlistId)),
  }).map(row => row.onPress === refresh ? { ...row, title: 'Refresh Mix' } : row);
  const meta = custom ? mixMeta(mix).slice(-1) : [updatedLabel(mix.generatedAt)];
  const artist = mix.artistSongs;
  const empty = artist ? { title: 'No Songs Yet', description: artistSongEmpty[artist.kind] } : custom ? emptyCustomMix : emptyMix;
  return <SongList title={title} credit={mixInfo(mix)} tracks={mix.tracks} context={context} empty={empty}
    rowMenu={artist ? () => ({ artist: artist.artistId }) : undefined}
    facts={busy ? 'Updating…' : ['Mix', ...meta].filter(Boolean).join(' · ')}
    more={more}
    extraButtons={custom || !capabilities.saveMix ? undefined : <SaveButton liked={liked} name={title} failure={likeFailure}
      onPress={() => setLiked('mix', mix.id, !liked, mix.name)} />}
    art={<CollectionArt artworks={mix.artworks} name={title} made size={artSize} />}
    backdrop={collectionBackdrop({ artworks: mix.artworks, special: 'mix' })} />;
}

function TopSongs({ artistId }: { artistId: string }) {
  const artist = useArtist(artistId);
  const loaded = artist.data;
  // Made once per artist, so the rows' Play is not new each time the page draws.
  const context = useMemo((): PlaybackContext | null => (loaded ? { type: 'artist', id: loaded.id, title: loaded.name } : null), [loaded]);
  // The songs are the artist's: their menus offer neither Go to artist nor Block artist for them.
  const rowMenu = useCallback(() => ({ artist: artistId }), [artistId]);
  if (!artist.data || artist.isPlaceholderData || !context) {
    return <QueryPageState query={artist} what="these songs" />;
  }
  const data = artist.data;
  // A cover made of the list's name and its songs' covers, as the phone's: the artist's round
  // portrait in a list's cover slot reads as a missing picture.
  const artworks = data.topTracks.flatMap(track => track.album?.artwork ?? []);
  return <SongList title="Top Songs" credit={data.name} tracks={data.topTracks} context={context} empty={emptyTopSongs} rowMenu={rowMenu}
    art={<CollectionArt artworks={artworks} name="Top Songs" made size={artSize} />} backdrop={collectionBackdrop({ artworks, special: 'playlist' })} />;
}

function HomeSongs({ sectionId }: { sectionId: string }) {
  const home = useHome();
  const section = home.data?.sections.find((item): item is Extract<HomeSection, { kind: 'tracks' }> => item.kind === 'tracks' && item.id === sectionId);
  const title = headingTitle(section?.title ?? '');
  const context = useMemo((): PlaybackContext | null => section ? { type: 'other', id: section.id, title } : null, [section, title]);
  if (!section || !context) {
    // Home no longer has the section: it says so as the phone does, with nothing to try again.
    return home.data ? <PageState title="Not available" message="Go back to browse your library." /> : <QueryPageState query={home} what="these songs" />;
  }
  if (section.mix) return <MixList mix={{ ...section.mix, tracks: section.tracks }} />;
  const artworks = section.tracks.slice(0, 8).map(track => track.album?.artwork);
  return <SongList title={title} credit="From Home" tracks={section.tracks} context={context} empty={emptyHomeSongs}
    art={<CollectionArt artworks={artworks} name={title} made size={artSize} />}
    backdrop={collectionBackdrop({ artworks: artworks.flatMap(artwork => artwork ? [artwork] : []), special: 'playlist' })} />;
}

function SongList({ title, credit, facts, tracks, context, art, backdrop, empty, rowMenu, extraButtons, more }: {
  title: string; credit: string; facts?: string; tracks: readonly TrackSummary[]; context: PlaybackContext; art: ReactElement; backdrop: Artwork | null;
  empty: ListEmpty; rowMenu?: (index: number) => TrackActionOptions | undefined; extraButtons?: ReactNode;
  /** The list's own entries in its ⋯ menu, after Play next and Add to queue. */
  more?: readonly RowAction[];
}) {
  const actions = usePlaybackActions();
  const { canPlay } = useAvailability();
  const play = useCallback((shuffle: boolean, start?: number) => actions.playTracks(tracks, { start, shuffle, context }), [actions, context, tracks]);
  const onPlay = useCallback((index: number) => play(false, index), [play]);
  const playable = tracks.some(canPlay);
  const enqueue = (placement: 'next' | 'last') => {
    if (actions.enqueue(tracks, placement)) reportQueued(title, placement);
  };
  return <TrackListPage art={art} backdrop={backdrop} title={title} credit={credit} facts={facts}
    buttons={(tracks.length > 0 || extraButtons || Boolean(more?.length)) && <ListButtons title={title} songs={tracks.length > 0} playable={playable}
      play={shuffle => play(shuffle)} enqueue={enqueue} extra={extraButtons} more={more} />}
    tracks={tracks} rowMenu={rowMenu} onPlay={onPlay} empty={<ListEmptyMessage {...empty} />} />;
}
