import { describe, expect, it } from 'vitest';
import type { TrackAction, TrackActionId } from '../library/trackActionList';
import { nowPlayingMenu } from './nowPlayingMenu';

const action = (id: TrackActionId): TrackAction => ({ id, title: id, icon: 'circle' });

describe('nowPlayingMenu', () => {
  it('leads with track info and where the song leads, and leaves playing it to the player', () => {
    const actions = (['resume', 'last', 'unlike', 'download', 'playlist', 'similarSongs', 'share', 'album', 'artist', 'artist', 'blockTrack', 'blockArtist', 'credits', 'info'] as const)
      .map(action);
    const groups = nowPlayingMenu(actions).map(group => group.map(entry => entry.id));
    expect(groups).toEqual([
      ['info', 'album', 'artist', 'artist'],
      ['unlike', 'playlist', 'download'],
      ['last', 'similarSongs', 'share'],
      ['credits', 'blockTrack', 'blockArtist'],
    ]);
  });

  it('places every action a song can have, except playing it', () => {
    const ids: TrackActionId[] = ['play', 'resume', 'next', 'last', 'like', 'unlike', 'download', 'retryDownload', 'removeDownload', 'playlist',
      'similarSongs', 'share', 'want', 'unwant', 'album', 'artist', 'blockTrack', 'unblockTrack', 'blockArtist', 'unblockArtist', 'remove', 'info',
      'rating', 'credits', 'continue'];
    const placed = nowPlayingMenu(ids.map(action)).flat().map(entry => entry.id);
    expect(ids.filter(id => !placed.includes(id))).toEqual(['play', 'resume', 'continue']);
  });
});
