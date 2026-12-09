import { PLAYLIST_NAME_MAX_LENGTH, type PlaylistSummary } from '@squirmy/contracts';
import * as Haptics from 'expo-haptics';
import { useEffect, useRef } from 'react';
import { Alert } from 'react-native';
import { useCloseOwnSheet } from '../closeSheet';
import { usePlaylistActions, useTrack } from '../data/library';
import { useAlbum } from '../data/queries';
import { awaitsTrackList } from '../data/albums';
import { usePageLinks } from './links';
import { useRouter } from 'expo-router';

/*
 * iPhone and iPad: naming a playlist is a system alert with a text field, as iOS renames and
 * names a folder or a list, rather than a sheet holding one field. The route stays (`/name-playlist`,
 * opened from the Library's +, a playlist's Rename and Add to Playlist's New Playlist), and draws
 * nothing itself: a transparent screen that shows the alert and closes when it is done. Android
 * keeps its sheet (TrackSheets.tsx).
 */

type Props = { mode: 'create' | 'rename'; id?: string; name?: string; trackId?: string; albumId?: string };

export function NamePlaylistPrompt({ mode, id, name, trackId, albumId }: Props) {
  const close = useCloseOwnSheet();
  const router = useRouter();
  const link = usePageLinks();
  const playlists = usePlaylistActions();
  const track = useTrack(trackId || null, albumId || null);
  const wholeAlbum = !trackId && albumId ? albumId : '';
  const album = useAlbum(wholeAlbum, { enabled: Boolean(wholeAlbum) }).query.data;
  // The songs to start the playlist with: one, an album's (once the server has them), or none.
  const songs = wholeAlbum ? album && !awaitsTrackList(album) ? album.discs.flatMap(disc => disc.tracks) : undefined : track ? [track] : [];
  const withSongs = Boolean(trackId || albumId);
  const live = useRef({ songs, playlists, close, link, router });
  live.current = { songs, playlists, close, link, router };
  // Made, but the songs not added to it: trying again adds them to this one rather than making another.
  const created = useRef<PlaylistSummary | null>(null);
  // A name given before an album's songs had loaded, saved once they have.
  const pending = useRef<string | null>(null);
  const asked = useRef(false);

  const save = (value: string) => {
    const { playlists, close, link, router } = live.current;
    const trimmed = value.trim().slice(0, PLAYLIST_NAME_MAX_LENGTH);
    void Haptics.selectionAsync();
    const fail = (title: string, message: string) => () => Alert.alert(title, message, [
      { text: 'Cancel', style: 'cancel', onPress: close },
      { text: 'Try Again', isPreferred: true, onPress: () => ask(trimmed) },
    ]);
    if (mode === 'rename' && id) {
      playlists.rename(id, trimmed).then(close, fail('Couldn’t Rename the Playlist', 'Check your connection and try again.'));
      return;
    }
    const songs = live.current.songs;
    if (withSongs && songs === undefined) {
      pending.current = trimmed;
      return;
    }
    const made = created.current ? Promise.resolve(created.current) : playlists.create(trimmed).then(playlist => {
      created.current = playlist;
      return playlist;
    });
    made.then(playlist => {
      const added = songs?.length ? playlists.add(playlist, songs) : Promise.resolve();
      added.then(() => {
        close();
        // Made from the Library, the new playlist opens, ready for songs; made while adding songs, the person stays where they were.
        if (!withSongs) router.navigate(link('playlist', playlist.id));
      }, fail(`Made “${playlist.name}”`, `Couldn’t add ${songs?.length === 1 ? 'the song' : 'the songs'} to it. Try again.`));
    }, fail('Couldn’t Create the Playlist', 'Check your connection and try again.'));
  };

  const ask = (value: string) => {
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

  // An album's songs arrived after its name was given: make the playlist now.
  useEffect(() => {
    if (pending.current !== null && songs !== undefined) {
      const value = pending.current;
      pending.current = null;
      save(value);
    }
  }, [songs]);

  return null;
}
