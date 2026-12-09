import { describe, expect, it } from 'vitest';
import type { TrackAction, TrackActionId } from '../library/trackActionList';
import { titleCase } from './menuTitle';
import { playerMenuEntries, playerMenuSections } from './playerMenu';

const action = (id: TrackActionId, title: string, extra: Partial<TrackAction> = {}): TrackAction => ({ id, title, icon: 'circle', ...extra });

// As `trackActions` lists them for a downloaded song, in its own order.
const actions: TrackAction[] = [
  action('blockArtist', 'Block artist'),
  action('album', 'Go to album', { subtitle: 'Harbor Lights' }),
  action('play', 'Play'),
  action('removeDownload', 'Remove download', { destructive: true }),
  action('next', 'Play next'),
  action('like', 'Add to library'),
  action('share', 'Share song'),
  action('blockTrack', 'Block song'),
  action('last', 'Add to queue'),
  action('unblockArtist', 'Unblock Pale Fruit'),
  action('playlist', 'Add to a playlist'),
];

describe('titleCase', () => {
  it('capitalises every word but the minor ones inside the label, as Apple does', () => {
    expect(titleCase('Add to queue')).toBe('Add to Queue');
    expect(titleCase('Go to album')).toBe('Go to Album');
    expect(titleCase('Remove from library')).toBe('Remove from Library');
    expect(titleCase('Add to a playlist')).toBe('Add to a Playlist');
    expect(titleCase('Turn off timer')).toBe('Turn Off Timer');
  });

  it('capitalises a minor word at either end', () => {
    expect(titleCase('the end')).toBe('The End');
    expect(titleCase('Play from')).toBe('Play From');
  });

  it('leaves names and numbers as they are spelled', () => {
    expect(titleCase('Block artist iDKHOW')).toBe('Block Artist iDKHOW');
    expect(titleCase('Unblock Pale Fruit')).toBe('Unblock Pale Fruit');
    expect(titleCase('Speed 1.5×')).toBe('Speed 1.5×');
  });
});

describe('playerMenuSections', () => {
  it('groups the actions in a fixed order, Play first, whatever order they come in', () => {
    const sections = playerMenuSections(actions);
    expect(sections.map(section => [section.group, section.items.map(item => item.title)])).toEqual([
      ['play', ['Play', 'Play Next', 'Add to Queue']],
      ['library', ['Add to Library', 'Add to a Playlist']],
      ['share', ['Share Song']],
      ['goTo', ['Go to Album']],
      ['hide', ['Unblock Pale Fruit', 'Block Artist', 'Remove Download', 'Block Song']],
    ]);
    expect(playerMenuSections([...actions].reverse()).map(section => section.group)).toEqual(sections.map(section => section.group));
  });

  it('puts every red entry last, after anything in the last group that is not red', () => {
    const items = playerMenuSections(actions).flatMap(section => section.items);
    const firstRed = items.findIndex(item => item.destructive);
    expect(firstRed).toBeGreaterThan(0);
    expect(items.slice(firstRed).every(item => item.destructive)).toBe(true);
    expect(items.filter(item => item.destructive).map(item => item.key)).toEqual(['blockArtist', 'removeDownload', 'blockTrack']);
  });

  it('gives Block artist a symbol of its own, apart from Block song', () => {
    const hide = playerMenuSections(actions).find(section => section.group === 'hide')!.items;
    const icons = hide.map(item => item.icon);
    expect(new Set(icons.filter(icon => icon !== 'circle')).size).toBe(icons.filter(icon => icon !== 'circle').length);
    expect(hide.find(item => item.key === 'blockArtist')!.icon).toBe('person.crop.circle.badge.minus');
  });

  it('keeps a subtitle', () => {
    expect(playerMenuSections(actions).find(section => section.group === 'goTo')!.items[0]).toMatchObject({ subtitle: 'Harbor Lights' });
  });
});

describe('playerMenuEntries', () => {
  it('sets each group apart, the player\'s own entries right after Play, the queue\'s after where the song leads', () => {
    const entries = playerMenuEntries(actions, {
      afterPlay: [{ id: 'speed:menu', title: 'Playback Speed', subtitle: '1×' }, { id: 'sleep:menu', title: 'Sleep Timer' }],
      extra: [{ id: 'queue:up', title: 'Move up' }, { id: 'queue:remove', title: 'Remove from queue', destructive: true }],
    });
    expect(entries.every(entry => entry.inline && entry.title === '')).toBe(true);
    expect(entries.map(entry => [entry.id, entry.children!.map(child => child.title)])).toEqual([
      ['section:play', ['Play', 'Play Next', 'Add to Queue']],
      ['section:playback', ['Playback Speed', 'Sleep Timer']],
      ['section:library', ['Add to Library', 'Add to a Playlist']],
      ['section:share', ['Share Song']],
      ['section:goTo', ['Go to Album']],
      ['section:queue', ['Move Up']],
      ['section:hide', ['Unblock Pale Fruit', 'Remove from Queue', 'Block Artist', 'Remove Download', 'Block Song']],
    ]);
  });

  it('leads with the player\'s own entries when nothing plays the song', () => {
    const entries = playerMenuEntries([action('album', 'Go to album')], { afterPlay: [{ id: 'sleep:menu', title: 'Sleep Timer' }] });
    expect(entries.map(entry => entry.id)).toEqual(['section:playback', 'section:goTo']);
  });
});
