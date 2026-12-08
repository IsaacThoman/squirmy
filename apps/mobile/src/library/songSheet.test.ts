import { describe, expect, it } from 'vitest';
import { songSheet } from './songSheet';
import type { TrackAction, TrackActionId } from './trackActionList';

const actions = (...ids: TrackActionId[]): TrackAction[] => ids.map(id => ({ id, title: id, icon: 'circle' }));
const rows = (sheet: ReturnType<typeof songSheet>) => sheet.groups.map(group => group.map(row => row.kind === 'action' ? row.action.id : `${row.key}…`));

describe('songSheet', () => {
  const slots = (sheet: ReturnType<typeof songSheet>) => sheet.quick.map(slot => slot.action ? slot.id : `(${slot.id})`);

  it('gives a song that is not playing Play next, Add to queue, Add to playlist and Share, with Play leading the list', () => {
    const sheet = songSheet(actions('play', 'next', 'last', 'like', 'download', 'playlist', 'similarSongs', 'share', 'album', 'artist', 'blockTrack', 'blockArtist'));
    expect(slots(sheet)).toEqual(['next', 'last', 'playlist', 'share']);
    expect(rows(sheet)).toEqual([['play', 'album', 'artist'], ['like', 'download', 'similarSongs'], ['blockTrack', 'blockArtist']]);
  });

  it('keeps the same four slots for the song playing, Play next disabled', () => {
    const playing = songSheet(actions('last', 'like', 'playlist', 'similarSongs', 'share', 'album', 'artist', 'info'));
    expect(slots(playing)).toEqual(['(next)', 'last', 'playlist', 'share']);
    expect(playing.quick[0]).toMatchObject({ title: 'Play next', icon: 'text.line.first.and.arrowtriangle.forward' });
    expect(rows(playing)[0]).toEqual(['info', 'album', 'artist']);
    const paused = songSheet(actions('resume', 'last', 'like', 'playlist', 'similarSongs', 'share', 'info'));
    expect(slots(paused)).toEqual(['(next)', 'last', 'playlist', 'share']);
    expect(rows(paused)[0]).toEqual(['resume', 'info']);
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

  it('keeps a slot the song cannot use offline, disabled in its place', () => {
    const sheet = songSheet(actions('play', 'next', 'last', 'like', 'album'));
    expect(slots(sheet)).toEqual(['next', 'last', '(playlist)', '(share)']);
    expect(sheet.quick[3]).toMatchObject({ title: 'Share', icon: 'square.and.arrow.up' });
  });

  it('puts Similar songs in Share’s slot where the server has public links off', () => {
    expect(slots(songSheet(actions('play', 'next', 'last', 'playlist', 'similarSongs')))).toEqual(['next', 'last', 'playlist', 'similarSongs']);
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
    const drawn = sheet.groups.flat().flatMap(row => row.kind === 'action' ? [row.action] : []);
    expect(drawn.map(action => [action.title, Boolean(action.destructive)])).toEqual([
      ['Play', false], ['Block song', true], ['Unblock artist', false], ['Remove from playlist', true],
    ]);
  });
});
