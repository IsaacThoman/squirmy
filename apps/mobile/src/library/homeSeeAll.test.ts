import { describe, expect, it } from 'vitest';
import { homeSeeAll } from './homeSeeAll';

describe('homeSeeAll', () => {
  it('opens the history from Recently played, and the server’s music from New on this server', () => {
    expect(homeSeeAll({ id: 'recently-played', kind: 'items' })).toEqual({ page: 'playlist', id: 'recent' });
    expect(homeSeeAll({ id: 'recently-added', kind: 'albums' })).toBe('server');
  });

  it('opens a page of every song only for a song row longer than it shows', () => {
    const tracks = (count: number) => Array.from({ length: count }, (_, index) => index);
    expect(homeSeeAll({ id: 'top-tracks', kind: 'tracks', tracks: tracks(6) })).toEqual({ page: 'songs', id: 'home~top-tracks' });
    expect(homeSeeAll({ id: 'top-tracks', kind: 'tracks', tracks: tracks(5) })).toBeNull();
    expect(homeSeeAll({ id: 'mixes', kind: 'items' })).toBeNull();
  });
});
