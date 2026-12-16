import { PLAYLIST_NAME_MAX_LENGTH, type PlaylistSummary, type TrackSummary } from '@squirmy/contracts';
import * as Haptics from 'expo-haptics';
import { useEffect, useRef, useState } from 'react';
import { Alert } from 'react-native';
import { useCloseOwnSheet } from '../closeSheet';
import { awaitsTrackList } from '../data/albums';
import { usePlaylistActions, useTrack, useTrackStore } from '../data/library';
import { useAlbum } from '../data/queries';
import { useRealtime } from '../data/realtime';
import { usePageLinks } from './links';
import { useRouter } from 'expo-router';

/*
 * iPhone and iPad: naming a playlist is a system alert with a text field, as iOS renames and
 * names a folder or a list, rather than a sheet holding one field. The route stays (`/name-playlist`,
 * opened from the Library's +, a playlist's Rename and Add to Playlist's New Playlist), and draws
 * nothing itself: a transparent screen that shows the alert and closes when it is done. Android
 * keeps its sheet (TrackSheets.tsx).
 */

/**
 * How long a submitted name waits for a song or album tracklist that is still loading before
 * showing a failure alert so the invisible modal route never traps touches indefinitely.
 */
export const SONG_LOAD_TIMEOUT_MS = 10_000;

type Props = { mode: 'create' | 'rename'; id?: string; name?: string; trackId?: string; albumId?: string; initialTracks?: TrackSummary[] };

export function NamePlaylistPrompt({ mode, id, name, trackId, albumId, initialTracks }: Props) {
  const close = useCloseOwnSheet();
  const router = useRouter();
  const link = usePageLinks();
  const playlists = usePlaylistActions();
  const trackStore = useTrackStore();
  const { offline } = useRealtime();
  const track = useTrack(trackId || null, albumId || null);
  const wholeAlbum = !trackId && albumId ? albumId : '';
  const albumState = useAlbum(wholeAlbum, { enabled: Boolean(wholeAlbum) });
  const albumQuery = albumState.query;
  const album = albumQuery.data;
  const albumReady = Boolean(album) && !albumQuery.isPlaceholderData && !awaitsTrackList(album);
  // The songs to start the playlist with: one, an album's (once the server has them), or none.
  // Undefined while a chosen track or album has not loaded yet.
  const songs = initialTracks ?? (wholeAlbum
    ? albumReady ? album!.discs.flatMap(disc => disc.tracks) : undefined
    : trackId
      ? track ? [track] : undefined
      : []);
  const withSongs = Boolean(initialTracks || trackId || albumId);
  const albumFetching = albumQuery.isFetching || albumQuery.fetchStatus === 'fetching';
  const albumFailed = Boolean(wholeAlbum) && songs === undefined && (albumQuery.fetchStatus === 'paused' || (albumQuery.isError && !albumFetching));
  const songsFailed = withSongs && songs === undefined && (offline || albumFailed);
  const retrySongs = () => {
    if (wholeAlbum) void albumState.checkAgain();
    else if (trackId) trackStore.refresh(trackId, albumId || null);
  };
  const live = useRef({ songs, songsFailed, retrySongs, playlists, close, link, router });
  live.current = { songs, songsFailed, retrySongs, playlists, close, link, router };
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // Made, but the songs not added to it: trying again adds them to this one rather than making another.
  const created = useRef<PlaylistSummary | null>(null);
  // A name given before a song or album's songs had loaded, saved once they have.
  const [pending, setPending] = useState<string | null>(null);
  const asked = useRef(false);

  const failSongs = (trimmed: string) => {
    if (!mounted.current) return;
    Alert.alert(
      wholeAlbum ? 'Couldn’t Load the Album’s Songs' : 'Couldn’t Load the Song',
      'Check your connection and try again.',
      [
        { text: 'Cancel', style: 'cancel', onPress: () => live.current.close() },
        {
          text: 'Try Again',
          isPreferred: true,
          onPress: () => {
            live.current.retrySongs();
            ask(trimmed);
          },
        },
      ],
    );
  };

  const save = (value: string) => {
    const { playlists, link, router } = live.current;
    const trimmed = value.trim().slice(0, PLAYLIST_NAME_MAX_LENGTH);
    void Haptics.selectionAsync();
    const fail = (title: string, message: string) => () => {
      if (!mounted.current) return;
      Alert.alert(title, message, [
        { text: 'Cancel', style: 'cancel', onPress: () => live.current.close() },
        { text: 'Try Again', isPreferred: true, onPress: () => ask(trimmed) },
      ]);
    };
    if (mode === 'rename' && id) {
      playlists.rename(id, trimmed).then(
        () => { if (mounted.current) live.current.close(); },
        fail('Couldn’t Rename the Playlist', 'Check your connection and try again.'),
      );
      return;
    }
    const currentSongs = live.current.songs;
    if (withSongs && currentSongs === undefined) {
      if (live.current.songsFailed) {
        failSongs(trimmed);
        return;
      }
      setPending(trimmed);
      return;
    }
    const made = created.current ? Promise.resolve(created.current) : playlists.create(trimmed).then(playlist => {
      created.current = playlist;
      return playlist;
    });
    made.then(playlist => {
      const added = currentSongs?.length ? playlists.add(playlist, currentSongs) : Promise.resolve();
      added.then(() => {
        if (!mounted.current) return;
        live.current.close();
        // Made from the Library, the new playlist opens, ready for songs; made while adding songs, the person stays where they were.
        if (!withSongs) router.navigate(link('playlist', playlist.id));
      }, fail(`Made “${playlist.name}”`, `Couldn’t add ${currentSongs?.length === 1 ? 'the song' : 'the songs'} to it. Try again.`));
    }, fail('Couldn’t Create the Playlist', 'Check your connection and try again.'));
  };

  const ask = (value: string) => {
    if (!mounted.current) return;
    const rename = mode === 'rename';
    Alert.prompt(rename ? 'Rename Playlist' : 'New Playlist', undefined, [
      { text: 'Cancel', style: 'cancel', onPress: () => live.current.close() },
      {
        text: rename ? 'Save' : 'Create', isPreferred: true,
        onPress: (text?: string) => (text?.trim() && !(rename && text.trim() === name) ? save(text) : live.current.close()),
      },
    ], 'plain-text', value);
  };

  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    // A new playlist is named after the song by default, and a song's title can be longer than a name may be.
    ask((name ?? '').slice(0, PLAYLIST_NAME_MAX_LENGTH));
    // Asked once, as the screen appears.
  }, []);

  // The chosen song or album's songs arrived after its name was given: make the playlist now.
  useEffect(() => {
    if (pending === null || songs === undefined) return;
    const value = pending;
    setPending(null);
    save(value);
  }, [pending, songs]);

  // Loading failed or paused offline while waiting for songs: show the failure alert instead of trapping touches.
  useEffect(() => {
    if (pending === null || songs !== undefined || !songsFailed) return;
    const value = pending;
    setPending(null);
    failSongs(value);
  }, [pending, songs, songsFailed]);

  // Bound how long the invisible route waits for a stalled track or album lookup.
  useEffect(() => {
    if (pending === null || songs !== undefined || songsFailed) return;
    const timer = setTimeout(() => {
      const value = pending;
      setPending(null);
      failSongs(value);
    }, SONG_LOAD_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [pending, songs, songsFailed]);

  return null;
}
