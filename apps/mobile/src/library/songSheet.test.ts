import { describe, expect, it } from 'vitest';
import { halfDetent, leftSheetEntry, songSheet } from './songSheet';
import type { TrackAction, TrackActionId } from './trackActionList';

const actions = (...ids: TrackActionId[]): TrackAction[] => ids.map(id => ({ id, title: id, icon: 'circle' }));
const rows = (sheet: ReturnType<typeof songSheet>) => sheet.groups.map(group => group.map(row => row.kind === 'action' ? row.action.id : `${row.key}…`));

describe('songSheet', () => {
  const slots = (sheet: ReturnType<typeof songSheet>) => sheet.quick.map(slot => slot.id);

  it('gives a song that is not playing Play, Play next, Add to queue and Add to playlist, with no Play in the list', () => {
    const sheet = songSheet(actions('play', 'next', 'last', 'like', 'download', 'playlist', 'similarSongs', 'share', 'album', 'artist', 'blockTrack', 'blockArtist'));
    expect(slots(sheet)).toEqual(['play', 'next', 'last', 'playlist']);
    expect(sheet.quick[0]!.title).toBe('Play');
    expect(rows(sheet)).toEqual([['album', 'artist'], ['like', 'download', 'similarSongs', 'share'], ['blockTrack', 'blockArtist']]);
  });

  it('gives the song playing the next actions in line rather than a disabled button', () => {
    const playing = songSheet(actions('last', 'like', 'playlist', 'similarSongs', 'share', 'album', 'artist', 'info'));
    expect(slots(playing)).toEqual(['last', 'playlist', 'share', 'similarSongs']);
    expect(rows(playing)).toEqual([['info', 'album', 'artist'], ['like']]);
    const paused = songSheet(actions('resume', 'last', 'like', 'playlist', 'similarSongs', 'share', 'info'));
    expect(slots(paused)).toEqual(['resume', 'last', 'playlist', 'share']);
    expect(paused.quick[0]!.title).toBe('Play');
    expect(rows(paused)).toEqual([['info'], ['like', 'similarSongs']]);
  });

  it('gives Now Playing a row for the song playing, without Play or a disabled slot', () => {
    const sheet = songSheet(actions('resume', 'last', 'like', 'playlist', 'similarSongs', 'share', 'info'), { nowPlaying: true });
    expect(slots(sheet)).toEqual(['playlist', 'similarSongs', 'share', 'info']);
    expect(rows(sheet).flat()).not.toContain('resume');
    expect(rows(sheet).flat()).toContain('last');
  });

  it('leaves out what the playing song can’t do now, and the row when one slot is left', () => {
    expect(slots(songSheet(actions('resume', 'last', 'playlist', 'similarSongs', 'info'), { nowPlaying: true }))).toEqual(['playlist', 'similarSongs', 'info']);
    const offline = songSheet(actions('resume', 'last', 'like', 'info'), { nowPlaying: true });
    expect(offline.quick).toEqual([]);
    expect(rows(offline).flat()).toContain('info');
  });

  it('draws only the buttons the song can use offline', () => {
    expect(slots(songSheet(actions('play', 'next', 'last', 'like', 'album')))).toEqual(['play', 'next', 'last']);
  });

  it('keeps at most three groups, with every action placed once', () => {
    const all: TrackActionId[] = ['continue', 'play', 'next', 'last', 'like', 'rating', 'download', 'playlist', 'want', 'similarSongs', 'share',
      'album', 'artist', 'blockTrack', 'blockArtist', 'remove', 'credits', 'info'];
    const sheet = songSheet(actions(...all));
    expect(sheet.groups.length).toBeLessThanOrEqual(3);
    expect([...sheet.quick.map(slot => slot.id), ...rows(sheet).flat()].sort()).toEqual([...all].sort());
  });

  it('folds several artists into one Go to artist and one Block artist', () => {
    const artist = (name: string): TrackAction => ({ id: 'artist', title: `Go to ${name}`, subtitle: name, icon: 'music.mic' });
    const block = (name: string, blocked = false): TrackAction => ({
      id: blocked ? 'unblockArtist' : 'blockArtist', title: `${blocked ? 'Unblock' : 'Block'} ${name}`, icon: 'nosign', artistRef: { id: name, name },
    });
    const sheet = songSheet([...actions('next', 'last', 'playlist'), artist('Marisol Reyes'), artist('VELA'), block('Marisol Reyes'), block('VELA', true)]);
    const [links, blocking] = sheet.groups;
    expect(links).toEqual([{ kind: 'submenu', key: 'artist', title: 'Go to artist', subtitle: 'Marisol Reyes, VELA', icon: 'music.mic', children: [artist('Marisol Reyes'), artist('VELA')] }]);
    expect(blocking?.[0]).toMatchObject({ kind: 'submenu', title: 'Block artist', subtitle: 'Marisol Reyes, VELA' });
  });

  it('has no row when the song can do none of its four things', () => {
    expect(songSheet(actions('like', 'album', 'want')).quick).toEqual([]);
  });

  it('names Play one way, and draws blocking and removing as destructive', () => {
    const sheet = songSheet([
      { id: 'play', title: 'Play now', icon: 'play.fill' },
      { id: 'blockTrack', title: 'Block song', icon: 'nosign' },
      { id: 'unblockArtist', title: 'Unblock artist', icon: 'nosign' },
      { id: 'remove', title: 'Remove from playlist', icon: 'minus.circle', destructive: true },
    ]);
    expect(sheet.quick.map(slot => slot.title)).toEqual(['Play']);
    const drawn = sheet.groups.flat().flatMap(row => row.kind === 'action' ? [row.action] : []);
    expect(drawn.map(action => [action.title, Boolean(action.destructive)])).toEqual([
      ['Block song', true], ['Unblock artist', false], ['Remove from playlist', true],
    ]);
  });
});

describe('halfDetent', () => {
  it('rests the sheet at the first row ending past half the screen, the next row fading under the gesture bar', () => {
    // 900 tall: half is 450. 48 handle + 160 song and quick row = 208; rows of 56 end at 64, 120, ...
    const rowEnds = [64, 120, 176, 232, 288, 344];
    expect(halfDetent({ screen: 900, above: 208, rowEnds, bottomInset: 24 })).toEqual({ partialHeight: 208 + 232 + 48, bottomFade: 48, lastRowEnd: 232 });
  });

  it('takes the rows in any order, and gives none when no row ends past half the screen', () => {
    expect(halfDetent({ screen: 900, above: 208, rowEnds: [232, 64, 176], bottomInset: 24 })?.partialHeight).toBe(488);
    expect(halfDetent({ screen: 900, above: 208, rowEnds: [64, 120], bottomInset: 24 })).toBeNull();
  });
});

it('closes the Now Playing menu when its queue entry leaves, keeping ordinary song menus open', () => {
  expect(leftSheetEntry('first play', 'first play')).toBe(false);
  expect(leftSheetEntry('first play', 'second play of the same song')).toBe(true);
  expect(leftSheetEntry('first play', undefined)).toBe(true);
  expect(leftSheetEntry(undefined, 'another song')).toBe(false);
});
