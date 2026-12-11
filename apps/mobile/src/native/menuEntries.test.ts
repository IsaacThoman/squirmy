import { describe, expect, it, vi } from 'vitest';
import { ratingAction, trackActionKey, type TrackAction } from '../library/trackActionList';
import { choiceEntryId, findEntry, findRowAction, isChoiceEntry, menuEntriesJson, menuTitle, rowMenuEntries, runRowEntry, runTrackEntry, trackMenuEntries } from './menuEntries';

const actions: TrackAction[] = [
  { id: 'play', title: 'Play now', icon: 'play.fill' },
  { id: 'artist', title: 'Go to Björk', subtitle: 'Björk', icon: 'music.mic', page: { page: 'artist', id: 'ar1' } },
  { id: 'artist', title: 'Go to Thom Yorke', subtitle: 'Thom Yorke', icon: 'music.mic', page: { page: 'artist', id: 'ar2' } },
  ratingAction({ rating: 4 }),
  { id: 'remove', title: 'Remove from playlist', icon: 'minus.circle', destructive: true },
];

describe('trackMenuEntries', () => {
  it('cuts the menu into sections in a fixed order, destructive last, naming each entry by its action key', () => {
    const entries = trackMenuEntries(actions);
    expect(entries.map(entry => [entry.id, entry.inline])).toEqual([
      ['section:play', true], ['section:library', true], ['section:goTo', true], ['section:destructive', true]]);
    expect(entries.map(entry => entry.children!.map(child => child.id))).toEqual([['play'], ['rating'], ['artist:ar1', 'artist:ar2'], ['remove']]);
    expect(entries[3]!.children![0]).toMatchObject({ title: 'Remove from Playlist', destructive: true });
  });

  it('names entries in title case, leaving names as they are', () => {
    const entries = trackMenuEntries(actions).flatMap(entry => entry.children!);
    expect(entries.map(entry => entry.title)).toEqual(['Play', 'Rating: 4 Stars', 'Go to Björk', 'Go to Thom Yorke', 'Remove from Playlist']);
  });

  it('checks the rating chosen, its stars without a symbol each', () => {
    const rating = trackMenuEntries(actions)[1]!.children![0]!;
    expect(rating.children!.map(entry => [entry.id, entry.title, entry.icon, entry.checked]))
      .toEqual([['rate:5', '5 Stars', undefined, undefined], ['rate:4', '4 Stars', undefined, true], ['rate:3', '3 Stars', undefined, undefined],
        ['rate:2', '2 Stars', undefined, undefined], ['rate:1', '1 Star', undefined, undefined], ['rate:0', 'No Rating', undefined, undefined]]);
  });

  it('turns blocking red and gives Block song and Block artist a symbol each', () => {
    const entries = trackMenuEntries([
      { id: 'play', title: 'Play now', icon: 'play.fill' },
      { id: 'blockTrack', title: 'Block song', icon: 'nosign' },
      { id: 'blockArtist', title: 'Block artist', icon: 'nosign' },
      { id: 'want', title: 'Add to wantlist', icon: 'star' },
    ]);
    expect(entries.map(entry => entry.id)).toEqual(['section:play', 'section:library', 'section:destructive']);
    // One Block submenu, so the menu fits without scrolling.
    expect(entries[2]!.children).toEqual([{ id: 'section:block', title: 'Block', icon: 'nosign', destructive: true, children: [
      { id: 'blockTrack', title: 'Block Song', icon: 'nosign', destructive: true },
      { id: 'blockArtist', title: 'Block Artist', icon: 'person.slash', destructive: true }] }]);
    expect(entries[1]!.children![0]).toEqual({ id: 'want', title: 'Add to Wantlist', icon: 'bookmark' });
  });

  it('does not mark an Unblock submenu as destructive', () => {
    const entries = trackMenuEntries([
      { id: 'play', title: 'Play now', icon: 'play.fill' },
      { id: 'unblockTrack', title: 'Unblock song', icon: 'checkmark.circle' },
      { id: 'unblockArtist', title: 'Unblock artist', icon: 'checkmark.circle' },
    ]);
    expect(entries[1]!.children).toEqual([{ id: 'section:block', title: 'Unblock', icon: 'checkmark.circle', children: [
      { id: 'unblockTrack', title: 'Unblock Song', icon: 'checkmark.circle' },
      { id: 'unblockArtist', title: 'Unblock Artist', icon: 'person' }] }]);
  });

  it('lays what plays out as a row across the top when it is two or three entries', () => {
    const entries = trackMenuEntries([
      { id: 'play', title: 'Play now', icon: 'play.fill' },
      { id: 'next', title: 'Play next', icon: 'text.line.first.and.arrowtriangle.forward' },
      { id: 'last', title: 'Add to queue', icon: 'text.line.last.and.arrowtriangle.forward' },
      { id: 'share', title: 'Share', icon: 'square.and.arrow.up' },
    ]);
    expect(entries.map(entry => [entry.id, entry.row])).toEqual([['section:play', true], ['section:library', undefined]]);
    expect(trackMenuEntries(actions)[0]!.row).toBeUndefined();
  });

  it('runs a blocking entry from inside its submenu, and leaves a lone one where it is', () => {
    const blocking: TrackAction[] = [
      { id: 'play', title: 'Play now', icon: 'play.fill' },
      { id: 'blockTrack', title: 'Block song', icon: 'nosign' },
      { id: 'unblockArtist', title: 'Unblock artist', icon: 'nosign' },
    ];
    const run = vi.fn();
    runTrackEntry(blocking, 'unblockArtist', run);
    expect(run).toHaveBeenCalledWith(blocking[2]);
    expect(trackMenuEntries(blocking.slice(0, 2))[1]!.children).toEqual([{ id: 'blockTrack', title: 'Block Song', icon: 'nosign', destructive: true }]);
  });

  it('puts what keeps a song in a compact row of symbols, unless one is a submenu or a failure', () => {
    const library: TrackAction[] = [
      { id: 'play', title: 'Play now', icon: 'play.fill' },
      { id: 'like', title: 'Save to library', icon: 'heart' },
      { id: 'download', title: 'Download', icon: 'arrow.down.circle' },
      { id: 'playlist', title: 'Add to playlist', icon: 'text.badge.plus' },
      { id: 'share', title: 'Share', icon: 'square.and.arrow.up' },
    ];
    const section = trackMenuEntries(library)[1]!;
    expect(section).toMatchObject({ id: 'section:library', row: true, compact: true });
    expect(section.children!.map(entry => entry.title)).toEqual(['Save to Library', 'Download', 'Add to Playlist', 'Share']);
    expect(trackMenuEntries([...library, ratingAction({ rating: 4 })])[1]!.compact).toBeUndefined();
    const failure = library.map(action => (action.id === 'like' ? { ...action, title: 'Couldn’t save to library. Try again', icon: 'exclamationmark.circle' } : action));
    expect(trackMenuEntries(failure)[1]!.compact).toBeUndefined();
    expect(trackMenuEntries(failure)[1]!.children![0]).toMatchObject({ icon: 'exclamationmark.circle' });
  });

  it('draws the library entry as the heart the row and Now Playing save with, not ＋ and ⊖', () => {
    const entries = trackMenuEntries([{ id: 'play', title: 'Play now', icon: 'play.fill' }, { id: 'like', title: 'Save to library', icon: 'heart' }]);
    expect(entries[1]!.children![0]).toMatchObject({ icon: 'heart' });
    const removing = trackMenuEntries([{ id: 'play', title: 'Play now', icon: 'play.fill' }, { id: 'unlike', title: 'Remove from library', icon: 'heart.slash' }]);
    expect(removing[1]!.children![0]).toMatchObject({ icon: 'heart.slash' });
    const row = trackMenuEntries([
      { id: 'like', title: 'Save to library', icon: 'heart' },
      { id: 'download', title: 'Download', icon: 'arrow.down.circle' },
      { id: 'playlist', title: 'Add to playlist', icon: 'text.badge.plus' },
    ]);
    expect(row.map(entry => entry.icon)).toEqual(['heart', 'arrow.down.circle', 'text.badge.plus']);
  });

  it('makes Share a submenu of how long the link works, and runs the choice with its lifetime', () => {
    const sharing: TrackAction[] = [{ id: 'play', title: 'Play now', icon: 'play.fill' }, { id: 'share', title: 'Share', icon: 'square.and.arrow.up' }];
    const share = trackMenuEntries(sharing)[1]!.children![0]!;
    expect(share.children!.map(child => [child.title, child.icon])).toEqual([
      ['For 1 Day', undefined], ['For 7 Days', undefined], ['For 30 Days', undefined], ['Until I Revoke It', undefined]]);
    const run = vi.fn();
    runTrackEntry(sharing, share.children![1]!.id, run);
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ id: 'share', expiresIn: '7d' }));
  });

  it('gives each Share choice the bound command, for menus that run what they are handed', () => {
    const bound = vi.fn();
    const sharing: TrackAction[] = [{ id: 'share', title: 'Share', icon: 'square.and.arrow.up', run: bound }];
    const share = trackMenuEntries(sharing)[0]!;
    let chosen: TrackAction | undefined;
    runTrackEntry(sharing, share.children!.at(-1)!.id, action => { chosen = action; });
    chosen!.run!();
    expect(bound).toHaveBeenCalledWith('never');
  });

  it('keeps a menu of one section flat', () => {
    expect(trackMenuEntries([{ id: 'play', title: 'Play now', icon: 'play.fill' }, { id: 'next', title: 'Play next', icon: 'text.line.first.and.arrowtriangle.forward' }]))
      .toEqual([{ id: 'play', title: 'Play', icon: 'play.fill' }, { id: 'next', title: 'Play Next', icon: 'text.line.first.and.arrowtriangle.forward' }]);
  });

  it('gives the native menu only what it draws, so the same menu is the same string', () => {
    const json = menuEntriesJson(trackMenuEntries(actions));
    expect(json).toBe(menuEntriesJson(trackMenuEntries(actions.map(action => ({ ...action })))));
    expect(JSON.parse(json)[2].children[0]).toEqual({ id: 'artist:ar1', title: 'Go to Björk', icon: 'music.mic' });
    expect(json).not.toContain('subtitle');
    expect(json).not.toContain('"action"');
  });
});

