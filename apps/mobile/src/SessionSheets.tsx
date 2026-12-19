import { fileSection, plural, type SessionMoveResult } from '@squirmy/client-core';
import { type DeviceInfo, type PlaylistSummary, type TrackSummary as Track } from '@squirmy/contracts';
import * as Haptics from 'expo-haptics';
import { useRouter } from 'expo-router';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Platform } from 'react-native';
import { useAccount } from './account/AccountProvider';
import { closeSheet } from './closeSheet';
import { usePlaylistActions, useTrack } from './data/library';
import { useRealtime } from './data/realtime';
import { useCanPlay, useViewer } from './downloads/DownloadsProvider';
import { unavailableReason } from './downloads/model';
import { awaitsTrackList } from './data/albums';
import { useAlbum, useAllPlaylists, useTrackFile, useTrackSonic, useTrackVersions } from './data/queries';
import { useCapabilities } from './library/capabilities';
import { CollectionCover, matches } from './library/shared';
import { creditEntries } from './library/trackActionList';
import { trackActionKey, useRunTrackAction, useTrackActionRunner, useTrackActions } from './library/trackActions';
import { usePlaybackState } from './playback';
import { showRoutePickerAt } from './player/destination';
import { guestCount, useJamRun } from './player/jam';
import { whereItPlays } from './player/session';
import { useAudioRoute } from './player/useAudioRoute';
import { useVolumeSlider } from './player/volume';
import NowPlaying, { OutputSwitcher, SystemVolumeSlider, type WindowRect } from '../modules/now-playing';
import {
  SheetAction, SheetFacts, SheetField, SheetFrame, SheetInfo, SheetLoading, SheetNote, SheetRows, SheetRow, SheetScroll, SheetSlider, SheetSystemVolume, TrackSummary,
} from './SheetUI';
import { analysisRows, trackInfoNote, trackInfoSections, trackVersionRows, versionPickFailure, versionsNote, type VersionRow } from './player/trackInfo';
import { DETACHED_SYMBOL, detachedHeader, hasQueueToBring, moveFailure, separateRows } from './player/detach';
import { announce } from './inlineFeedback';
import { playlistAddFailure } from './library/failures';
import { repeatedAddPrompt } from './library/albumActions';
import { useVersionPick } from './library/useVersionPick';
import { radii, useColors } from './theme';
import { deviceNoun } from './thisDevice';
import { showAlert } from './dialog';
import { titleCase } from './dialogButtons';

const ios = Platform.OS === 'ios';
/** iOS labels are Apple's title case; Android's Material ones keep the sentence case they are written in. */
const label = (text: string) => ios ? titleCase(text) : text;

/** Up to this many playlists the sheet fits them all; beyond, they scroll under a search field. */
const fittingPlaylists = 8;
const playlistListHeight = 392;

function Sheet({ title, children }: { title: string; children?: ReactNode }) {
  const router = useRouter();
  return <SheetFrame title={label(title)} onClose={() => closeSheet(router)}>{children}</SheetFrame>;
}

/**
 * Moving this device out of the session or back (Play Separately, Rejoin): which move waits on
 * the server, and what the last one that failed said. Detaching and rejoining are undone by one
 * press, so neither asks first. The sheet changes to say where the phone now plays, which is
 * the confirmation; a refusal is told in the sheet.
 */
export function useDeviceMoves(detached: boolean) {
  const [moving, setMoving] = useState<'detach' | 'attach' | 'bring' | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // The sheet turns to the other way of playing: what failed in the last one is no longer on screen.
  useEffect(() => setFailure(null), [detached]);
  const move = (run: () => Promise<SessionMoveResult>, kind: 'detach' | 'attach' | 'bring') => {
    if (moving) return;
    void Haptics.selectionAsync();
    setMoving(kind);
    setFailure(null);
    void run().then(result => {
      setMoving(null);
      if (result.ok) return;
      const message = moveFailure(kind === 'detach' ? 'detach' : 'attach', result.error);
      setFailure(message);
      announce(message);
    });
  };
  return { moving, failure, move };
}

