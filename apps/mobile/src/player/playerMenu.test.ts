import { describe, expect, it } from 'vitest';
import type { TrackAction, TrackActionId } from '../library/trackActionList';
import { nowPlayingMenuEntries, nowPlayingMenuSections, playerMenuEntries, playerMenuSections } from './playerMenu';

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

describe('playerMenuSections', () => {
  it('groups the actions in a fixed order, Play first, whatever order they come in', () => {
    const sections = playerMenuSections(actions);
    expect(sections.map(section => [section.group, section.items.map(item => item.title)])).toEqual([
      ['play', ['Play', 'Play Next', 'Add to Queue']],
      ['library', ['Add to Library', 'Add to a Playlist']],
      ['share', ['Share Song']],
      ['goTo', ['Go to Album']],
      ['destructive', ['Unblock Pale Fruit', 'Block Artist', 'Remove Download', 'Block Song']],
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

  it('uses the song menus\' symbols, so Block artist has one apart from Block song', () => {
    const last = playerMenuSections(actions).find(section => section.group === 'destructive')!.items;
    expect(last.find(item => item.key === 'blockArtist')!.icon).toBe('person.slash');
    expect(last.find(item => item.key === 'blockTrack')!.icon).toBe('circle');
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
    // Play, Play Next and Add to Queue are a row across the top, as on a song's menu in a list.
    expect(entries.filter(entry => entry.row).map(entry => entry.id)).toEqual(['section:play']);
    expect(entries.map(entry => [entry.id, entry.children!.map(child => child.title)])).toEqual([
      ['section:play', ['Play', 'Play Next', 'Add to Queue']],
      ['section:playback', ['Playback Speed', 'Sleep Timer']],
      ['section:library', ['Add to Library', 'Add to a Playlist']],
      ['section:share', ['Share Song']],
      ['section:goTo', ['Go to Album']],
      ['section:queue', ['Move Up']],
      ['section:destructive', ['Unblock Pale Fruit', 'Remove from Queue', 'Block Artist', 'Remove Download', 'Block Song']],
    ]);
  });

  it('leads with the player\'s own entries when nothing plays the song', () => {
    const entries = playerMenuEntries([action('album', 'Go to album')], { afterPlay: [{ id: 'sleep:menu', title: 'Sleep Timer' }] });
    expect(entries.map(entry => entry.id)).toEqual(['section:playback', 'section:goTo']);
  });
});

// The song playing, as `trackActions` lists it: no Play or Play Next, its links and Track Info.
const playing: TrackAction[] = [
  action('last', 'Add to queue'),
  action('like', 'Save to library', { icon: 'heart' }),
  action('download', 'Download'),
  action('playlist', 'Add to playlist'),
  action('similarSongs', 'Similar songs'),
  action('share', 'Share'),
  action('album', 'Go to album', { subtitle: 'Harbor Lights' }),
  action('artist', 'Go to artist', { subtitle: 'Pale Fruit' }),
  action('blockTrack', 'Block song'),
  action('blockArtist', 'Block artist'),
  action('info', 'Track info'),
];

describe('nowPlayingMenuSections', () => {
  it('is three groups: a row of symbols, one list of labelled rows, and Block as one red submenu', () => {
    const sections = nowPlayingMenuSections(playing);
    expect(sections.map(section => [section.group, section.items.map(item => item.title), Boolean(section.row)])).toEqual([
      ['palette', ['Save to Library', 'Download', 'Add to Playlist', 'Share'], true],
      ['list', ['Go to Album', 'Go to Artist', 'Track Info', 'Similar Songs', 'Add to Queue'], false],
      ['destructive', ['Block'], false],
    ]);
    // Share keeps its place in the row as a submenu of how long the link works.
    expect(sections[0]!.items.at(-1)!.children!.length).toBeGreaterThan(1);
    const block = sections.at(-1)!.items[0]!;
    expect(block).toMatchObject({ destructive: true, icon: 'nosign' });
    expect(block.children!.map(child => child.key)).toEqual(['blockTrack', 'blockArtist']);
    expect(nowPlayingMenuSections([...playing].reverse()).map(section => section.items.map(item => item.key)))
      .toEqual(sections.map(section => section.items.map(item => item.key)));
  });

  it('keeps artist subtitles when needed to distinguish two generic destinations', () => {
    const goTo = (list: TrackAction[]) => nowPlayingMenuSections(list).find(section => section.group === 'list')!.items
      .filter(item => item.action.id === 'album' || item.action.id === 'artist').map(item => item.subtitle);
    expect(goTo(playing)).toEqual([undefined, undefined]);
    expect(goTo([...playing, action('artist', 'Go to artist', { subtitle: 'VELA' })])).toEqual([undefined, 'Pale Fruit', 'VELA']);
  });

  it('does not print an artist twice when Go to already includes the name', () => {
    const artists = ['Daft Punk', 'Nile Rodgers'].map((name, i) =>
      action('artist', `Go to ${name}`, { subtitle: name, page: { page: 'artist', id: String(i) } }));
    const list = nowPlayingMenuSections(artists).find(section => section.group === 'list')!.items;
    expect(list.map(item => [item.title, item.subtitle, item.key])).toEqual([
      ['Go to Daft Punk', undefined, 'artist:0'],
      ['Go to Nile Rodgers', undefined, 'artist:1'],
    ]);
  });

  it('lists a failure and other submenus in words, and keeps a lone block entry flat', () => {
    const rated = nowPlayingMenuSections([...playing.filter(entry => entry.id !== 'blockArtist'),
      action('rating', 'Rating', { children: [action('rate', 'One star')] })]);
    expect(rated[0]!.items.map(item => item.key)).not.toContain('rating');
    expect(rated[1]!.items.at(-1)!.title).toBe('Rating');
    expect(rated.at(-1)!.items.map(item => item.key)).toEqual(['blockTrack']);
    const failed = nowPlayingMenuSections([action('like', 'Couldn’t save', { icon: 'exclamationmark.circle' }), action('download', 'Download'),
      action('share', 'Share')]);
    // Two symbols are no row: they join the list.
    expect(failed.map(section => section.group)).toEqual(['list']);
  });
  it('keeps unblocking last, with Block, though it is not red', () => {
    const blocked = (ids: TrackActionId[]) => nowPlayingMenuSections([
      ...playing.filter(entry => entry.id !== 'blockTrack' && entry.id !== 'blockArtist'),
      ...ids.map(id => action(id, id.startsWith('un') ? `Unblock ${id.endsWith('Track') ? 'song' : 'artist'}` : `Block ${id.endsWith('Track') ? 'song' : 'artist'}`)),
    ]);
    const lastOf = (sections: ReturnType<typeof nowPlayingMenuSections>) => sections.at(-1)!;
    const both = blocked(['unblockTrack', 'unblockArtist']);
    expect(both.find(section => section.group === 'list')!.items.map(item => item.action.id)).not.toContain('unblockTrack');
    expect(lastOf(both)).toMatchObject({ group: 'destructive' });
    expect(lastOf(both).items).toHaveLength(1);
    expect(lastOf(both).items[0]).toMatchObject({ title: 'Unblock', icon: 'checkmark.circle' });
    expect(lastOf(both).items[0]!.destructive).toBeUndefined();
    expect(lastOf(both).items[0]!.children!.map(child => child.key)).toEqual(['unblockTrack', 'unblockArtist']);
    // One blocked and one not: still one submenu, red, as it can block.
    const mixed = blocked(['unblockTrack', 'blockArtist']);
    expect(lastOf(mixed).items).toHaveLength(1);
    expect(lastOf(mixed).items[0]).toMatchObject({ title: 'Block', destructive: true });
    expect(lastOf(mixed).items[0]!.children!.map(child => child.key)).toEqual(['unblockTrack', 'blockArtist']);
    // A lone unblock stays flat, at the end.
    const lone = blocked(['unblockArtist']);
    expect(lastOf(lone).items.map(item => item.key)).toEqual(['unblockArtist']);
    expect(nowPlayingMenuEntries(lone.flatMap(section => section.items.map(item => item.action))).at(-1)!.children!.map(child => child.id))
      .toEqual(['unblockArtist']);
  });

  it('leaves out what Now Playing\'s own controls do', () => {
    const keys = nowPlayingMenuSections([...playing, action('play', 'Play'), action('resume', 'Resume')]).flatMap(section => section.items.map(item => item.key));
    expect(keys).not.toContain('play');
    expect(keys).not.toContain('resume');
  });
});

describe('nowPlayingMenuEntries', () => {
  it('puts the player\'s Playback Speed and Sleep Timer at the end of the list, before the red entries', () => {
    const entries = nowPlayingMenuEntries(playing, [{ id: 'speed:menu', title: 'Playback Speed' }, { id: 'sleep:menu', title: 'Sleep Timer' }]);
    expect(entries.map(entry => entry.id)).toEqual(['section:palette', 'section:list', 'section:destructive']);
    expect(entries[0]).toMatchObject({ row: true, compact: true });
    expect(entries[1]!.children!.slice(-2).map(entry => entry.id)).toEqual(['speed:menu', 'sleep:menu']);
    expect(nowPlayingMenuEntries([action('album', 'Go to album')], [{ id: 'sleep:menu', title: 'Sleep Timer' }]).map(entry => entry.id))
      .toEqual(['section:list']);
  });
});
