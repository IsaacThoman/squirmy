import { albumFormat, albumNeedsPreparing, albumNote, releaseSubtitle } from '@squirmy/client-core';
import type { AlbumDetail, MixDetail, PlaybackContext, TrackSummary } from '@squirmy/contracts';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { useWantlistEnabled } from '../../account/AccountProvider';
import { awaitsTrackList } from '../../data/albums';
import { useLibraryActions, useLiked, useLikeFailure, useWanted, useWantFailure } from '../../data/library';
import { useAlbum, useSimilarMix, useUserSettings } from '../../data/queries';
import { useAvailability } from '../../downloads/DownloadsProvider';
import { useBriefFailures } from '../../inlineFeedback';
import { albumActions, albumMixAvailable } from '../../library/albumActions';
import { useCapabilities } from '../../library/capabilities';
import { wantFailure as wantFailureMessage } from '../../library/failures';
import { heartButton } from '../../library/heart';
import { pageHref } from '../../library/links';
import { useStartGuard } from '../../library/pending';
import { albumCollection, albumTypeLabels, useCollectionDim } from '../../library/shared';
import { similarSongsId } from '../../library/similarSongs';
import { songCount } from '../../library/songCount';
import { albumFooter, discHeading } from '../../library/pageText';
import { reportQueued } from '../../library/queued';
import { useOverdue } from '../../library/useOverdue';
import { useAlbumFormats } from '../../library/useAcquireFormats';
import { useVersionPick } from '../../library/useVersionPick';
import { versionFailure, versionsButton } from '../../library/versions';
import { usePlaybackActions } from '../../playback';
import { atmosCapable } from '../../audioFormats';
import { supportedCodecs } from '../../player/engine';
import { Artwork } from '../Artwork';
import { Button, SystemButton } from '../Button';
import { CollectionLockup } from '../CollectionLockup';
import { artworkInk } from '../ink';
import { chosenOption, chosenPlaylist, choicesMenu, rowMenu, useAddToPlaylist, useCollectionMenu, useOpenPage, useOwnPlaylists } from '../menus';
import { Page, QueryPageState } from '../Page';
import { useNavigate } from '../routes';
import { Shelf } from '../Shelf';
import { SongRow } from '../SongRow';
import { SongTile } from '../SongTile';
import { TextCard } from '../TextCard';
import { colors, tv, type } from '../theme';
import { SeeAllTile } from './SeeAllTile';
import { SongCountText } from './TrackListPage';

const coverSize = 800;
/** Songs of the album's Similar songs mix shown in its shelf before See all, as on the phone. */
const similarLimit = 16;

/**
 * An album, as the system's music app lays one out: the cover on the left, and beside it the
 * title, artist, a line of facts, Play, Shuffle, the heart, Versions, the
 * wantlist and More, then the songs. Under them the release date, the count and the label, then
 * the description, the album's other versions, more by its artist, and songs like it.
 */