export function DeviceSheet() {
  const colors = useColors();
  const { track, devices, output, volume, session, queue, actions, detached, canDetach, allDevices, thisDeviceId, jam, canJam } = usePlaybackState();
  const router = useRouter();
  const [shownVolume, setVolume] = useVolumeSlider(volume, value => actions.setVolume(output.id, value));
  const { moving, failure, move } = useDeviceMoves(detached);
  const { busy, failure: jamFailure, run } = useJamRun();
  // Android's sheets don't stack. The back arrow on the new sheet returns to this one.
  const openJam = () => router.replace({ pathname: '/listen-together', params: { from: 'devices' } });
  const separate = allDevices.filter(device => device.detached && device.id !== thisDeviceId);

  if (detached) {
    return (
      <Sheet title="Playback device">
        <SheetInfo icon={DETACHED_SYMBOL} {...detachedHeader(track, session.playing)} />
        <SheetRows>
          <SheetRow title={label('Rejoin your other devices')} icon="arrow.uturn.backward"
            subtitle="This device’s queue is cleared." busy={moving === 'attach'}
            onPress={() => move(() => actions.attach(), 'attach')} />
          {hasQueueToBring(session, queue) && <SheetRow title={label('Bring this queue with me')} icon="arrow.triangle.merge"
            subtitle="Your other devices switch to what’s playing here" busy={moving === 'bring'}
            onPress={() => move(() => actions.attach({ bringQueue: true }), 'bring')} />}
        </SheetRows>
        {failure && <SheetNote error>{failure}</SheetNote>}
        {output.isThisDevice && (SystemVolumeSlider
          ? <SheetSystemVolume label={`Volume on this ${deviceNoun()}`} />
          : <SheetSlider label={`Volume on this ${deviceNoun()}`} value={shownVolume} onChange={setVolume} />)}
        {output.isThisDevice && <RouteRow />}
        <SeparateDevices devices={separate} />
      </Sheet>
    );
  }

  // Android writes this phone in sentence case inside a phrase ("Volume on this phone"), where
  // its row's name is "This phone"; iOS keeps the name.
  const outputPhrase = Platform.OS === 'android' && output.isThisDevice ? `this ${deviceNoun()}` : output.name;
  return (
    <Sheet title="Playback device">
      <TrackSummary track={track} playing={session.playing}
        subtitle={session.activeDeviceId ? whereItPlays({ ...output, name: outputPhrase }, session.playing ? 'Playing' : 'Paused') : undefined} />
      {devices.length > 0 && <SheetRows>
        {devices.map(device => (
          <SheetRow key={device.id} title={device.name} icon={device.icon}
            // iOS names this device "This iPhone" and marks the one playing; the rest of its line repeats them.
            subtitle={ios && device.isThisDevice && !device.reconnecting ? undefined : device.subtitle}
            selected={device.active}
            color={device.active ? colors.accent : colors.text}
            onPress={() => {
              void Haptics.selectionAsync();
              if (!device.active) actions.transfer(device.id);
            }} />
        ))}
      </SheetRows>}
      {/* This phone's volume is the system's: its own slider, which the side buttons move too. */}
      {/* A device that went away has no volume to set until it is back. */}
      {session.activeDeviceId && !output.reconnecting && (output.isThisDevice && SystemVolumeSlider
        ? <SheetSystemVolume label={`Volume on ${output.name}`} />
        : <SheetSlider label={`Volume on ${outputPhrase}`} value={shownVolume} onChange={setVolume} />)}
      {output.isThisDevice && !output.reconnecting && <RouteRow />}
      {canJam && <SheetRows>
        <SheetRow title={busy ? 'Starting…' : label(jam ? 'Listening together' : 'Listen together')} icon="person.2.fill"
          subtitle={jam ? guestCount(jam) : 'Share a QR code or link so guests can add songs and control playback.'}
          color={jam ? colors.accent : colors.text} busy={Boolean(busy)}
          onPress={() => jam ? openJam() : void run({ action: 'start' }, openJam)} />
      </SheetRows>}
      {jamFailure && <SheetNote error>{jamFailure}</SheetNote>}
      {canDetach && <SheetRows>
        <SheetRow title={label(`Play separately on this ${deviceNoun()}`)} icon={DETACHED_SYMBOL} hint="Your other devices keep their own queue."
          busy={moving === 'detach'} onPress={() => move(() => actions.detach(), 'detach')} />
      </SheetRows>}
      {failure && <SheetNote error>{failure}</SheetNote>}
      <SeparateDevices devices={separate} />
    </Sheet>
  );
}

/**
 * Where this phone's own sound goes: AirPlay, Bluetooth or the speaker, in the system's picker
 * (on Android 14 and later, the system's output switcher). Only while this phone plays; another
 * device's sound is its own business.
 */
