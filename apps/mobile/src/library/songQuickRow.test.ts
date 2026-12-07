import { describe, expect, it } from 'vitest';
import { songQuickRow } from './songQuickRow';
import type { TrackAction, TrackActionId } from './trackActionList';

const actions = (...ids: TrackActionId[]): TrackAction[] => ids.map(id => ({ id, title: id, icon: 'circle' }));

describe('songQuickRow', () => {
  it('puts Play, Play next and Add to queue in the row for a song that is not playing', () => {
    const { quick, rest } = songQuickRow(actions('play', 'next', 'last', 'like', 'share'), false);
    expect(quick.map(action => action.id)).toEqual(['play', 'next', 'last']);
    expect(rest.map(action => action.id)).toEqual(['like', 'share']);
  });

  it('has no row for the song playing, paused or not', () => {
    expect(songQuickRow(actions('resume', 'last', 'like'), false)).toEqual({ quick: [], rest: actions('resume', 'last', 'like') });
    expect(songQuickRow(actions('last', 'like'), false).quick).toEqual([]);
  });

  it('has no row in Now Playing', () => {
    expect(songQuickRow(actions('play', 'next', 'last', 'like'), true).quick).toEqual([]);
  });
});
