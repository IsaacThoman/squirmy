import type { PlaylistSummary, TrackSummary } from '@squirmy/contracts';
import { describe, expect, it, vi } from 'vitest';
import { sleepTimerChoices } from '@squirmy/client-core';
import { ratingAction } from '../library/trackActionList';
import { choicesMenu, chosenCredit, chosenOption, chosenPlaylist, chosenSleepTimer, creditsSubmenu, playlistSubmenu, rowMenu, sleepTimerSubmenu, tileMenu, trackMenuEntry, tvTrackActions } from './menuModel';

const playlist = (id: string, name: string) => ({ id, name }) as PlaylistSummary;

it('leaves the checkmark to tvOS on the selected star rating', () => {
  const choices = trackMenuEntry(ratingAction({ rating: 4 })).children!;
  expect(choices[0]).toMatchObject({ title: '5 stars', checked: false, image: 'star' });
  expect(choices[1]).toMatchObject({ title: '4 stars', checked: true, image: 'star.fill' });
});

it('carries the shared similar songs page into the native TV menu', () => {
  const page = { page: 'songs', id: 'similar-track~t' } as const;
  const actions = tvTrackActions([
    { id: 'similarSongs', title: 'Similar songs', icon: 'waveform', page },
    { id: 'download', title: 'Download', icon: 'arrow.down.circle' },
  ]);
  expect(actions[0]?.page).toEqual(page);
  expect(actions.map(trackMenuEntry)).toMatchObject([
    { id: 'similarSongs:similar-track~t', title: 'Similar songs', image: 'waveform' },
  ]);
});

it('leaves out what tvOS has no way to do: downloads and the share sheet', () => {
  const actions = tvTrackActions([
    { id: 'share', title: 'Share', icon: 'square.and.arrow.up' },
    { id: 'removeDownload', title: 'Remove download', icon: 'trash' },
    { id: 'credits', title: 'Credits', icon: 'person.2' },
  ]);
  expect(actions.map(action => action.id)).toEqual(['credits']);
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
  it('lists each playlist under Add to playlist', () => {
    const menu = playlistSubmenu([playlist('a', 'Late Night'), playlist('b', 'Workout')]);
    expect(menu.title).toBe('Add to playlist');
    expect(menu.children?.map(item => item.title)).toEqual(['Late Night', 'Workout']);
  });

  it('says so, disabled, when there are none', () => {
    expect(playlistSubmenu([]).children).toEqual([{ id: 'none', title: 'No playlists yet', disabled: true }]);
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
  it('numbers the rows and puts the playlists in place of the add row', () => {
    const add = () => undefined;
    const rows = [
      { title: 'Play next', icon: 'text.insert', onPress: () => undefined },
      { title: 'Similar songs', icon: 'waveform', onPress: () => undefined },
      { title: 'Add to playlist', icon: 'text.badge.plus', onPress: add },
      { title: 'Go to artist', icon: 'music.mic', onPress: () => undefined },
    ];
    const menu = rowMenu(rows, [playlist('a', 'Late Night')], add);
    expect(menu.map(item => item.id)).toEqual(['0', '1', 'playlist', '3']);
    expect(menu[1]).toMatchObject({ title: 'Similar songs', image: 'waveform' });
    expect(menu[2]!.children?.[0]?.title).toBe('Late Night');
  });
});

describe('tileMenu', () => {
  const item = { key: 'id', title: 'Test', subtitle: '', href: '/' as const };
  const online = { offline: false, viewer: null };
  const runners = () => ({
    playAlbum: vi.fn(), enqueueAlbum: vi.fn(), addAlbumToPlaylist: vi.fn(), open: vi.fn(), pin: vi.fn(),
    quick: { play: vi.fn(), enqueue: vi.fn() },
  });

  it.each(['playlist', 'artist', 'mix'] as const)('plays or queues a %s directly from the tile', kind => {
    const run = runners();
    const tile = { ...item, kind };
    const menu = tileMenu(tile, online, run, [], vi.fn());
    expect(menu.actions.map(action => action.title)).toEqual(['Play', 'Shuffle', 'Play next', 'Add to queue', 'Open']);
    menu.actions.forEach(action => menu.onAction(action.id));
    expect(run.quick.play.mock.calls).toEqual([[tile, false], [tile, true]]);
    expect(run.quick.enqueue.mock.calls).toEqual([[tile, 'next'], [tile, 'last']]);
    expect(run.open).toHaveBeenCalledWith(tile.href);
  });

  it('keeps a mix snapshot separate from an album’s playlist picker', () => {
    const commands = { refresh: vi.fn(), snapshot: vi.fn() };
    const run = { ...runners(), mix: { play: vi.fn(), actions: () => commands } };
    const add = vi.fn();
    const lists = [playlist('p', 'Night')];
    const mix = tileMenu({ ...item, kind: 'mix', custom: true }, online, run, lists, add);
    expect(mix.actions.slice(-2).map(action => action.title)).toEqual(['Refresh now', 'Save as playlist']);
    mix.onAction(mix.actions.at(-1)!.id);
    expect(commands.snapshot).toHaveBeenCalledOnce();
    expect(add).not.toHaveBeenCalled();
    const album = tileMenu({ ...item, kind: 'album' }, online, run, lists, add);
    album.onAction(album.actions.find(action => action.id === 'playlist')!.children![0]!.id);
    expect(add).toHaveBeenCalledWith(lists[0]);
  });
});

describe('sleepTimerSubmenu', () => {
  const choices = sleepTimerChoices({ type: 'album', id: null, title: 'Blue Hour' });

  it('offers the lengths and the ends, checking the one set, with Turn off timer while one is', () => {
    const menu = sleepTimerSubmenu({ choices, chosen: '30', label: '29:59', on: true });
    expect(menu.title).toBe('Sleep timer, 29:59');
    const [inline, off] = menu.children!;
    expect(inline!.children!.map(item => [item.title, item.checked])).toEqual([
      ['5 minutes', false], ['10 minutes', false], ['15 minutes', false], ['30 minutes', true], ['45 minutes', false], ['1 hour', false],
      ['End of song', false], ['End of album', false],
    ]);
    expect(off!.title).toBe('Turn off timer');
    expect(sleepTimerSubmenu({ choices, chosen: null, label: null, on: false }).children).toHaveLength(1);
  });

  it('tells what an entry asks for, and nothing for other entries', () => {
    const menu = sleepTimerSubmenu({ choices, chosen: null, label: null, on: true });
    expect(menu.title).toBe('Sleep timer');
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

  it('shows each group in place under its heading, with the current choice checked', () => {
    expect(choicesMenu(choices)).toEqual([
      { id: 'choices-0', title: 'Plays by default', inline: true, children: [{ id: 'choice:automatic', title: 'Automatic', subtitle: undefined, checked: true }] },
      { id: 'choices-1', title: '', inline: true, children: [{ id: 'choice:v1', title: 'Deluxe', subtitle: 'FLAC · 18 songs', checked: false }] },
    ]);
  });

  it('finds the option an entry stands for', () => {
    expect(chosenOption('choice:v1', choices)?.title).toBe('Deluxe');
    expect(chosenOption('v1', choices)).toBeUndefined();
  });
});
