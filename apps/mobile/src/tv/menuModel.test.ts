import type { PlaylistSummary, TrackSummary } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import { sleepTimerChoices } from '@squirmy/client-core';
import type { TrackAction } from '../library/trackActionList';
import {
  choicesMenu, chosenCredit, chosenOption, chosenPlaylist, chosenSleepTimer, creditsSubmenu,
  libraryActionLabel, nowPlayingMenu, playlistSubmenu, rowMenu, sleepTimerSubmenu, trackMenuEntry,
  tvMenuTitle, tvTrackActions, tvTrackMenuEntries,
} from './menuModel';

const playlist = (id: string, name: string) => ({ id, name }) as PlaylistSummary;

describe('tvMenuTitle & libraryActionLabel', () => {
  it('formats TV menu labels in Title Case while preserving names and sentences', () => {
    expect(tvMenuTitle('Play next')).toBe('Play Next');
    expect(tvMenuTitle('Add to queue')).toBe('Add to Queue');
    expect(tvMenuTitle('Save to library')).toBe('Save to Library');
    expect(tvMenuTitle('Remove from library')).toBe('Remove from Library');
    expect(tvMenuTitle('Add to playlist')).toBe('Add to Playlist');
    expect(tvMenuTitle('Go to album')).toBe('Go to Album');
    expect(tvMenuTitle('Go to artist')).toBe('Go to Artist');
    expect(tvMenuTitle('Start radio')).toBe('Start Radio');
    expect(tvMenuTitle('Track info')).toBe('Track Info');
    expect(tvMenuTitle('Sleep timer')).toBe('Sleep Timer');
    expect(tvMenuTitle('Listen together')).toBe('Listen Together');
    expect(tvMenuTitle('Block song')).toBe('Block Song');
    expect(tvMenuTitle('Block artist')).toBe('Block Artist');
    expect(tvMenuTitle('Unblock song')).toBe('Unblock Song');
    expect(tvMenuTitle('Unblock artist')).toBe('Unblock Artist');
    expect(tvMenuTitle('Audio versions')).toBe('Audio Versions');
    expect(tvMenuTitle('Plays by default')).toBe('Plays by Default');
    // Preserves proper names and error sentences.
    expect(tvMenuTitle('Go to deadmau5')).toBe('Go to deadmau5');
    expect(tvMenuTitle('Unblock deadmau5')).toBe('Unblock deadmau5');
    expect(tvMenuTitle('Couldn’t save to library. Try again')).toBe('Couldn’t save to library. Try again');
    // Collapses accidental double spaces.
    expect(tvMenuTitle('Save  to library')).toBe('Save to Library');
  });

  it('builds clean library accessibility labels with no double spaces when name is empty', () => {
    expect(libraryActionLabel(false, '')).toBe('Save to library');
    expect(libraryActionLabel(false, undefined)).toBe('Save to library');
    expect(libraryActionLabel(false, 'Midnight City')).toBe('Save Midnight City to library');
    expect(libraryActionLabel(true, '')).toBe('Remove from library');
    expect(libraryActionLabel(true, '  Blue Hour  ')).toBe('Remove Blue Hour from library');
  });
});

it('carries the shared similar songs page into the native TV menu in Title Case', () => {
  const page = { page: 'songs', id: 'similar-track~t' } as const;
  const actions = tvTrackActions([
    { id: 'similarSongs', title: 'Similar songs', icon: 'waveform', page },
    { id: 'download', title: 'Download', icon: 'arrow.down.circle' },
  ]);
  expect(actions[0]?.page).toEqual(page);
  expect(actions.map(trackMenuEntry)).toMatchObject([
    { id: 'similarSongs:similar-track~t', title: 'Similar Songs', image: 'waveform' },
  ]);
});

it('leaves out phone-only actions and redundant Play / Play Now entries', () => {
  const actions = tvTrackActions([
    { id: 'play', title: 'Play now', icon: 'play.fill' },
    { id: 'resume', title: 'Play', icon: 'play.fill' },
    { id: 'share', title: 'Share', icon: 'square.and.arrow.up' },
    { id: 'removeDownload', title: 'Remove download', icon: 'trash' },
    { id: 'next', title: 'Play next', icon: 'text.line.first.and.arrowtriangle.forward' },
    { id: 'credits', title: 'Credits', icon: 'person.2' },
  ]);
  expect(actions.map(action => action.id)).toEqual(['next', 'credits']);
});

