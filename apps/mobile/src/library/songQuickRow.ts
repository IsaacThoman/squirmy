import { splitQuick } from '../material/splitQuick';
import type { TrackAction, TrackActionId } from './trackActionList';

/**
 * The ways to start a song, as the button row atop its Android sheet (`QuickActions`), named as
 * a collection's are: Play, Play next, Add to queue.
 */
export const songQuickTitles: Partial<Record<TrackActionId, string>> = { play: 'Play', next: 'Play next', last: 'Add to queue' };

/**
 * A song's actions split into its sheet's quick row and the list under it. Only a song that is
 * not the one playing has the row (only it is offered Play), so the row always holds the same
 * three. The song playing, paused or not, is already started: its sheet, from a list or from Now
 * Playing, has no row, and its Play (when paused) and Add to queue are list items.
 */
export function songQuickRow(actions: readonly TrackAction[], nowPlaying: boolean): { quick: TrackAction[]; rest: TrackAction[] } {
  const startable = !nowPlaying && actions.some(action => action.id === 'play');
  const { quick, rest } = splitQuick(actions.map(action => ({ action, quick: startable && action.id in songQuickTitles })));
  return { quick: quick.map(entry => entry.action), rest: rest.map(entry => entry.action) };
}
