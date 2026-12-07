import { describe, expect, it } from 'vitest';
import { songSheet } from './songSheet';
import type { TrackAction, TrackActionId } from './trackActionList';

const actions = (...ids: TrackActionId[]): TrackAction[] => ids.map(id => ({ id, title: id, icon: 'circle' }));
const ids = (list: readonly TrackAction[]) => list.map(action => action.id);
const rows = (sheet: ReturnType<typeof songSheet>) => sheet.groups.map(group => group.map(row => row.kind === 'action' ? row.action.id : `${row.key}…`));

describe('songSheet', () => {
  it('gives a song that is not playing Play, Play next, Add to queue and Add to playlist', () => {
    const sheet = songSheet(actions('play', 'next', 'last', 'like', 'download', 'playlist', 'similarSongs', 'share', 'album', 'artist', 'blockTrack', 'blockArtist'));
    expect(ids(sheet.quick)).toEqual(['play', 'next', 'last', 'playlist']);
    expect(rows(sheet)).toEqual([['album', 'artist'], ['like', 'download', 'similarSongs', 'share'], ['blockTrack', 'blockArtist']]);
  });

  it('gives the song playing the same four buttons, with what it can do', () => {
    const playing = songSheet(actions('last', 'like', 'playlist', 'similarSongs', 'share', 'album', 'artist', 'info'));
    expect(ids(playing.quick)).toEqual(['last', 'playlist', 'share', 'similarSongs']);
    expect(rows(playing)[0]).toEqual(['info', 'album', 'artist']);
    const paused = songSheet(actions('resume', 'last', 'like', 'playlist', 'similarSongs', 'share', 'info'));
    expect(ids(paused.quick)).toEqual(['resume', 'last', 'playlist', 'share']);
  });

  it('leaves Play to the player in Now Playing', () => {
    const sheet = songSheet(actions('resume', 'last', 'like', 'playlist', 'similarSongs', 'share', 'info'), { nowPlaying: true });
    expect(ids(sheet.quick)).toEqual(['last', 'playlist', 'share', 'similarSongs']);
    expect(rows(sheet).flat()).not.toContain('resume');
  });

  it('keeps at most three groups, with every action placed once', () => {
    const all: TrackActionId[] = ['continue', 'play', 'next', 'last', 'like', 'rating', 'download', 'playlist', 'want', 'similarSongs', 'share',
      'album', 'artist', 'blockTrack', 'blockArtist', 'remove', 'credits', 'info'];
    const sheet = songSheet(actions(...all));
    expect(sheet.groups.length).toBeLessThanOrEqual(3);
    expect([...ids(sheet.quick), ...rows(sheet).flat()].sort()).toEqual([...all].sort());
  });

  it('folds several artists into one Go to artist and one Block artist', () => {
    const artist = (name: string): TrackAction => ({ id: 'artist', title: `Go to ${name}`, subtitle: name, icon: 'music.mic' });
    const block = (name: string, blocked = false): TrackAction => ({
      id: blocked ? 'unblockArtist' : 'blockArtist', title: `${blocked ? 'Unblock' : 'Block'} ${name}`, icon: 'nosign', artistRef: { id: name, name },
    });
    const sheet = songSheet([...actions('play', 'next', 'last', 'playlist'), artist('Marisol Reyes'), artist('VELA'), block('Marisol Reyes'), block('VELA', true)]);
    const [links, blocking] = sheet.groups;
    expect(links).toEqual([{ kind: 'submenu', key: 'artist', title: 'Go to artist', subtitle: 'Marisol Reyes, VELA', icon: 'music.mic', children: [artist('Marisol Reyes'), artist('VELA')] }]);
    expect(blocking?.[0]).toMatchObject({ kind: 'submenu', title: 'Block artist', subtitle: 'Marisol Reyes, VELA' });
  });

  it('has no row of one button', () => {
    expect(songSheet(actions('share', 'like', 'album')).quick).toEqual([]);
  });
});