describe('rowMenuEntries', () => {
  it('keeps a submenu\'s choices, and finds the one chosen inside it', () => {
    const week = { title: 'For 7 Days', icon: '' };
    const actions = [{ title: 'Share', icon: 'square.and.arrow.up', children: [{ title: 'For 1 Day', icon: '' }, week] }, { title: 'Save to library', icon: 'heart' }];
    const entries = rowMenuEntries(actions);
    expect(entries.map(entry => entry.children![0])).toEqual([
      { id: 'Save to library', title: 'Save to Library', icon: 'heart' },
      { id: 'Share', title: 'Share', icon: 'square.and.arrow.up', children: [{ id: 'For 1 Day', title: 'For 1 Day' }, { id: 'For 7 Days', title: 'For 7 Days' }] },
    ]);
    expect(findRowAction(actions, 'For 7 Days')).toBe(week);
    expect(findRowAction(actions, 'Share')).toBe(actions[0]);
  });

  it('sorts a collection\'s actions into sections by symbol, named by their own titles', () => {
    const entries = rowMenuEntries([
      { title: 'Similar songs', icon: 'waveform' },
      { title: 'Delete Playlist', icon: 'trash', destructive: true },
      { title: 'Play next', icon: 'text.line.first.and.arrowtriangle.forward' },
      { title: 'Rename', icon: 'pencil' },
      { title: 'Share', icon: 'square.and.arrow.up' },
      { title: 'Save to library', icon: 'heart' },
    ]);
    expect(entries.map(entry => entry.children!.map(child => [child.id, child.title]))).toEqual([
      [['Play next', 'Play Next']], [['Save to library', 'Save to Library']], [['Share', 'Share']],
      [['Similar songs', 'Similar Songs']], [['Rename', 'Rename']], [['Delete Playlist', 'Delete Playlist']]]);
  });

  it('saves a collection with the heart and removes it with the slashed heart, as a song', () => {
    expect(rowMenuEntries([{ title: 'Save to library', icon: 'heart' }, { title: 'Remove from library', icon: 'heart.slash' }]))
      .toEqual([{ id: 'Save to library', title: 'Save to Library', icon: 'heart' }, { id: 'Remove from library', title: 'Remove from Library', icon: 'heart.slash' }]);
  });

  it('makes an action\'s choices a submenu of headed sections, the one in force checked, after what goes to', () => {
    const entries = rowMenuEntries([
      { title: 'Go to artist', icon: 'music.mic' },
      { title: 'Audio format', icon: 'square.stack', choices: [
        { heading: 'Plays by default', options: [{ id: 'automatic', title: 'Automatic', subtitle: 'Best stereo', checked: true }] },
        { heading: 'Stereo', options: [{ id: 'r:lossless', title: 'Lossless', subtitle: 'FLAC · 16-bit/44.1 kHz · On demand' }] },
        { options: [{ id: 'retry-formats', title: 'Retry checking formats' }] },
      ] },
    ]);
    expect(entries.map(entry => entry.id)).toEqual(['section:goTo', 'section:edit']);
    const format = entries[1]!.children![0]!;
    expect(format).toMatchObject({ id: 'Audio format', title: 'Audio Format', icon: 'square.stack' });
    expect(format).not.toHaveProperty('subtitle');
    expect(format.children!.map(section => [section.title, section.inline, section.children!.map(({ id, title, subtitle, checked }) => ({ id, title, subtitle, checked }))]))
      .toEqual([
        ['Plays by default', true, [{ id: choiceEntryId('Audio format', 'automatic'), title: 'Automatic', subtitle: 'Best stereo', checked: true }]],
        ['Stereo', true, [{ id: choiceEntryId('Audio format', 'r:lossless'), title: 'Lossless', subtitle: 'FLAC · 16-bit/44.1 kHz · On demand', checked: undefined }]],
        ['', true, [{ id: choiceEntryId('Audio format', 'retry-formats'), title: 'Retry Checking Formats', subtitle: undefined, checked: undefined }]],
      ]);
    expect(format.children!.flatMap(section => section.children!).every(choice => isChoiceEntry(choice.id))).toBe(true);
    expect(isChoiceEntry('Audio format')).toBe(false);
  });

  it('runs an action or one of its choices by its entry\'s id', () => {
    const lossless = vi.fn();
    const artist = vi.fn();
    const actions = [
      { title: 'Go to artist', icon: 'music.mic', onPress: artist },
      { title: 'Audio format', icon: 'square.stack', onPress: vi.fn(), choices: [{ options: [{ id: 'r:lossless', title: 'Lossless', onPress: lossless }] }] },
    ];
    runRowEntry(actions, choiceEntryId('Audio format', 'r:lossless'));
    runRowEntry(actions, 'Go to artist');
    runRowEntry(actions, choiceEntryId('Audio format', 'gone'));
    expect(lossless).toHaveBeenCalledOnce();
    expect(artist).toHaveBeenCalledOnce();
    expect(actions[1]!.onPress).not.toHaveBeenCalled();
  });

  it('turns Block red and the wantlist\'s star into a bookmark', () => {
    expect(rowMenuEntries([{ title: 'Add to wantlist', icon: 'star' }, { title: 'Block artist', icon: 'nosign' }]).map(entry => entry.children))
      .toEqual([[{ id: 'Add to wantlist', title: 'Add to Wantlist', icon: 'bookmark' }], [{ id: 'Block artist', title: 'Block Artist', icon: 'nosign', destructive: true }]]);
  });
});