describe('tvTrackMenuEntries', () => {
  it('omits Play / Play Now, applies Title Case, and groups multiple block actions into a compact submenu at the end', () => {
    const actions: TrackAction[] = [
      { id: 'play', title: 'Play now', icon: 'play.fill' },
      { id: 'next', title: 'Play next', icon: 'text.line.first.and.arrowtriangle.forward' },
      { id: 'last', title: 'Add to queue', icon: 'text.line.last.and.arrowtriangle.forward' },
      { id: 'like', title: 'Save to library', icon: 'heart' },
      { id: 'playlist', title: 'Add to playlist', icon: 'text.badge.plus' },
      { id: 'album', title: 'Go to album', subtitle: 'Blue Hour', icon: 'square.stack', page: { page: 'album', id: 'alb-1' } },
      { id: 'blockTrack', title: 'Block song', icon: 'nosign' },
      { id: 'blockArtist', title: 'Block artist', icon: 'nosign', artistRef: { id: 'art-1', name: 'M83' } },
      { id: 'info', title: 'Track info', icon: 'info.circle' },
    ];
    const entries = tvTrackMenuEntries(actions, [playlist('p1', 'Late Night')]);
    expect(entries.map(item => item.title)).toEqual([
      'Play Next', 'Add to Queue', 'Save to Library', 'Add to Playlist', 'Go to Album', 'Track Info', 'Block',
    ]);
    const block = entries.at(-1)!;
    expect(block.destructive).toBe(true);
    expect(block.children?.map(item => [item.title, item.image, item.destructive])).toEqual([
      ['Block Song', 'nosign', true],
      ['Block Artist', 'person.slash', true],
    ]);
  });

  it('keeps a single Block Song entry directly at the end without an extra submenu', () => {
    const actions: TrackAction[] = [
      { id: 'like', title: 'Save to library', icon: 'heart' },
      { id: 'blockTrack', title: 'Block song', icon: 'nosign' },
    ];
    const entries = tvTrackMenuEntries(actions, []);
    expect(entries).toMatchObject([
      { id: 'like', title: 'Save to Library', image: 'heart' },
      { id: 'blockTrack', title: 'Block Song', image: 'nosign', destructive: true },
    ]);
  });
});

