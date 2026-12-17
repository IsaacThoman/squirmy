import { albumFormat, albumNeedsPreparing, albumNote, releaseSubtitle } from '@squirmy/client-core';
import type { AlbumDetail, MixDetail, PlaybackContext, TrackSummary } from '@squirmy/contracts';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, Text, View } from 'react-native';
import { useWantlistEnabled } from '../../account/AccountProvider';
import { awaitsTrackList } from '../../data/albums';
import { useLibraryActions, useLiked, useLikeFailure, useWanted, useWantFailure } from '../../data/library';
import { useAlbum, useSimilarMix, useUserSettings } from '../../data/queries';
import { useAvailability } from '../../downloads/DownloadsProvider';
import { useBriefFailures } from '../../inlineFeedback';
import { albumActions, albumMixAvailable } from '../../library/albumActions';
import { wantFailure as wantFailureMessage } from '../../library/failures';
import { pageHref } from '../../library/links';
import { useStartGuard } from '../../library/pending';
import { albumCollection, albumTypeLabels, useCollectionDim } from '../../library/shared';
import { similarSongsId } from '../../library/similarSongs';
import { albumFooter, discHeading } from '../../library/pageText';
import { reportQueued } from '../../library/queued';
import { useOverdue } from '../../library/useOverdue';
import { useAlbumFormats } from '../../library/useAcquireFormats';
import { useVersionPick } from '../../library/useVersionPick';
import { versionFailure, versionsButton } from '../../library/versions';
import { usePlaybackActions } from '../../playback';
import { atmosCapable } from '../../audioFormats';
import { supportedCodecs } from '../../player/engine';
import { Icon } from '../../ui';
import { Focusable } from '../Focusable';
import { genreTitle } from '../format';
import { FormatPill } from '../FormatPill';
import { Artwork } from '../Artwork';
import { Button, SystemButton } from '../Button';
import { CollectionLockup } from '../CollectionLockup';
import { artworkInk } from '../ink';
import { chosenOption, chosenPlaylist, choicesMenu, rowMenu, useAddToPlaylist, useCollectionMenu, useOpenPage, useOwnPlaylists } from '../menus';
import { QueryPageState } from '../Page';
import { useNavigate } from '../routes';
import { DetailShelf } from './CollectionGrid';
import { SongRow } from '../SongRow';
import { SongTile } from '../SongTile';
import { colors, tv, type } from '../theme';
import { SeeAllTile } from './SeeAllTile';
import { artSize, SaveButton, trackFacts, TrackStagePage } from './TrackListPage';

/** Songs of the album's Similar songs mix shown in its shelf before See all, as on the phone. */
const similarLimit = 16;

