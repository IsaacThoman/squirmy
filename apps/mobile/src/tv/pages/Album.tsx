import { albumNote, albumQuality, audioQualityLabel, formatReleaseDate, relatedAlbums, releaseSubtitle } from '@squirmy/client-core';
import type { AlbumDetail, PlaybackContext, TrackSummary } from '@squirmy/contracts';
import { useCallback, useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { awaitsTrackList } from '../../data/albums';
import { loadFailure } from '../../data/errors';
import { useLibraryActions, useLiked } from '../../data/library';
import { useAlbum, useArtist, useSimilarMix } from '../../data/queries';
import { useAvailability } from '../../downloads/DownloadsProvider';
import { albumActions, albumMixAvailable } from '../../library/albumActions';
import { pageHref } from '../../library/links';
import { albumCollection, useCollectionDim } from '../../library/shared';
import { similarSongsId } from '../../library/similarSongs';
import { usePlaybackActions } from '../../playback';
import { AboutCard } from '../AboutCard';
import { Artwork } from '../Artwork';
import { SystemButton } from '../Button';
import { CollectionLockup } from '../CollectionLockup';
import { createInkStyles } from '../ink';
import { chosenPlaylist, rowMenu, useAddToPlaylist, useCollectionMenu, useOpenPage, useOwnPlaylists } from '../menus';
import { Page, PageState } from '../Page';
import { useNavigate } from '../routes';
import { Shelf } from '../Shelf';
import { SeparatedRows } from '../rowSeparators';
import { SongRow } from '../SongRow';
import { tv, tvRadii, type } from '../theme';
import { albumFacts, songCountLine } from './collectionPage';
import { CollectionHeader, HeaderLine } from './CollectionHeader';
import { SimilarSongs } from './SimilarSongs';

const coverSize = 720;

/**
 * An album, as the system's music app lays one out, over its cover's colours: the cover on the
 * left, and beside it the title, artist, a line of facts, its quality, the count of its songs,
 * Play, Shuffle, the heart and More, then the songs. Under them the release date and label and
 * the description; then the album's other versions, more by its artist, and songs like it.
 */
export function AlbumPage({ id }: { id: string }) {
  const { query: album } = useAlbum(id);
  const { canPlay, offline, viewer } = useAvailability();
  const actions = usePlaybackActions();
  const liked = useLiked('album', id, album.data?.liked);
  const { setLiked } = useLibraryActions();
  const playlists = useOwnPlaylists();
  const addToPlaylist = useAddToPlaylist();
  const openPage = useOpenPage();
  const { tab } = useNavigate();
  const menu = useCollectionMenu();
  const dim = useCollectionDim();
  const link = useCallback((page: Parameters<typeof pageHref>[1], to: string) => pageHref(tab, page, to), [tab]);
  const data = album.data;
  const leadId = data?.artists[0]?.id;
  const lead = useArtist(leadId ?? '', { enabled: Boolean(leadId), poll: false });
  const leadData = lead.isPlaceholderData ? undefined : lead.data;
  const related = useMemo(() => data ? relatedAlbums(data, leadData) : { versions: [], more: [] }, [data, leadData]);
  // Songs like the album, at the end of its page: its Similar songs mix, made by the server at most once a day.
  const similar = useSimilarMix({ type: 'album', id }, {
    enabled: Boolean(data && !album.isPlaceholderData && !offline && albumMixAvailable(data, viewer)),
  });

  if (!data) {
    if (album.isError) return <PageState message={loadFailure(album.error).description} onRetry={() => void album.refetch()} />;
    return <PageState loading />;
  }
  const tracks = data.discs.flatMap(disc => disc.tracks);
  const context: PlaybackContext = { type: 'album', id: data.id, title: data.title };
  const play = (shuffle: boolean, start?: number) => actions.playTracks(tracks, { start, shuffle, context });
  const playable = tracks.some(canPlay);
  const looking = album.isPlaceholderData || awaitsTrackList(data);
  const addRow = () => undefined;
  const rows = albumActions({
    plays: playable, offline, songsKnown: tracks.length > 0, artists: data.artists,
  }, {
    play,
    enqueue: placement => actions.enqueue(tracks, placement),
    openSimilar: albumMixAvailable(data, viewer) ? () => openPage('songs', similarSongsId('album', data.id)) : undefined,
    addToPlaylist: addRow,
    goToArtist: index => openPage('artist', data.artists[index]!.id),
  // Play, Shuffle and the heart have buttons of their own.
  }).slice(playable ? 2 : 0);
  const more = {
    actions: rowMenu(rows, playlists, addRow),
    onAction: (choice: string) => {
      const playlist = chosenPlaylist(choice, playlists);
      if (playlist) return addToPlaylist(playlist, tracks, `“${data.title}”`);
      rows[Number(choice)]?.onPress();
    },
  };
  const quality = album.isPlaceholderData ? null : albumQuality(data);
  const note = albumNote(data, viewer);

  return <Page backdrop={data.artwork ?? null} top={tv.pushedTop}>
    <View style={styles.top}>
      <Artwork artwork={data.artwork} size={coverSize} radius={tvRadii.heroCover} focusEffect={false} style={styles.cover} />
      <View style={styles.side}>
        <CollectionHeader title={data.title} credit={data.artistCredit} facts={albumFacts(data)}
          details={<>
            {quality && <HeaderLine icon="waveform" text={audioQualityLabel(quality)} />}
            {note && <HeaderLine text={note} />}
          </>}
          count={songCountLine(tracks, { durationMs: data.durationMs })}
          buttons={<>
            <SystemButton label="Play" icon="play.fill" prominent disabled={!playable} onPress={() => play(false)} />
            <SystemButton icon="shuffle" accessibilityLabel="Shuffle" disabled={!playable} onPress={() => play(true)} />
            {/* Filled or not says whether it is saved; over the cover's colours it keeps the system's white, not the accent. */}
            {!album.isPlaceholderData && <SystemButton icon={liked ? 'heart.fill' : 'heart'}
              accessibilityLabel={liked ? 'Remove from library' : 'Save to library'} onPress={() => setLiked('album', data.id, !liked, data.title)} />}
            <View style={styles.spacer} />
            {more.actions.length > 0 && <SystemButton icon="ellipsis" accessibilityLabel={`More options for ${data.title}`} menu={more} />}
          </>} />
        <Tracks album={data} tracks={tracks} looking={looking} onPlay={start => play(false, start)} />
        <AlbumFooter album={data} />
        {data.description ? <AboutCard label={`About ${data.title}`} text={data.description} lines={3} style={styles.description} /> : null}
      </View>
    </View>
    {related.versions.length > 0 && <Shelf title="Other versions" items={related.versions.map(other => dim(albumCollection(other, link, releaseSubtitle(other))))}
      keyOf={item => item.key} render={item => <CollectionLockup item={item} menu={menu} />} />}
    {related.more.length > 0 && leadData && <Shelf title={`More by ${leadData.name}`}
      items={related.more.map(other => dim(albumCollection(other, link, releaseSubtitle(other))))}
      keyOf={item => item.key} render={item => <CollectionLockup item={item} menu={menu} />} />}
    {similar.data && <SimilarSongs mix={similar.data} albumId={data.id} onSeeAll={() => openPage('songs', similarSongsId('album', data.id))} />}
  </Page>;
}

function Tracks({ album, tracks, looking, onPlay }: { album: AlbumDetail; tracks: TrackSummary[]; looking: boolean; onPlay: (start: number) => void }) {
  const styles = useInkStyles();
  const discs = album.discs.filter(disc => disc.tracks.length);
  if (!tracks.length) {
    return <Text style={styles.note}>{looking ? 'Looking up the songs…' : 'The server doesn’t know this album’s songs yet.'}</Text>;
  }
  let offset = 0;
  return <View style={styles.tracks}>
    {discs.map(disc => {
      const start = offset;
      offset += disc.tracks.length;
      return <View key={disc.disc}>
        {discs.length > 1 && <Text style={styles.disc}>{disc.title ? `Disc ${disc.disc} · ${disc.title}` : `Disc ${disc.disc}`}</Text>}
        <SeparatedRows>
          {disc.tracks.map((track, index) => <SongRow key={`${track.id}:${index}`} track={track} number={track.position ?? index + 1} index={index}
            subtitle={track.artistCredit !== album.artistCredit ? track.artistCredit : undefined}
            menu={{ album: album.id }} onPress={() => onPlay(start + index)} />)}
        </SeparatedRows>
      </View>;
    })}
  </View>;
}

/** Under the songs, as on a record's back: when it came out, and who put it out. The count is in the header. */
function AlbumFooter({ album }: { album: Pick<AlbumDetail, 'releaseDate' | 'year' | 'label'> }) {
  const styles = useInkStyles();
  const date = album.releaseDate ? formatReleaseDate(album.releaseDate) : null;
  const year = album.year ?? (album.releaseDate ? Number(album.releaseDate.slice(0, 4)) || null : null);
  const label = album.label ? ['℗', year, album.label].filter(Boolean).join(' ') : null;
  if (!date && !label) return null;
  return <View style={styles.footer}>
    {date && <Text style={styles.footerLine}>{date}</Text>}
    {label && <Text style={styles.footerLine}>{label}</Text>}
  </View>;
}

const styles = StyleSheet.create({
  top: { flexDirection: 'row', paddingHorizontal: tv.gutter, gap: 80, marginBottom: tv.shelfGap },
  cover: { shadowColor: '#000', shadowOpacity: 0.35, shadowRadius: 30, shadowOffset: { width: 0, height: 20 } },
  side: { flex: 1, paddingTop: 10 },
  spacer: { flex: 1 },
  description: { marginTop: 36 },
});

// What is drawn over the cover's backdrop takes the artwork ink.
const useInkStyles = createInkStyles(ink => StyleSheet.create({
  tracks: { marginHorizontal: -30, marginTop: 36 },
  disc: { ...type.headline, color: ink.secondary, marginTop: 28, marginBottom: 8, marginHorizontal: 30 },
  note: { ...type.body, color: ink.secondary, marginTop: 36 },
  footer: { marginTop: 44, gap: 6 },
  footerLine: { ...type.callout, fontWeight: '400', color: ink.secondary },
}));
