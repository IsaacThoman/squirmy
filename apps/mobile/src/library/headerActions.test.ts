import { describe, expect, it, vi } from 'vitest';
import type { AlbumNavProps } from './AlbumButtons';
import { overflowMenu, planHeaderActions } from './headerActions';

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