export function AlbumPage({ id }: { id: string }) {
  const { query: album, checkAgain } = useAlbum(id);
  const { canPlay, offline, viewer } = useAvailability();
  const settings = useUserSettings();
  const formats = useAlbumFormats(!offline && !album.isPlaceholderData ? album.data : undefined, viewer);
  const pickVersion = useVersionPick();
  const versionPicks = useStartGuard();
  const versionFailures = useBriefFailures<true>();
  const actions = usePlaybackActions();
  const liked = useLiked('album', id, album.data?.liked);
  const likeFailure = useLikeFailure('album', id);
  const wanted = useWanted(id, album.data?.wanted);
  const wantFailure = useWantFailure(id);
  const wantlist = useWantlistEnabled();
  const { setLiked, setWanted } = useLibraryActions();
  const playlists = useOwnPlaylists();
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
    enabled: Boolean(data && !album.isPlaceholderData && !offline && albumMixAvailable(data, viewer)),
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
    void checkAgain().finally(() => setChecking(false));
  };
  // The wantlist is for music this viewer can't play, as on the phone.
  const wants = !offline && wantlist && !awaiting && !playable;
  const addRow = () => undefined;
  const rows = albumActions({
    plays: playable, offline, songsKnown: !album.isPlaceholderData && tracks.length > 0, artists: data.artists,
    want: wants ? { wanted, failed: wantFailure !== undefined } : undefined,
  }, {
    play,
    enqueue: placement => {
      if (actions.enqueue(tracks, placement)) reportQueued(data.title, placement);
    },
    openSimilar: albumMixAvailable(data, viewer) ? () => openPage('songs', similarSongsId('album', data.id)) : undefined,
    addToPlaylist: addRow,
    setWanted: want => setWanted('album', data.id, want, data.title),
    goToArtist: index => openPage('artist', data.artists[index]!.id),
  // Play, Shuffle and the heart have buttons of their own.
  }).slice(playable ? 2 : 0);
  // Which format plays by default, as on the phone; only from the server's answer, and online.
  const versionFailed = versionFailures.failures.has('version');
  const versions = !album.isPlaceholderData && !offline && versionsButton(data, { busy: versionPicks.pending('version'), failed: versionFailed }, pick => {
    versionFailures.drop('version');
    versionPicks.run('version', () => pickVersion('album', data.id, pick).catch(() => versionFailures.fail('version', true)));
  }, {
    viewer,
    formats: formats.data?.items,
    formatsError: formats.isError,
    onRetryFormats: () => { void formats.refetch(); },
    ...formatOrder,
  });
  const menuActions = rowMenu(rows, playlists, addRow);
  if (versions && versions.choices) menuActions.push({
    id: 'versions', title: 'Audio Versions', image: versions.icon, disabled: versions.busy, children: choicesMenu(versions.choices),
  });
  const more = {
    actions: menuActions,
    onAction: (choice: string) => {
      const playlist = chosenPlaylist(choice, playlists);
      if (playlist) return addToPlaylist(playlist, tracks, `“${data.title}”`);
      const option = versions && versions.choices && chosenOption(choice, versions.choices);
      if (option) return option.onPress();
      rows[Number(choice)]?.onPress();
    },
  };
  // "Album" goes without saying on an album's page; a single, an EP or a live record says what it is.
  const format = album.isPlaceholderData ? null : albumFormat(data, formatOrder);
  const facts = [data.type !== 'album' && albumTypeLabels[data.type], data.year, data.genres[0] && genreTitle(data.genres[0]),
    trackFacts(tracks, data.durationMs)].filter(Boolean).join(' · ');
  const availability = albumNote(data, viewer);
  const artist = data.artists[0];
  const notes = data.description?.trim();
  const failure = versionFailed ? versionFailure(data.title) : wantFailure !== undefined ? wantFailureMessage(wantFailure, data.title) : null;
  const similarTracks = similar.data ? similarShown(similar.data, data.id) : [];

  return <TrackStagePage backdrop={data.artwork ?? null}
    art={<Artwork artwork={data.artwork} size={artSize} radius={20} focusEffect={false} style={styles.cover} />}
    below={<>
      {otherVersions.length > 0 && <DetailShelf title="Other Versions" items={otherVersions.map(other => dim(albumCollection(other, link, releaseSubtitle(other))))}
        keyOf={item => item.key} render={item => <CollectionLockup item={item} menu={menu} />} />}
      {data.moreBy && <DetailShelf title={`More by ${data.moreBy.artist.name}`}
        items={data.moreBy.albums.map(other => dim(albumCollection(other, link, releaseSubtitle(other))))}
        keyOf={item => item.key} render={item => <CollectionLockup item={item} menu={menu} />} />}
      {similar.data && similarTracks.length > 0 && <SimilarSongs mix={similar.data} tracks={similarTracks}
        onSeeAll={() => openPage('songs', similarSongsId('album', data.id))} />}
    </>}>
    <View style={styles.side}>
      <Text accessibilityRole="header" style={styles.title} numberOfLines={2}>{data.title}</Text>
      {artist ? <Focusable accessibilityRole="button" accessibilityLabel={`Go to ${artist.name}`} style={styles.artistLink}
        scale={1.03} onPress={() => openPage('artist', artist.id)}
        liftStyle={({ focused }) => [styles.credit, focused && styles.focused]}>
        {({ focused }) => <>
          <Text style={[styles.artist, focused && styles.focusedText]} numberOfLines={1}>{data.artistCredit || artist.name}</Text>
          <Icon name="chevron.right" size={24} color={focused ? colors.onFocused : artworkInk.secondary} />
        </>}
      </Focusable> : <Text style={styles.artist} numberOfLines={1}>{data.artistCredit}</Text>}
      {(facts || format) ? <View style={styles.meta}>
        {facts ? <Text style={styles.facts} numberOfLines={2}>{facts}</Text> : null}
        <FormatPill format={format} />
      </View> : null}
      {availability && <Text style={styles.note}>{availability}</Text>}
      {notes ? <View style={styles.notes}>
        <Text style={styles.preview} numberOfLines={2}>{notes}</Text>
        <Focusable accessibilityRole="button" accessibilityLabel={`More about ${data.title}`} onPress={() => Alert.alert(data.title, notes)}
          liftStyle={({ focused }) => [styles.more, focused && styles.focused]}>
          {({ focused }) => <Text style={[type.bodyStrong, focused && styles.focusedText]}>More</Text>}
        </Focusable>
      </View> : null}
      <View style={styles.buttons}>
        <SystemButton label="Play" icon="play.fill" prominent disabled={!playable} onPress={() => play(false)} />
        <SystemButton icon="shuffle" accessibilityLabel="Shuffle" disabled={!playable} onPress={() => play(true)} />
        {!album.isPlaceholderData && <SaveButton liked={liked} name={data.title} failure={likeFailure}
          onPress={() => setLiked('album', data.id, !liked, data.title)} />}
        {more.actions.length > 0 && <SystemButton icon="ellipsis" accessibilityLabel={`More options for ${data.title}`} menu={more} />}
      </View>
      {failure && <Text style={styles.failure}>{failure}</Text>}
      <Tracks album={data} tracks={tracks} awaiting={awaiting && !overdue} overdue={overdue} offline={offline} checking={checking}
        onCheck={checkNow} onPlay={start => play(false, start)} />
      <AlbumFooter album={data} />
    </View>
  </TrackStagePage>;
}