describe('nowPlayingMenu', () => {
  const sleepChoices = sleepTimerChoices({ type: 'album', id: null, title: 'Blue Hour' });
  const baseActions: TrackAction[] = [
    { id: 'resume', title: 'Play', icon: 'play.fill' },
    { id: 'play', title: 'Play now', icon: 'play.fill' },
    { id: 'next', title: 'Play next', icon: 'text.line.first.and.arrowtriangle.forward' },
    { id: 'last', title: 'Add to queue', icon: 'text.line.last.and.arrowtriangle.forward' },
    { id: 'like', title: 'Save to library', icon: 'heart' },
    {
      id: 'rating', title: 'Rating: 4 stars', icon: 'star',
      children: [
        { id: 'rate', rating: 5, title: '5 stars', icon: 'star' },
        { id: 'rate', rating: 4, title: '4 stars', icon: 'checkmark', checked: true },
      ],
    },
    { id: 'playlist', title: 'Add to playlist', icon: 'text.badge.plus' },
    { id: 'similarSongs', title: 'Similar songs', icon: 'waveform', page: { page: 'songs', id: 'similar-track~t1' } },
    { id: 'album', title: 'Go to album', subtitle: 'Blue Hour', icon: 'square.stack', page: { page: 'album', id: 'alb-1' } },
    { id: 'artist', title: 'Go to artist', subtitle: 'M83', icon: 'music.mic', page: { page: 'artist', id: 'art-1' } },
    { id: 'blockTrack', title: 'Block song', icon: 'nosign' },
    { id: 'blockArtist', title: 'Block artist', icon: 'nosign', artistRef: { id: 'art-1', name: 'M83' } },
    { id: 'info', title: 'Track info', icon: 'info.circle' },
  ];

  it('organizes Now Playing into three tight inline groups with Title Case and no redundant Play', () => {
    const groups = nowPlayingMenu({
      actions: baseActions,
      playlists: [playlist('p1', 'Late Night')],
      sleep: { choices: sleepChoices, chosen: null, label: null, on: false },
      listenTogether: true,
    });
    expect(groups.map(group => ({ id: group.id, inline: group.inline, titles: group.children?.map(item => item.title) }))).toEqual([
      { id: 'group:library', inline: true, titles: ['Save to Library', 'Add to Playlist', 'Start Radio', 'Rating: 4 Stars'] },
      { id: 'group:navigation', inline: true, titles: ['Go to Album', 'Go to Artist', 'Track Info', 'Listen Together', 'Sleep Timer'] },
      { id: 'group:destructive', inline: true, titles: ['Block Song'] },
    ]);
    const allItems = groups.flatMap(group => group.children ?? []);
    // Compact total item count so Block Song never clips on 1080p.
    expect(allItems.length).toBeLessThanOrEqual(10);
    expect(allItems.some(item => item.title === 'Play' || item.title === 'Play Now' || item.title === 'Play Next')).toBe(false);
    expect(groups[2]!.children![0]).toMatchObject({ id: 'blockTrack', title: 'Block Song', destructive: true });
  });

  it('keeps the menu even leaner when Rating and Listen Together are absent and handles Unblock Song', () => {
    const actions: TrackAction[] = [
      { id: 'unlike', title: 'Remove from library', icon: 'heart.slash' },
      { id: 'playlist', title: 'Add to playlist', icon: 'text.badge.plus' },
      { id: 'album', title: 'Go to album', icon: 'square.stack', page: { page: 'album', id: 'alb-1' } },
      { id: 'unblockTrack', title: 'Unblock song', icon: 'nosign' },
    ];
    const groups = nowPlayingMenu({ actions, playlists: [], startRadio: true, trackInfo: true });
    expect(groups.map(group => group.children?.map(item => item.title))).toEqual([
      ['Remove from Library', 'Add to Playlist', 'Start Radio'],
      ['Go to Album', 'Track Info'],
      ['Unblock Song'],
    ]);
    expect(groups[2]!.children![0]).toMatchObject({ id: 'unblockTrack', title: 'Unblock Song', image: 'checkmark.circle', destructive: undefined });
  });
});

describe('creditsSubmenu', () => {
  const track = {
    credits: [
      { artist: { id: 'a', name: 'Ann' }, role: 'composer' as const },
      { artist: { id: 'b', name: 'Bo' }, role: 'performer' as const, instrument: 'Drums' },
      { artist: { id: 'c', name: 'Cy' }, role: 'composer' as const },
    ],
  } as unknown as Pick<TrackSummary, 'credits'>;

  it('lists each credit with what they did, grouped by role as the phone’s sheet', () => {
    const menu = creditsSubmenu(track);
    expect(menu.title).toBe('Credits');
    expect(menu.children?.map(item => [item.title, item.subtitle])).toEqual([
      ['Ann', 'Composer'], ['Cy', 'Composer'], ['Bo · Drums', 'Performer'],
    ]);
  });

  it('opens the artist an entry names', () => {
    const ids = creditsSubmenu(track).children!.map(item => item.id);
    expect(ids.map(id => chosenCredit(id, track))).toEqual(['a', 'c', 'b']);
    expect(chosenCredit('playlist:a', track)).toBeUndefined();
  });
});

describe('playlistSubmenu', () => {
  it('lists each playlist under Add to Playlist', () => {
    const menu = playlistSubmenu([playlist('a', 'Late Night'), playlist('b', 'Workout')]);
    expect(menu.title).toBe('Add to Playlist');
    expect(menu.children?.map(item => item.title)).toEqual(['Late Night', 'Workout']);
  });

  it('says so, disabled, when there are none', () => {
    expect(playlistSubmenu([]).children).toEqual([{ id: 'none', title: 'No Playlists Yet', disabled: true }]);
  });
});

