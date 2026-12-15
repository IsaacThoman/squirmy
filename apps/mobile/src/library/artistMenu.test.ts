import { describe, expect, it, vi } from 'vitest';
import { artistMenu, type ArtistMenuState } from './artistMenu';

const runners = () => ({ play: vi.fn(), enqueue: vi.fn(), similarSongs: vi.fn(), share: vi.fn(), toggleBlocked: vi.fn() });
const loaded: ArtistMenuState = { offline: false, placeholder: false, blocked: false, playable: true, topSongs: 10 };

describe('artistMenu', () => {
  it('leads with what plays the top songs, then Similar songs, Share and Block', () => {
    const run = runners();
    const menu = artistMenu(loaded, run);
    expect(menu.map(entry => entry.title)).toEqual(['Play', 'Shuffle', 'Play next', 'Add to queue', 'Similar songs', 'Share', 'Block artist']);
    expect(menu.filter(entry => entry.quick).length).toBe(4);
    menu[1]!.onPress();
    expect(run.play).toHaveBeenCalledWith(true);
    menu[3]!.onPress();
    expect(run.enqueue).toHaveBeenCalledWith('last');
    expect(menu.filter(entry => entry.destructive).map(entry => entry.title)).toEqual(['Block artist']);
  });

  it('offers no playing for an artist that does not play, and only unblocking for a blocked one', () => {
    expect(artistMenu({ ...loaded, topSongs: 0 }, runners()).some(entry => entry.quick)).toBe(false);
    expect(artistMenu({ ...loaded, blocked: true, playable: false }, runners()).map(entry => entry.title)).toEqual(['Share', 'Unblock artist']);
    expect(artistMenu({ ...loaded, blocked: true, playable: false }, runners()).some(entry => entry.destructive)).toBe(false);
  });

  it('has nothing offline, and before the page loads only blocking', () => {
    expect(artistMenu({ ...loaded, offline: true }, runners())).toEqual([]);
    expect(artistMenu({ ...loaded, placeholder: true }, runners()).map(entry => entry.title)).toEqual(['Block artist']);
  });

  it('hides Share, Block artist and optional Similar songs when unsupported', () => {
    expect(artistMenu({ ...loaded, share: false, blocks: false, similar: true }, runners()).map(entry => entry.title))
      .toEqual(['Play', 'Shuffle', 'Play next', 'Add to queue', 'Similar songs']);
    expect(artistMenu({ ...loaded, share: false, blocks: false, similar: false }, runners()).map(entry => entry.title))
      .toEqual(['Play', 'Shuffle', 'Play next', 'Add to queue']);
    expect(artistMenu({ ...loaded, placeholder: true, share: false, blocks: false }, runners())).toEqual([]);
  });
});
