import { describe, expect, it, vi } from 'vitest';
import { artistMenu, type ArtistMenuState } from './artistMenu';

const runners = () => ({ play: vi.fn(), enqueue: vi.fn(), similarSongs: vi.fn(), share: vi.fn(), toggleBlocked: vi.fn() });
const loaded: ArtistMenuState = { android: true, offline: false, placeholder: false, blocked: false, playable: true, topSongs: 10 };

describe('artistMenu', () => {
  it('keeps the iOS menu as it was', () => {
    expect(artistMenu({ ...loaded, android: false }, runners()).map(entry => entry.title)).toEqual(['Similar songs', 'Block artist']);
  });

  it('leads the Android sheet with the quick row of the top songs, then Share', () => {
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
});