export function RouteRow({ bare = false }: { bare?: boolean }) {
  const route = useAudioRoute();
  // Where the row is, so the picker's popover (iPad) points at it.
  const frame = useRef<WindowRect | null>(null);
  if (OutputSwitcher?.isAvailable()) {
    return <SheetRows>
      <SheetRow title={label('Bluetooth and other outputs')} icon="airplay.audio" hint={`Choose where this ${deviceNoun()}’s sound plays`}
        onPress={() => { void OutputSwitcher?.show(); }} />
    </SheetRows>;
  }
  if (!NowPlaying) return null;
  const picker = NowPlaying;
  const row = <SheetRow title="AirPlay and Bluetooth" icon="airplay.audio" subtitle={route ? `Playing through ${route.name}` : undefined}
    hint={`Choose where this ${deviceNoun()}’s sound plays`}
    onFrame={rect => { frame.current = rect; }}
    onPress={() => { void Haptics.selectionAsync(); showRoutePickerAt(picker, frame.current); }} />;
  // `bare`: a row of the section listing the devices (iOS), not a section of its own.
  return bare ? row : <SheetRows>{row}</SheetRows>;
}

/** Devices playing their own queue: not transfer targets, listed so "why didn't the kitchen change?" has an answer. */
export function SeparateDevices({ devices }: { devices: readonly DeviceInfo[] }) {
  if (!devices.length) return null;
  const rows = devices.map(device => <SeparateDevice key={device.id} device={device} />);
  if (ios) return <SheetRows title="Playing Separately">{rows}</SheetRows>;
  return <>
    <SheetNote>Playing separately</SheetNote>
    {rows}
  </>;
}

function SeparateDevice({ device }: { device: DeviceInfo }) {
  const track = useTrack(device.detached?.trackId, device.detached?.albumId);
  const [row] = separateRows([device], '', () => track?.title);
  return row ? <SheetInfo icon={row.icon} title={row.name} subtitle={row.subtitle} /> : null;
}

export function TrackActionSheet({ id, albumId, playlistId, itemId }: { id: string; albumId?: string; playlistId?: string; itemId?: string }) {
  const track = useTrack(id, albumId || null);
  const actions = useTrackActions(track, { playlist: playlistId && itemId ? { id: playlistId, itemId } : undefined });
  const playable = useCanPlay(track);
  const { offline } = useRealtime();
  const viewer = useViewer();
  const run = useRunTrackAction(true);
  if (!track) return <Sheet title="Track options"><SheetLoading label="Loading track options" /></Sheet>;
  return (
    <Sheet title="Track options">
      <TrackSummary track={track} subtitle={!playable ? `${track.artistCredit} · ${unavailableReason(track, offline, viewer)}` : undefined} />
      <SheetRows>
        {/* A submenu's entries are rows of their own here, named with it ("Rating: 4 stars"). */}
        {actions.flatMap(action => action.children?.map(child => ({ ...child, title: `Rating: ${child.title}` })) ?? [action]).map(action =>
          <SheetRow key={trackActionKey(action)} title={action.title} icon={action.icon} selected={action.checked}
            destructive={ios ? action.destructive : undefined} onPress={() => {
            void Haptics.selectionAsync();
            run(action);
          }} />)}
      </SheetRows>
    </Sheet>
  );
}

/**
 * Who wrote, produced and played on a song, from its menu's Credits: each credited artist with
 * their role (and instrument), opening their page. The web shows the same as a submenu.
 */
export function TrackCreditsSheet({ id, albumId }: { id: string; albumId?: string }) {
  const track = useTrack(id, albumId || null);
  const { open } = useTrackActionRunner(true);
  if (!track) return <Sheet title="Credits"><SheetLoading label="Loading credits" /></Sheet>;
  return (
    <Sheet title="Credits">
      <TrackSummary track={track} subtitle={track.artistCredit} />
      <SheetRows>
        {creditEntries(track).map(credit => <SheetRow key={credit.key} title={credit.name}
          subtitle={credit.role} icon="music.mic" onPress={() => {
            void Haptics.selectionAsync();
            open({ id: 'artist', title: credit.name, icon: 'music.mic', page: { page: 'artist', id: credit.artistId } });
          }} />)}
      </SheetRows>
    </Sheet>
  );
}

/**
 * Track info for the song playing: where it plays, its file, how it reaches that device (the
 * file as it is, or a transcode and why) and the normalization applied, then the versions of
 * the song the server holds. The audio facts are the playing device's own report, so a phone
 * controlling a TV says what the TV plays.
 */
