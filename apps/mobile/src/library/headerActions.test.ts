import { describe, expect, it, vi } from 'vitest';
import type { AlbumNavProps } from './AlbumButtons';
import type { RowAction } from './BrowseControls';
import { anchoredMenu, overflowMenu, planHeaderActions, planNavGroup } from './headerActions';

const heart: AlbumNavProps = { icon: 'heart', label: 'Save A to library', onPress: () => undefined };
const download: AlbumNavProps = { icon: 'arrow.down.circle', label: 'Download A', onPress: () => undefined };
const menu: AlbumNavProps = { icon: 'ellipsis', label: 'More options for A', menu: [] };
const reorder: AlbumNavProps = { icon: 'arrow.up.arrow.down', role: 'reorder', label: 'Reorder songs', onPress: () => undefined };
const share: AlbumNavProps = { icon: 'square.and.arrow.up', role: 'share', label: 'Share A', onPress: () => undefined };

describe('planHeaderActions', () => {
  it('keeps the heart and the download in the bar and moves reordering and sharing into ⋮', () => {
    const plan = planHeaderActions([download, reorder, false, menu, share]);
    expect(plan.bar).toEqual([download]);
    expect(plan.menu).toBe(menu);
    expect(plan.reorder).toBe(reorder);
    expect(plan.moved).toEqual([reorder, share]);
    expect(planHeaderActions([heart, download, menu]).bar).toEqual([heart, download]);
  });

  it('makes a ⋮ for moved buttons when the page has none', () => {
    const plan = planHeaderActions([download, share]);
    expect(plan.menu).toMatchObject({ icon: 'ellipsis', menu: [] });
    expect(plan.moved).toEqual([share]);
    expect(planHeaderActions([heart]).menu).toBeUndefined();
  });
});

describe('overflowMenu', () => {
  const play = { title: 'Play', icon: 'play.fill', onPress: () => undefined };
  const remove = { title: 'Delete Playlist', icon: 'trash', destructive: true, onPress: () => undefined };

  it('puts moved buttons before a destructive end, which stays last', () => {
    expect(overflowMenu([play, remove], [reorder, share], () => undefined).map(action => action.title))
      .toEqual(['Play', 'Reorder songs', 'Share', 'Delete Playlist']);
    expect(overflowMenu([play], [share], () => undefined).map(action => action.title)).toEqual(['Play', 'Share']);
  });

  it('opens a moved button’s choices instead of pressing it', () => {
    const openChoices = vi.fn();
    const versions: AlbumNavProps = { icon: 'square.stack', role: 'versions', label: 'Audio format for A, FLAC', choices: [{ options: [] }] };
    const [entry] = overflowMenu([], [versions], openChoices);
    expect(entry!.title).toBe('Audio format');
    entry!.onPress();
    expect(openChoices).toHaveBeenCalledWith(versions);
  });
});

describe('anchoredMenu', () => {
  const action = (title: string, extra: Partial<RowAction> = {}): RowAction => ({ title, icon: 'circle', onPress: vi.fn(), ...extra });

  it('groups a short menu: the quick actions, the rest, then the destructive end, each after a divider', () => {
    const menu = anchoredMenu([
      action('Play', { quick: true }), action('Shuffle', { quick: true }),
      action('Similar songs'), action('Share'), action('Block artist', { destructive: true }),
    ]);
    expect(menu?.map(entry => [entry.title, Boolean(entry.divider), Boolean(entry.destructive)])).toEqual([
      ['Play', false, false], ['Shuffle', false, false],
      ['Similar songs', true, false], ['Share', false, false],
      ['Block artist', true, true],
    ]);
  });

  it('leaves a menu with more than three actions beside its quick row to a sheet', () => {
    expect(anchoredMenu([action('Play', { quick: true }), action('A'), action('B'), action('C'), action('D')])).toBeNull();
    expect(anchoredMenu([])).toBeNull();
  });

  it('starts with no divider when there is no quick row', () => {
    expect(anchoredMenu([action('Share'), action('Block artist', { destructive: true })])?.map(entry => Boolean(entry.divider))).toEqual([false, true]);
  });
});

