import { headingTitle, mixCoverName } from '@squirmy/client-core';
import type { Artwork, HomeSection, MixSeed, MixSummary, PlaybackContext, TrackSummary } from '@squirmy/contracts';
import { useCallback, useMemo, type ReactElement, type ReactNode } from 'react';
import { useLibraryActions, useLiked, useLikeFailure } from '../../data/library';
import { useArtist, useHome, useMix, usePresetMix, useSimilarMix } from '../../data/queries';
import { useAvailability } from '../../downloads/DownloadsProvider';
import { useCapabilities } from '../../library/capabilities';
import { heartButton } from '../../library/heart';
import { collectionBackdrop } from '../../library/shared';
import { emptyCustomMix, emptyHomeSongs, emptyMix, emptyTopSongs, type ListEmpty } from '../../library/listEmpty';
import type { RowAction } from '../../library/BrowseControls';
import { mixInfo, mixMeta } from '../../library/customMix';
import { mixActions } from '../../library/mixActions';
import { useMixCommands } from '../../library/useMixCommands';
import { useRealtime } from '../../data/realtime';
import { useOpenPage } from '../menus';
import { reportQueued } from '../../library/queued';
import { similarSongsSeed } from '../../library/similarSongs';
import { songCount } from '../../library/songCount';
import type { TrackActionOptions } from '../../library/trackActions';
import { usePlaybackActions } from '../../playback';
import { SystemButton } from '../Button';
import { PageState, QueryPageState } from '../Page';
import { colors } from '../theme';
import { CollectionArt } from './CollectionArt';
import { splitId } from '../../library/pageIds';
import { artSize, ListButtons, ListEmptyMessage, TrackListPage } from './TrackListPage';

/** Every song of a section that shows only its first few (an artist's top songs, or a Home row), or a mix's. */
export function SongsPage({ id }: { id: string }) {
  const [source, ref] = splitId(id);
  if (source === 'mix') return <SavedMixSongs mixId={ref} />;
  if (source === 'preset') return <PresetMixSongs slug={ref} />;
  const seed = similarSongsSeed(source, ref);
  if (seed) return <SimilarMixSongs seed={seed} />;
  return source === 'home' ? <HomeSongs sectionId={ref} /> : <TopSongs artistId={ref} />;
}

function SavedMixSongs({ mixId }: { mixId: string }) {
  return <MixSongs mix={useMix(mixId)} />;
}

function PresetMixSongs({ slug }: { slug: string }) {
  return <MixSongs mix={usePresetMix(slug)} />;
}

function SimilarMixSongs({ seed }: { seed: MixSeed }) {
  return <MixSongs mix={useSimilarMix(seed)} />;
}

/** Home sections and full mixes offer the same save actions. */
function useMixControls(mix: MixSummary | undefined) {
  const capabilities = useCapabilities();
  const liked = useLiked('mix', mix?.id, mix?.liked);
  const likeFailure = useLikeFailure('mix', mix?.id);
  const { setLiked } = useLibraryActions();
  const { offline } = useRealtime();
  const commands = useMixCommands();
  const open = useOpenPage();
  if (!mix) return {};
  const custom = capabilities.customMixes && Boolean(mix.custom);
  const heart = heartButton(liked, mix.name, likeFailure);
  const extraButtons = custom || !capabilities.saveMix ? undefined
    : <SystemButton icon={heart.icon} tint={heart.failed ? colors.danger : undefined} accessibilityLabel={heart.label}
      onPress={() => setLiked('mix', mix.id, !liked, mix.name)} />;
  const more = mixActions({ custom }, { offline, snapshot: capabilities.mixSnapshot }, {
    refresh: () => commands.refresh(mix),
    snapshot: () => commands.snapshot(mix, playlistId => open('playlist', playlistId)),
  });
  return { extraButtons, more, busy: commands.busy === mix.id };
}

/**
 * A mix made for the user, with a heart to save it to the library and Save as playlist in its
 * menu. A custom mix is always in the library: it says when it is made again instead, and its
 * menu refreshes it now too (it is edited on the phone or the web).
 */
function MixSongs({ mix }: { mix: ReturnType<typeof useMix> }) {
  const loaded = mix.isPlaceholderData ? undefined : mix.data;
  const { extraButtons, more, busy } = useMixControls(loaded);
  const context = useMemo((): PlaybackContext | null => (loaded ? { type: 'mix', id: loaded.id, title: loaded.name } : null), [loaded]);
  if (!loaded || !context) {
    return <QueryPageState query={mix} what="this mix" />;
  }
  return <SongList title={loaded.name} credit={mixInfo(loaded)} tracks={loaded.tracks} context={context}
    empty={loaded.custom ? emptyCustomMix : emptyMix}
    facts={loaded.custom ? (busy ? ['Updating…'] : mixMeta(loaded)).join(' · ') : undefined}
    more={more} extraButtons={extraButtons}
    art={<CollectionArt artworks={loaded.artworks} name={mixCoverName(loaded.name, loaded.custom)} made size={artSize} />}
    backdrop={collectionBackdrop({ artworks: loaded.artworks, special: 'mix' })} />;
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
  const mix = section?.mix;
  const { extraButtons, more } = useMixControls(mix);
  const context = useMemo((): PlaybackContext | null => {
    if (!section) return null;
    return mix ? { type: 'mix', id: mix.id, title: mix.name } : { type: 'other', id: section.id, title: section.title };
  }, [mix, section]);
  if (!section || !context) {
    // Home no longer has the section: it says so as the phone does, with nothing to try again.
    return home.data ? <PageState title="Not available" message="Go back to browse your library." /> : <QueryPageState query={home} what="these songs" />;
  }
  if (mix) {
    return <SongList title={mix.name} credit={mix.description} tracks={section.tracks} context={context} empty={emptyHomeSongs}
      more={more} extraButtons={extraButtons}
      art={<CollectionArt artworks={mix.artworks} name={mixCoverName(mix.name, mix.custom)} made size={artSize} />}
      backdrop={collectionBackdrop({ artworks: mix.artworks, special: 'mix' })} />;
  }
  const artworks = section.tracks.slice(0, 8).map(track => track.album?.artwork);
  return <SongList title={section.title} credit="From Home" tracks={section.tracks} context={context} empty={emptyHomeSongs}
    art={<CollectionArt artworks={artworks} name={headingTitle(section.title)} made size={artSize} />}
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
    count={tracks.length ? songCount(tracks) : null}
    buttons={(tracks.length > 0 || extraButtons || more?.length) && <ListButtons title={title} songs={tracks.length > 0} playable={playable}
      play={shuffle => play(shuffle)} enqueue={enqueue} extra={extraButtons} more={more} />}
    tracks={tracks} rowMenu={rowMenu} onPlay={onPlay} empty={<ListEmptyMessage {...empty} />} />;
}