export function TrackInfoSheet() {
  const { track, signal, output, session, current } = usePlaybackState();
  const { offline } = useRealtime();
  const capabilities = useCapabilities();
  const where = { signal, output: session.activeDeviceId ? output : null, playing: session.playing, entryState: current?.state ?? null };
  const reported = trackInfoSections(where);
  const file = useTrackFile(track?.id, current?.albumId, { enabled: !signal && !offline }).data;
  const sections = signal || !file ? reported : [...reported, fileSection(file)];
  const note = trackInfoNote(where);
  const sonic = useTrackSonic(capabilities.sonicAnalysis ? track?.id : undefined);
  const analysis = capabilities.sonicAnalysis ? analysisRows(sonic.data) : [];
  return (
    <Sheet title="Track info">
      <TrackSummary track={track} subtitle={track ? [track.artistCredit, track.album?.title].filter(Boolean).join(' · ') : undefined} />
      {sections.map(section => <SheetFacts key={section.title} title={section.title} rows={section.rows} />)}
      {note && <SheetNote>{note}</SheetNote>}
      {/* The song's tempo and key, as the TV shows them, once the server has analysed it. */}
      {analysis.length > 0 && <SheetFacts title="Analysis" rows={analysis} />}
      {current && capabilities.formatPicker && <TrackVersionsSection trackId={current.trackId} albumId={current.albumId ?? null}
        playing={signal?.trackId === current.trackId ? signal.source.versionId ?? undefined : undefined} />}
    </Sheet>
  );
}

/**
 * The versions of the song playing, when the server holds two or more: which one plays by
 * default for this user, on every device, and which one plays now. A pick reaches the song the
 * next time it starts; the play under way goes on. Nothing offline.
 */
function TrackVersionsSection({ trackId, albumId, playing }: { trackId: string; albumId: string | null; playing: string | undefined }) {
  const { offline } = useRealtime();
  const versions = useTrackVersions(trackId, albumId, { enabled: !offline });
  const pickVersion = useVersionPick();
  // The row being picked: it waits for the server with a spinner in place of its check mark.
  const [picking, setPicking] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const open = useOpenRef();
  // Another song started under the sheet: reset in-flight pick and failure from the previous track.
  useEffect(() => {
    setPicking(null);
    setFailure(null);
  }, [trackId]);
  const rows = trackVersionRows(versions.data, { albumId, playing });
  if (offline || !rows.length) return null;
  const choose = (row: VersionRow) => {
    if (picking || row.picked) return;
    void Haptics.selectionAsync();
    setPicking(row.key);
    setFailure(null);
    pickVersion('track', trackId, row.versionId).then(() => {
      if (open.current) setPicking(null);
    }, () => {
      if (!open.current) return;
      setPicking(null);
      setFailure(versionPickFailure);
      announce(versionPickFailure);
    });
  };
  return <>
    <SheetRows title="Versions">
      {rows.map(row => <SheetRow key={row.key} title={row.title} subtitle={row.subtitle} icon={row.icon} selected={row.picked}
        busy={picking === row.key} onPress={() => choose(row)} />)}
    </SheetRows>
    <SheetNote error={Boolean(failure)}>{failure ?? versionsNote}</SheetNote>
  </>;
}

/**
 * The songs a playlist sheet adds: one track, or with no `trackId` every song `albumId` lists,
 * which wait for the album. Undefined until they are known.
 */
function useSongsToAdd(trackId: string | undefined, albumId: string | undefined) {
  const track = useTrack(trackId || null, albumId || null);
  const wholeAlbum = !trackId && albumId ? albumId : '';
  const album = useAlbum(wholeAlbum, { enabled: Boolean(wholeAlbum) }).query.data;
  if (!wholeAlbum) return { songs: track ? [track] : undefined, track, album: undefined };
  const songs = album && !awaitsTrackList(album) ? album.discs.flatMap(disc => disc.tracks) : undefined;
  return { songs, track: undefined, album };
}

/**
 * Opened from a track's or an album's actions: adds the songs to one of the user's playlists,
 * most recently changed first, or to a new one. Many playlists scroll under a search field.
 */