export function AlbumPage({ id }: { id: string }) {
  const { query: album, checkAgain } = useAlbum(id);
  const { canPlay, offline, viewer } = useAvailability();
  const settings = useUserSettings();
  const capabilities = useCapabilities();
  const formats = useAlbumFormats(capabilities.formatPicker && !offline && !album.isPlaceholderData ? album.data : undefined, viewer);
  const pickVersion = useVersionPick();
  const versionPicks = useStartGuard();
  const versionFailures = useBriefFailures<true>();
  const actions = usePlaybackActions();
  const liked = useLiked('album', id, album.data?.liked);
  const likeFailure = useLikeFailure('album', id);
  const wanted = useWanted(id, album.data?.wanted);
  const wantFailure = useWantFailure(id);
  const wantlist = useWantlistEnabled() && capabilities.wantlist;
  const { setLiked, setWanted } = useLibraryActions();
  const playlists = useOwnPlaylists(capabilities.playlists);
  const addToPlaylist = useAddToPlaylist();
  const openPage = useOpenPage();
  const { tab } = useNavigate();
  const menu = useCollectionMenu();
  const dim = useCollectionDim();
  const link = useCallback((page: Parameters<typeof pageHref>[1], to: string) => pageHref(tab, page, to), [tab]);
  const data = album.data;
  // Other versions and more by the lead artist come with the album (`AlbumDetail.versions`, `moreBy`).
  const otherVersions = useMemo(() => data?.versions.filter(other => other.id !== data.id) ?? [], [data]);
  const [checking, setChecking] = useState(false);
  const lookingUp = !album.isPlaceholderData && awaitsTrackList(data);
  const overdue = useOverdue(lookingUp, id);
  const similar = useSimilarMix({ type: 'album', id }, {
    enabled: Boolean(capabilities.similarAlbum && data && !album.isPlaceholderData && !offline && albumMixAvailable(data, viewer)),
  });

  if (!data) return <QueryPageState query={album} what="this album" />;
  const tracks = data.discs.flatMap(disc => disc.tracks);
  const context: PlaybackContext = { type: 'album', id: data.id, title: data.title };
  // Automatic follows the account's format order, without Dolby Atmos where this device can't decode it.
  const formatOrder = { audioFormats: settings.data?.audioFormats, atmosCapable: atmosCapable(supportedCodecs()) };
  const prepare = !offline && !album.isPlaceholderData && albumNeedsPreparing(data, viewer, formatOrder);
  const play = (shuffle: boolean, start?: number) => actions.playTracks(tracks, { start, shuffle, context, prepare });
  const playable = tracks.some(canPlay);
  const awaiting = album.isPlaceholderData || lookingUp;
  const checkNow = () => {
    setChecking(true);
    void checkAgain().catch(() => undefined).finally(() => setChecking(false));
  };
  // The wantlist is for music this viewer can't play, as on the phone.
  const wants = !offline && wantlist && !awaiting && !playable;
  const toggleWanted = () => setWanted('album', data.id, !wanted, data.title);
  const heart = heartButton(liked, data.title, likeFailure);
  const addRow = () => undefined;
  const rows = albumActions({
    plays: playable, offline, songsKnown: !album.isPlaceholderData && tracks.length > 0, artists: data.artists,
    want: wants ? { wanted, failed: wantFailure !== undefined } : undefined,
  }, {
    play,
    enqueue: placement => {
      if (actions.enqueue(tracks, placement)) reportQueued(data.title, placement);
    },
    openSimilar: capabilities.similarAlbum && albumMixAvailable(data, viewer) ? () => openPage('songs', similarSongsId('album', data.id)) : undefined,
    addToPlaylist: capabilities.playlists ? addRow : undefined,
    setWanted: want => setWanted('album', data.id, want, data.title),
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
  // Which format plays by default, as on the phone; only from the server's answer, and online.
  const versionFailed = versionFailures.failures.has('version');
  const versions = capabilities.formatPicker && !album.isPlaceholderData && !offline && versionsButton(data, { busy: versionPicks.pending('version'), failed: versionFailed }, pick => {
    versionFailures.drop('version');
    versionPicks.run('version', () => pickVersion('album', data.id, pick).catch(() => versionFailures.fail('version', true)));
  }, {
    viewer,
    formats: formats.data?.items,
    formatsError: formats.isError,
    onRetryFormats: () => { void formats.refetch(); },
    ...formatOrder,
  });
  // "Album" goes without saying on an album's page; a single, an EP or a live record says what it is.
  const format = !capabilities.formatPicker || album.isPlaceholderData ? null : albumFormat(data, formatOrder);
  const facts = [data.type !== 'album' && albumTypeLabels[data.type], data.genres[0], data.year, format?.label, albumNote(data, viewer)].filter(Boolean).join(' · ');
  const failure = versionFailed ? versionFailure(data.title) : wantFailure !== undefined ? wantFailureMessage(wantFailure, data.title) : null;
  const similarTracks = capabilities.similarAlbum && similar.data ? similarShown(similar.data, data.id) : [];

  return <Page backdrop={data.artwork ?? null} top={tv.pushedTop}>
    <View style={styles.top}>
      <Artwork artwork={data.artwork} size={coverSize} radius={20} focusEffect={false} style={styles.cover} />
      <View style={styles.side}>
        <Text style={styles.title} numberOfLines={2}>{data.title}</Text>
        <Text style={styles.artist} numberOfLines={1}>{data.artistCredit}</Text>
        {facts ? <Text style={styles.facts} numberOfLines={1}>{facts}</Text> : null}
        <View style={styles.buttons}>
          <SystemButton label="Play" icon="play.fill" prominent disabled={!playable} onPress={() => play(false)} />
          <SystemButton icon="shuffle" accessibilityLabel="Shuffle" disabled={!playable} onPress={() => play(true)} />
          {/* Over the cover's colours the heart keeps the system's white, not the accent; a refused change shows in the error colour. */}
          {!album.isPlaceholderData && <SystemButton icon={heart.icon} tint={heart.failed ? colors.danger : undefined}
            accessibilityLabel={heart.label} onPress={() => setLiked('album', data.id, !liked, data.title)} />}
          {versions && versions.choices && <SystemButton icon={versions.icon} tint={versions.failed ? colors.danger : undefined} accessibilityLabel={versions.label}
            disabled={versions.busy} menu={{ actions: choicesMenu(versions.choices), onAction: choice => chosenOption(choice, versions.choices!)?.onPress() }} />}
          {wants && <SystemButton icon={wantFailure !== undefined ? 'exclamationmark.circle' : wanted ? 'star.fill' : 'star'}
            tint={wantFailure !== undefined ? colors.danger : undefined}
            accessibilityLabel={wanted ? 'Remove from wantlist' : 'Add to wantlist'} onPress={toggleWanted} />}
          <View style={styles.spacer} />
          {more.actions.length > 0 && <SystemButton icon="ellipsis" accessibilityLabel={`More options for ${data.title}`} menu={more} />}
        </View>
        {failure && <Text style={styles.failure}>{failure}</Text>}
        <Tracks album={data} tracks={tracks} awaiting={awaiting && !overdue} overdue={overdue} offline={offline} checking={checking}
          onCheck={checkNow} onPlay={start => play(false, start)} />
        <AlbumFooter album={data} tracks={tracks} />
      </View>
    </View>
    {data.description ? <TextCard label={`About ${data.title}`} text={data.description} lines={6} /> : null}
    {otherVersions.length > 0 && <Shelf title="Other versions" items={otherVersions.map(other => dim(albumCollection(other, link, releaseSubtitle(other))))}
      keyOf={item => item.key} render={item => <CollectionLockup item={item} menu={menu} />} />}
    {data.moreBy && <Shelf title={`More by ${data.moreBy.artist.name}`}
      items={data.moreBy.albums.map(other => dim(albumCollection(other, link, releaseSubtitle(other))))}
      keyOf={item => item.key} render={item => <CollectionLockup item={item} menu={menu} />} />}
    {similar.data && similarTracks.length > 0 && <SimilarSongs mix={similar.data} tracks={similarTracks}
      onSeeAll={() => openPage('songs', similarSongsId('album', data.id))} />}
  </Page>;
}

/** The mix opens on the album's own best-known song, which the page has just listed, so the shelf starts after it. */
function similarShown(mix: MixDetail, albumId: string) {
  return mix.tracks.filter(track => track.album?.id !== albumId).slice(0, similarLimit);
}

/** Songs like the album, as a shelf: a song plays the whole mix from there, and See all opens it. */
function SimilarSongs({ mix, tracks, onSeeAll }: { mix: MixDetail; tracks: readonly TrackSummary[]; onSeeAll: () => void }) {
  const actions = usePlaybackActions();
  const context = { type: 'mix' as const, id: mix.id, title: mix.name };
  return <Shelf<TrackSummary | null> title="Similar songs" items={[...tracks, null]} keyOf={(track, index) => track ? `${track.id}:${index}` : 'see-all'}
    render={track => track
      ? <SongTile track={track} onPlay={() => actions.playTracks(mix.tracks, { start: mix.tracks.indexOf(track), context })} />
      : <SeeAllTile size={tv.tile} onPress={onSeeAll} />} />;
}

function Tracks({ album, tracks, awaiting, overdue, offline, checking, onCheck, onPlay }: {
  album: AlbumDetail; tracks: TrackSummary[]; awaiting: boolean; overdue: boolean; offline: boolean; checking: boolean;
  onCheck: () => void; onPlay: (start: number) => void;
}) {
  const discs = album.discs.filter(disc => disc.tracks.length);
  if (!tracks.length) {
    if (awaiting) return <Text style={styles.note}>Looking up the songs…</Text>;
    // After a minute of looking the page says the songs are late, and offers to check again, as on the phone.
    return <View style={styles.missing}>
      <Text style={styles.missingTitle}>{overdue ? 'Still looking for the songs' : 'No songs listed'}</Text>
      <Text style={styles.note}>{overdue ? 'This is taking longer than usual. They will show up here when they arrive.' : 'The server doesn’t know this album’s songs yet.'}</Text>
      {(overdue || !offline) && (checking ? <ActivityIndicator style={styles.checking} color={artworkInk.secondary} />
        : <Button label="Check again" icon="arrow.clockwise" onPress={onCheck} style={styles.checking} />)}
    </View>;
  }
  let offset = 0;
  return <View style={styles.tracks}>
    {discs.map(disc => {
      const start = offset;
      offset += disc.tracks.length;
      return <View key={disc.disc}>
        {discs.length > 1 && <Text style={styles.disc}>{discHeading(disc)}</Text>}
        {disc.tracks.map((track, index) => <SongRow key={`${track.id}:${index}`} track={track} number={track.position ?? index + 1}
          subtitle={track.artistCredit !== album.artistCredit ? track.artistCredit : undefined}
          menu={{ album: album.id }} onPress={() => onPlay(start + index)} />)}
      </View>;
    })}
  </View>;
}

function AlbumFooter({ album, tracks }: { album: AlbumDetail; tracks: readonly TrackSummary[] }) {
  // The phone's rule: the label's year falls back to the release date's.
  const { date, label } = albumFooter(album);
  if (!date && !tracks.length && !label) return null;
  return <View style={styles.footer}>
    {date && <Text style={styles.footerLine}>{date}</Text>}
    {tracks.length > 0 && <SongCountText text={songCount(tracks, album.durationMs)} style={styles.footerLine} />}
    {label && <Text style={styles.footerLine}>{label}</Text>}
  </View>;
}

const styles = StyleSheet.create({
  top: { flexDirection: 'row', paddingHorizontal: tv.gutter, gap: 80, marginBottom: tv.shelfGap },
  cover: { shadowColor: '#000', shadowOpacity: 0.35, shadowRadius: 30, shadowOffset: { width: 0, height: 20 } },
  side: { flex: 1, paddingTop: 10 },
  // The page is always over the cover's colours, so its words are in the artwork ink.
  title: { ...type.largeTitle, fontSize: 64, color: artworkInk.text },
  artist: { ...type.title2, fontWeight: '500', color: artworkInk.secondary, marginTop: 4 },
  facts: { ...type.callout, color: artworkInk.secondary, marginTop: 14 },
  buttons: { flexDirection: 'row', alignItems: 'center', gap: 24, marginTop: 44, marginBottom: 24 },
  spacer: { flex: 1 },
  failure: { ...type.callout, color: colors.danger, marginTop: -16, marginBottom: 24 },
  status: { ...type.callout, color: artworkInk.secondary, marginTop: -16, marginBottom: 24 },
  tracks: { marginHorizontal: -30 },
  disc: { ...type.headline, color: artworkInk.secondary, marginTop: 20, marginBottom: 14, marginHorizontal: 30 },
  note: { ...type.body, color: artworkInk.secondary, marginTop: 20 },
  missing: { alignItems: 'flex-start', marginTop: 10 },
  missingTitle: { ...type.title3, color: artworkInk.text },
  checking: { marginTop: 28 },
  footer: { marginTop: 44, gap: 6 },
  footerLine: { ...type.callout, color: artworkInk.tertiary },
});