describe('chosenPlaylist', () => {
  const playlists = [playlist('a', 'Late Night'), playlist('b', 'Workout')];

  it('finds the playlist an entry stands for', () => {
    const id = playlistSubmenu(playlists).children![1]!.id;
    expect(chosenPlaylist(id, playlists)?.name).toBe('Workout');
  });

  it('ignores other entries and playlists that are gone', () => {
    expect(chosenPlaylist('0', playlists)).toBeUndefined();
    expect(chosenPlaylist('playlist:gone', playlists)).toBeUndefined();
  });
});

describe('rowMenu', () => {
  it('numbers the rows in Title Case and puts the playlists in place of the add row', () => {
    const add = () => undefined;
    const rows = [
      { title: 'Play next', icon: 'text.insert', onPress: () => undefined },
      { title: 'Similar songs', icon: 'waveform', onPress: () => undefined },
      { title: 'Add to playlist', icon: 'text.badge.plus', onPress: add },
      { title: 'Go to artist', icon: 'music.mic', onPress: () => undefined },
    ];
    const menu = rowMenu(rows, [playlist('a', 'Late Night')], add);
    expect(menu.map(item => item.id)).toEqual(['0', '1', 'playlist', '3']);
    expect(menu[0]).toMatchObject({ title: 'Play Next' });
    expect(menu[1]).toMatchObject({ title: 'Similar Songs', image: 'waveform' });
    expect(menu[2]!.title).toBe('Add to Playlist');
    expect(menu[2]!.children?.[0]?.title).toBe('Late Night');
    expect(menu[3]).toMatchObject({ title: 'Go to Artist' });
  });
});

describe('sleepTimerSubmenu', () => {
  const choices = sleepTimerChoices({ type: 'album', id: null, title: 'Blue Hour' });

  it('offers the lengths and the ends in Title Case, checking the one set, with Turn Off Timer while one is', () => {
    const menu = sleepTimerSubmenu({ choices, chosen: '30', label: '29:59', on: true });
    expect(menu.title).toBe('Sleep Timer, 29:59');
    const [inline, off] = menu.children!;
    expect(inline!.children!.map(item => [item.title, item.checked])).toEqual([
      ['5 Minutes', false], ['10 Minutes', false], ['15 Minutes', false], ['30 Minutes', true], ['45 Minutes', false], ['1 Hour', false],
      ['End of Song', false], ['End of Album', false],
    ]);
    expect(off!.title).toBe('Turn Off Timer');
    expect(sleepTimerSubmenu({ choices, chosen: null, label: null, on: false }).children).toHaveLength(1);
  });

  it('tells what an entry asks for, and nothing for other entries', () => {
    const menu = sleepTimerSubmenu({ choices, chosen: null, label: null, on: true });
    expect(menu.title).toBe('Sleep Timer');
    const [inline, off] = menu.children!;
    expect(chosenSleepTimer(inline!.children![0]!.id, choices)).toEqual({ kind: 'time', durationMs: 5 * 60_000 });
    expect(chosenSleepTimer(inline!.children![6]!.id, choices)).toEqual({ kind: 'track' });
    expect(chosenSleepTimer(off!.id, choices)).toBeNull();
    expect(chosenSleepTimer('0', choices)).toBeUndefined();
  });
});

describe('choicesMenu', () => {
  const choices = [
    { heading: 'Plays by default', options: [{ id: 'automatic', title: 'Automatic', checked: true, onPress: () => undefined }] },
    { options: [{ id: 'v1', title: 'Deluxe', subtitle: 'FLAC · 18 songs', checked: false, onPress: () => undefined }] },
  ];

  it('shows each group in place under its Title Case heading, with the current choice checked', () => {
    expect(choicesMenu(choices)).toEqual([
      { id: 'choices-0', title: 'Plays by Default', inline: true, children: [{ id: 'choice:automatic', title: 'Automatic', subtitle: undefined, checked: true }] },
      { id: 'choices-1', title: '', inline: true, children: [{ id: 'choice:v1', title: 'Deluxe', subtitle: 'FLAC · 18 songs', checked: false }] },
    ]);
  });

  it('finds the option an entry stands for', () => {
    expect(chosenOption('choice:v1', choices)?.title).toBe('Deluxe');
    expect(chosenOption('v1', choices)).toBeUndefined();
  });
});