/** The mix opens on the album's own best-known song, which the page has just listed, so the shelf starts after it. */
function similarShown(mix: MixDetail, albumId: string) {
  return mix.tracks.filter(track => track.album?.id !== albumId).slice(0, similarLimit);
}

/** Songs like the album, as a shelf: a song plays the whole mix from there, and See all opens it. */
function SimilarSongs({ mix, tracks, onSeeAll }: { mix: MixDetail; tracks: readonly TrackSummary[]; onSeeAll: () => void }) {
  const actions = usePlaybackActions();
  const context = { type: 'mix' as const, id: mix.id, title: mix.name };
  return <DetailShelf<TrackSummary | null> title="Similar Songs" items={[...tracks, null]} keyOf={track => track?.id ?? 'see-all'}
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

function AlbumFooter({ album }: { album: AlbumDetail }) {
  // The phone's rule: the label's year falls back to the release date's.
  const { date, label } = albumFooter(album);
  if (!date && !label) return null;
  return <View style={styles.footer}>
    {date && <Text style={styles.footerLine}>{date}</Text>}
    {label && <Text style={styles.footerLine}>{label}</Text>}
  </View>;
}

const styles = StyleSheet.create({
  cover: { shadowColor: '#000', shadowOpacity: 0.35, shadowRadius: 30, shadowOffset: { width: 0, height: 20 } },
  side: { paddingTop: 10, paddingHorizontal: 30 },
  title: { ...type.collectionTitle, color: artworkInk.text },
  artistLink: { alignSelf: 'flex-start', maxWidth: '100%', marginLeft: -16, marginTop: 4 },
  credit: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 6, borderRadius: 32 },
  artist: { ...type.title3, fontWeight: '500', flexShrink: 1, color: artworkInk.secondary },
  focused: { backgroundColor: colors.focused },
  focusedText: { color: colors.onFocused },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 16, marginTop: 10 },
  facts: { ...type.body, flexShrink: 1, color: artworkInk.secondary },
  notes: { flexDirection: 'row', alignItems: 'center', gap: 24, marginTop: 22 },
  more: { paddingHorizontal: 26, paddingVertical: 12, borderRadius: 32, backgroundColor: colors.platter },
  preview: { ...type.body, flex: 1, lineHeight: 36, color: artworkInk.secondary },
  buttons: { flexDirection: 'row', alignItems: 'center', gap: 24, marginTop: 36, marginBottom: 28 },
  failure: { ...type.callout, color: colors.danger, marginTop: -16, marginBottom: 24 },
  tracks: { marginHorizontal: -30 },
  disc: { ...type.headline, color: artworkInk.secondary, marginTop: 28, marginBottom: 8, marginHorizontal: 30 },
  note: { ...type.body, color: artworkInk.secondary, marginTop: 20 },
  missing: { alignItems: 'flex-start', marginTop: 10 },
  missingTitle: { ...type.title3, color: artworkInk.text },
  checking: { marginTop: 28 },
  footer: { marginTop: 44, gap: 6 },
  footerLine: { ...type.callout, color: artworkInk.tertiary },
});