describe('planNavGroup', () => {
  const remove: RowAction = { title: 'Delete playlist', icon: 'trash', destructive: true, onPress: () => undefined };
  const owned: AlbumNavProps = { ...menu, menu: [remove] };

  it('keeps one group of heart, download and ⋯, with reordering and sharing in ⋯ before what is destructive', () => {
    const { group, done } = planNavGroup([download, reorder, false, owned, share]);
    expect(done).toBeUndefined();
    expect(group.map(button => button.icon)).toEqual(['arrow.down.circle', 'ellipsis']);
    expect(group[1]!.menu!.map(action => action.title)).toEqual(['Reorder songs', 'Share', 'Delete playlist']);
    expect(planNavGroup([heart, download, menu]).group).toEqual([heart, download, menu]);
  });

  it('shows Done alone while the songs are reordered', () => {
    const editing = { ...reorder, selected: true };
    expect(planNavGroup([download, editing, owned, share])).toEqual({ group: [], done: editing });
  });

  it('moves an album\'s Audio Format into ⋯ as a submenu that says the choice in force, the bar keeping heart, download and ⋯', () => {
    const pick = vi.fn();
    const versions: AlbumNavProps = {
      icon: 'square.stack', role: 'versions', label: 'Audio format for A, Automatic',
      choices: [{ heading: 'Plays by default', options: [{ id: 'automatic', title: 'Automatic', checked: true, onPress: pick }] }],
    };
    const play: RowAction = { title: 'Play', icon: 'play.fill', onPress: () => undefined };
    const albumMenu: AlbumNavProps = { ...menu, menu: [play] };
    const { group } = planNavGroup([heart, download, versions, albumMenu]);
    expect(group.map(button => button.icon)).toEqual(['heart', 'arrow.down.circle', 'ellipsis']);
    expect(group[2]!.busy).toBeUndefined();
    const format = group[2]!.menu!.at(-1)!;
    expect(format).toMatchObject({ title: 'Audio format', icon: 'square.stack', choices: versions.choices });
    expect(format.children).toBeUndefined();
  });

  it('spins ⋯ while a format pick is on its way, and keeps the entry after a refused one', () => {
    const versions: AlbumNavProps = { icon: 'exclamationmark.circle', role: 'versions', label: 'Couldn’t change', choices: [{ options: [] }] };
    expect(planNavGroup([{ ...versions, busy: true }, owned]).group[0]).toMatchObject({ icon: 'ellipsis', busy: true });
    const failed = planNavGroup([{ ...versions, failed: true }, owned]).group[0]!;
    expect(failed.menu!.find(action => action.title === 'Audio format')).toMatchObject({ icon: 'square.stack', choices: versions.choices });
  });

  it('moves Most Played’s Time Range into ⋯ as a submenu on iOS and an overflow choice sheet on Android', () => {
    const pick = vi.fn();
    const timeRange: AlbumNavProps = {
      icon: 'clock', role: 'timeRange', label: 'Time range, Last 90 Days',
      choices: [{ options: [{ id: '90d', title: 'Last 90 Days', checked: true, onPress: pick }] }],
    };
    const play: RowAction = { title: 'Play', icon: 'play.fill', onPress: () => undefined };
    const mixMenu: AlbumNavProps = { ...menu, menu: [play] };
    const { group } = planNavGroup([heart, timeRange, mixMenu]);
    expect(group.map(button => button.icon)).toEqual(['heart', 'ellipsis']);
    expect(group[1]!.menu!.at(-1)).toMatchObject({ title: 'Time range', icon: 'clock', choices: timeRange.choices });

    const openChoices = vi.fn();
    const [androidEntry] = overflowMenu([], [timeRange], openChoices);
    expect(androidEntry).toMatchObject({ title: 'Time range', icon: 'clock' });
    androidEntry!.onPress();
    expect(openChoices).toHaveBeenCalledWith(timeRange);
  });

  it('makes a ⋯ when there is none, and leaves a busy one empty', () => {
    expect(planNavGroup([download, share]).group[1]).toMatchObject({ icon: 'ellipsis', menu: [{ title: 'Share' }] });
    const busy: AlbumNavProps = { icon: 'ellipsis', label: 'Deleting A', busy: true, onPress: () => undefined };
    expect(planNavGroup([download, reorder, busy, share]).group).toEqual([download, busy]);
  });
});