describe('menuTitle', () => {
  it('title-cases the menu vocabulary and leaves sentences and names alone', () => {
    expect(['Play now', 'Add to queue', 'Continue from here', 'Pin to top', 'Go to album', 'Go to deadmau5', 'More by Björk',
      'Couldn’t save to library. Try again', 'Remove download', 'Audio format', 'Past Runs'].map(menuTitle))
      .toEqual(['Play', 'Add to Queue', 'Continue from Here', 'Pin to Top', 'Go to Album', 'Go to deadmau5', 'More by Björk',
        'Couldn’t save to library. Try again', 'Remove Download', 'Audio Format', 'Past Runs']);
  });
});

describe('runTrackEntry', () => {
  it('runs the chosen action, in a submenu too, and nothing for an unknown entry', () => {
    const run = vi.fn();
    runTrackEntry(actions, 'artist:ar2', run);
    runTrackEntry(actions, 'rate:0', run);
    runTrackEntry(actions, 'gone', run);
    expect(run.mock.calls.map(([action]) => trackActionKey(action))).toEqual(['artist:ar2', 'rate:0']);
  });
});

describe('findEntry', () => {
  it('looks through nested entries by the given name', () => {
    const tree = [{ name: 'a' }, { name: 'b', children: [{ name: 'c' }] }];
    expect(findEntry(tree, 'c', item => item.name)).toEqual({ name: 'c' });
    expect(findEntry(tree, 'd', item => item.name)).toBeUndefined();
  });
});

describe('menuEntriesJson', () => {
  it('carries a subtitle and a spoken label only when an entry has them', () => {
    const entries = JSON.parse(menuEntriesJson([
      { id: 'sleep:menu', title: 'Sleep Timer', subtitle: '12:04', label: 'Sleep timer, 12:04 left', children: [{ id: 'sleep:15', title: '15 Minutes', checked: true }] },
      { id: 'speed:menu', title: 'Playback Speed', subtitle: '', label: '' },
    ])) as Record<string, unknown>[];
    expect(entries[0]).toMatchObject({ subtitle: '12:04', label: 'Sleep timer, 12:04 left', children: [{ id: 'sleep:15', checked: true }] });
    expect(entries[1]).not.toHaveProperty('subtitle');
    expect(entries[1]).not.toHaveProperty('label');
  });
});