export function AddToPlaylistSheet({ trackId, albumId }: { trackId?: string; albumId?: string }) {
  const router = useRouter();
  const { songs, track, album } = useSongsToAdd(trackId, albumId);
  const { state } = useAccount();
  const userId = state.status === 'signedIn' ? state.user.id : null;
  const list = useAllPlaylists();
  const owned = list.items.filter(playlist => playlist.ownerId === userId || playlist.collaboratorRole);
  const [query, setQuery] = useState('');
  const playlists = usePlaylistActions();
  // The playlist being added to: the sheet waits for the server with a spinner on its row.
  const [adding, setAdding] = useState<string | null>(null);
  // Read by the Alert's buttons too, which keep the render they were made in.
  const sending = useRef(false);
  const [failed, setFailed] = useState<string | null>(null);
  const open = useOpenRef();
  // As in Apple Music, songs the playlist already has are added again only when asked to; for
  // an album, as on web, Skip adds only the others. The sheet stays open while it asks, so
  // another playlist can be chosen instead.
  const ask = (playlist: PlaylistSummary, all: readonly Track[], repeated: readonly Track[]) => {
    const prompt = repeatedAddPrompt(playlist.name, all, repeated);
    if (!prompt) return send(playlist, all, false);
    const there = new Set(repeated.map(song => song.id));
    showAlert(prompt.title, prompt.message, [
      { text: 'Don’t Add', style: 'cancel' },
      ...prompt.skip ? [{ text: prompt.skip, onPress: () => send(playlist, all.filter(song => !there.has(song.id)), false) }] : [],
      { text: 'Add Anyway', onPress: () => send(playlist, all, true) },
    ]);
  };
  // The sheet closes once the server has the songs: the playlist's new count is the confirmation.
  // A refusal is said here, and the sheet stays to try again.
  const send = (playlist: PlaylistSummary, tracks: readonly Track[], anyway: boolean) => {
    if (sending.current) return;
    sending.current = true;
    setAdding(playlist.id);
    setFailed(null);
    playlists.add(playlist, tracks, { anyway }).then(({ skipped }) => {
      sending.current = false;
      if (!open.current) return;
      setAdding(null);
      // The server left out a duplicate the phone didn't know of (its copy of the playlist was
      // old). One song is asked about again; of many, the others are in, which is what was meant.
      if (skipped && tracks.length === 1) ask(playlist, tracks, tracks);
      else closeSheet(router);
    }, () => {
      sending.current = false;
      if (!open.current) return;
      setAdding(null);
      const message = playlistAddFailure(playlist.name);
      setFailed(message);
      announce(message);
    });
  };
  // What the playlist has already is looked up first, with the row's spinner, as on web.
  const add = (playlist: PlaylistSummary) => {
    if (!songs?.length || sending.current) return;
    void Haptics.selectionAsync();
    const known = songs.length === 1 ? playlists.has(playlist.id, songs[0]!.id) : undefined;
    if (known !== undefined) return ask(playlist, songs, known ? songs : []);
    sending.current = true;
    setAdding(playlist.id);
    void playlists.repeated(playlist.id, songs).then(repeated => {
      sending.current = false;
      if (!open.current) return;
      setAdding(null);
      ask(playlist, songs, repeated);
    });
  };
  const create = () => {
    void Haptics.selectionAsync();
    router.replace({ pathname: '/name-playlist', params: {
      mode: 'create', name: album?.title ?? track?.title ?? '', trackId: trackId ?? '', albumId: albumId ?? '',
    } });
  };
  // iOS picks playlists first, then adds to each with the sheet's ✓, as Apple Music does.
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const choose = (playlist: PlaylistSummary) => {
    if (sending.current) return;
    void Haptics.selectionAsync();
    setChosen(current => current.includes(playlist.id) ? current.filter(id => id !== playlist.id) : [...current, playlist.id]);
  };
  // What to add to a playlist that already has some of the songs, asked as `ask` does; null adds nothing.
  const answer = (playlist: PlaylistSummary, all: readonly Track[], repeated: readonly Track[]) =>
    new Promise<{ tracks: readonly Track[]; anyway: boolean } | null>(resolve => {
      const prompt = repeatedAddPrompt(playlist.name, all, repeated);
      if (!prompt) return resolve({ tracks: all, anyway: false });
      const there = new Set(repeated.map(song => song.id));
      showAlert(prompt.title, prompt.message, [
        { text: 'Don’t Add', style: 'cancel', onPress: () => resolve(null) },
        ...prompt.skip ? [{ text: prompt.skip, onPress: () => resolve({ tracks: all.filter(song => !there.has(song.id)), anyway: false }) }] : [],
        { text: 'Add Anyway', onPress: () => resolve({ tracks: all, anyway: true }) },
      ]);
    });
  // One playlist after another; each one done leaves the selection, so trying again after a
  // refusal adds only to the rest. The sheet closes once at least one playlist actually had songs added.
  const addChosen = async () => {
    if (!songs?.length || sending.current || !chosen.length) return;
    void Haptics.selectionAsync();
    sending.current = true;
    setFailed(null);
    let addedAny = false;
    for (const id of chosen) {
      const playlist = owned.find(item => item.id === id);
      if (!playlist) continue;
      setAdding(playlist.id);
      try {
        const known = songs.length === 1 ? playlists.has(playlist.id, songs[0]!.id) : undefined;
        const repeated = known !== undefined ? known ? songs : [] : await playlists.repeated(playlist.id, songs);
        if (!open.current) return;
        const choice = await answer(playlist, songs, repeated);
        if (!open.current) return;
        if (choice?.tracks.length) {
          const { skipped } = await playlists.add(playlist, choice.tracks, { anyway: choice.anyway });
          if (!open.current) return;
          if (skipped && choice.tracks.length === 1 && !choice.anyway) {
            // The server left out a duplicate the phone didn't know of (its copy of the playlist was old).
            const retry = await answer(playlist, choice.tracks, choice.tracks);
            if (!open.current) return;
            if (retry?.tracks.length) {
              await playlists.add(playlist, retry.tracks, { anyway: retry.anyway });
              if (!open.current) return;
              addedAny = true;
            }
          } else {
            addedAny = true;
          }
        }
      } catch {
        sending.current = false;
        if (!open.current) return;
        setAdding(null);
        const message = playlistAddFailure(playlist.name);
        setFailed(message);
        announce(message);
        return;
      }
      setChosen(current => current.filter(item => item !== playlist.id));
    }
    sending.current = false;
    setAdding(null);
    if (open.current && addedAny) closeSheet(router);
  };
  const playlistCover = 40;
  const rows = (items: readonly PlaylistSummary[]) => items.map(playlist => (
    <SheetRow key={playlist.id} title={playlist.name} icon="music.note.list" busy={adding === playlist.id}
      // iOS: the playlist's cover, as the Library shows it, where Android has the symbol.
      cover={ios ? { node: <CollectionCover item={{ artworks: playlist.artworks, special: 'playlist', title: playlist.name }} size={playlistCover} radius={radii.rowCover} />, size: playlistCover } : undefined}
      selected={ios ? chosen.includes(playlist.id) : undefined}
      subtitle={plural(playlist.trackCount, 'song')} onPress={() => ios ? choose(playlist) : add(playlist)} />
  ));
  const many = owned.length > fittingPlaylists;
  const matchingOwned = many ? owned.filter(playlist => matches(query, playlist.name)) : owned;
  return (
    <Sheet title="Add to playlist">
      {/* iOS leads with the playlists, as Apple Music's sheet does: the song is the one its menu was opened on. An album says how many songs it adds. */}
      {album ? <TrackSummary track={undefined} collection={{ title: album.title, artwork: album.artwork }}
        subtitle={songs ? `${album.artistCredit} · ${songs.length} ${songs.length === 1 ? 'song' : 'songs'}` : album.artistCredit} />
        : !ios && <TrackSummary track={track} />}
      {failed && <SheetNote error>{failed}</SheetNote>}
      {/* An album whose songs the server is still looking up has nothing to add yet. */}
      {album && !songs && <SheetNote>Looking up the album’s songs…</SheetNote>}
      {album && songs?.length === 0 && <SheetNote>The server doesn’t know this album’s songs yet.</SheetNote>}
      {many && <SheetField label="Find a playlist" value={query} onChange={setQuery} onSubmit={() => undefined} />}
      <SheetRows>
        <SheetRow title={label('New playlist')} icon="plus" onPress={create} />
        {!ios && !many && rows(owned)}
      </SheetRows>
      {ios && !many && owned.length > 0 && <SheetRows>{rows(owned)}</SheetRows>}
      {list.isPending && !owned.length && <SheetLoading label="Loading playlists" />}
      {many && (matchingOwned.length
        ? <SheetScroll height={playlistListHeight}>{rows(matchingOwned)}</SheetScroll>
        : <SheetNote>No matching playlists.</SheetNote>)}
      {ios && <SheetAction title={chosen.length > 1 ? `Add to ${chosen.length} Playlists` : 'Add'} confirms
        disabled={!chosen.length || !songs?.length || adding !== null} onPress={() => void addChosen()} />}
    </Sheet>
  );
}

/** False once the sheet has closed: closed by hand while the server was answering, it must not close a second time, which would leave the page beneath. */
function useOpenRef() {
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  return open;
}
