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

  it('makes a ⋯ when there is none, and leaves a busy one empty', () => {
    expect(planNavGroup([download, share]).group[1]).toMatchObject({ icon: 'ellipsis', menu: [{ title: 'Share' }] });
    const busy: AlbumNavProps = { icon: 'ellipsis', label: 'Deleting A', busy: true, onPress: () => undefined };
    expect(planNavGroup([download, reorder, busy, share]).group).toEqual([download, busy]);
  });
});
