import { searchItemKey, type SearchItem } from '@squirmy/client-core';
import type { AlbumSummary, ArtistSummary, PlaylistSummary, SearchResults, TrackSummary } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import { reuseUnchanged, searchEnd, searchItems, searchNotice, searchNoticeText, searchStage } from './search';

const artist = (id: string, inLibrary = true): ArtistSummary => ({ id, mbid: null, name: id, image: null, inLibrary, blocked: false });
const album = (id: string, availability: AlbumSummary['availability'] = 'full'): AlbumSummary => ({
  id, mbid: null, title: id, artistCredit: 'Artist', artists: [], year: null, type: 'album', artwork: null, availability,
  trackCount: 10, ownedTrackCount: availability === 'full' ? 10 : 0,
});
const track = (id: string, availability: TrackSummary['availability'] = 'server'): TrackSummary => ({
  id, mbid: null, title: id, artistCredit: 'Artist', artists: [], durationMs: 1, album: null, disc: null, position: null,
  availability, liked: false, explicit: null, hasLyrics: false, inLibrary: false, rating: null, blocked: false,
});
const playlist = (id: string, name: string): PlaylistSummary => ({
  id, name, description: null, ownerId: 'me', ownerName: 'me', isPublic: false, trackCount: 1, durationMs: 1, artworks: [], updatedAt: '2026-01-01T00:00:00.000Z', smart: false,
});
const results = (parts: Partial<SearchResults>): SearchResults => ({ artists: [], albums: [], tracks: [], provider: null, top: null, ranked: [], ...parts });
const requester = { role: 'member', canAcquire: true } as const;
const listener = { role: 'member', canAcquire: false } as const;
const keys = (items: readonly SearchItem[]) => items.map(searchItemKey);

it('renders server playlist names and credit-only tracks, with their credits', () => {
  const shared = playlist('public', 'Harbor Songs');
  const song = { ...track('credit'), title: 'Low Tide' };
  const shown = searchItems(results({ playlists: [shared], credits: [{ track: song, matched: [{ artist: { id: 'hale', name: 'Harbor Hale' }, role: 'composer' }] }] }), undefined, null, 'harbor');
  expect(keys(shown)).toEqual(['playlist:public', 'track:credit']);
  expect(shown[1]).toMatchObject({ matchDetail: 'Composer · Harbor Hale' });
});

it('lists songs found by their lyrics where the server ranked them, not after the rest', () => {
  const [title, lyric] = [{ ...track('title'), title: 'Just Like Rain' }, { ...track('lyric'), title: 'Low Tide' }];
  const shown = searchItems(results({
    tracks: [title, lyric], ranked: [{ type: 'track', id: 'lyric', score: 0.6 }, { type: 'track', id: 'title', score: 0.25 }],
    // Weaker lyric matches stay in the Lyrics filter.
    lyrics: [{ track: { ...track('weak'), title: 'Weak' }, snippet: 'rain, just like' }],
  }), undefined, null, 'like the rain that fell');
  expect(keys(shown)).toEqual(['track:lyric', 'track:title']);
});

describe('searchItems', () => {
  it('mixes every kind in the order the servers ranked them, without repeats', () => {
    const items = searchItems(
      results({ albums: [album('mine')], tracks: [track('played')], ranked: [{ type: 'album', id: 'mine', score: 0.6 }, { type: 'track', id: 'played', score: 0.5 }] }),
      results({
        artists: [artist('tate', false)], albums: [album('mine')], tracks: [track('played')],
        ranked: [{ type: 'artist', id: 'tate', score: 0.8 }, { type: 'track', id: 'played', score: 0.7 }],
      }),
      requester, 'tate',
    );
    expect(keys(items)).toEqual(['artist:tate', 'track:played', 'album:mine']);
  });

  it('lists the viewer’s playlists whose name matches, on the same scale', () => {
    const items = searchItems(
      results({ artists: [artist('x')], ranked: [{ type: 'artist', id: 'x', score: 0.5 }] }), undefined, requester, 'road',
      [playlist('p1', 'Road Trip'), playlist('p2', 'Gym')],
    );
    expect(keys(items)).toEqual(['playlist:p1', 'artist:x']);
  });

  it('scores down what the viewer cannot play', () => {
    const catalog = results({ tracks: [track('gray', 'on_demand'), track('plays')], ranked: [{ type: 'track', id: 'gray', score: 0.7 }, { type: 'track', id: 'plays', score: 0.6 }] });
    expect(keys(searchItems(undefined, catalog, requester, 'x'))).toEqual(['track:gray', 'track:plays']);
    expect(keys(searchItems(undefined, catalog, listener, 'x'))).toEqual(['track:plays', 'track:gray']);
  });
});

describe('searchStage', () => {
  it('waits for both answers, or for a moment after the library’s', () => {
    expect(searchStage({ library: false, catalog: false, catalogFailed: false, waited: false })).toBe('wait');
    expect(searchStage({ library: true, catalog: false, catalogFailed: false, waited: false })).toBe('wait');
    expect(searchStage({ library: true, catalog: false, catalogFailed: false, waited: true })).toBe('partial');
    expect(searchStage({ library: true, catalog: false, catalogFailed: true, waited: false })).toBe('full');
    expect(searchStage({ library: true, catalog: true, catalogFailed: false, waited: false })).toBe('full');
  });

  it('keeps the last results while only the catalog has answered, however long the library takes', () => {
    expect(searchStage({ library: false, catalog: true, catalogFailed: false, waited: false })).toBe('wait');
    expect(searchStage({ library: false, catalog: true, catalogFailed: false, waited: true })).toBe('wait');
  });
});

describe('searchNotice', () => {
  const list = { items: [] as unknown[], stale: false, pending: false, failed: false, catalogFailed: false };

  it('says a failed catalog search failed rather than that nothing was found', () => {
    expect(searchNotice({ ...list, catalogFailed: true }, false)).toBe('catalogEmpty');
    expect(searchNotice(list, false)).toBe('noResults');
  });

  it('notes a failed catalog beside rows from the server, but not over an earlier search', () => {
    expect(searchNotice({ ...list, items: [1], catalogFailed: true }, false)).toBe('catalogNote');
    expect(searchNotice({ ...list, items: [1], catalogFailed: true, stale: true, pending: true }, false)).toBeNull();
    expect(searchNotice({ ...list, items: [1] }, false)).toBeNull();
  });

  it('waits rather than say nothing was found while an answer is on its way', () => {
    expect(searchNotice({ ...list, pending: true }, false)).toBeNull();
    expect(searchNotice({ ...list, items: null, pending: true }, false)).toBe('searching');
  });

  it('puts being offline, then a failed search, first', () => {
    expect(searchNotice({ ...list, failed: true, items: null }, true)).toBe('offline');
    expect(searchNotice({ ...list, failed: true, items: null }, false)).toBe('failed');
  });

  it('shows what the phone found offline as it is, and says so only when it found nothing', () => {
    expect(searchNotice({ ...list, items: [1] }, true)).toBeNull();
    expect(searchNotice(list, true)).toBe('offline');
  });
});

describe('searchEnd', () => {
  const list = { items: [1] as unknown[], stale: false, pending: false, failed: false, catalogFailed: false };
  const retryMore = () => undefined;

  it('ends with the next page’s failure, which is asked for again only from Try again', () => {
    expect(searchEnd({ ...list, moreFailed: true, retryMore })).toBe('moreFailed');
    expect(searchEnd({ ...list, moreFailed: true, retryMore, pending: true })).toBe('loading');
    expect(searchEnd({ ...list, moreFailed: true, retryMore, stale: true })).toBeNull();
  });

  it('spins while more of a list with rows load', () => {
    expect(searchEnd({ ...list, pending: true })).toBe('loading');
    expect(searchEnd({ ...list, items: [], pending: true })).toBeNull();
    expect(searchEnd(list)).toBeNull();
  });
});

describe('searchNoticeText', () => {
  const words = { term: 'moon', filter: 'all' as const };

  it('says offline what the device can search, or that the TV needs the server', () => {
    expect(searchNoticeText('offline', { ...words, device: 'iPhone' })?.title).toBe('Nothing on this iPhone matches');
    expect(searchNoticeText('offline', { ...words, device: 'Apple TV' })).toMatchObject({ title: 'You’re offline', description: 'Search needs your server.' });
  });

  it('offers Try again only where it can help, and words the rest the same everywhere', () => {
    expect(searchNoticeText('failed', { ...words, device: 'Apple TV' })?.retry).toBe(true);
    expect(searchNoticeText('catalogEmpty', { ...words, device: 'iPhone' })?.description).toBe('Nothing on your server matches “moon”.');
    expect(searchNoticeText('noResults', { ...words, filter: 'album', device: 'iPhone' })).toMatchObject({ description: 'Search everything, or try another spelling.', retry: false });
    expect(searchNoticeText('searching', { ...words, device: 'iPhone' })).toBeNull();
  });
});

describe('reuseUnchanged', () => {
  it('keeps the earlier object of a result that says the same, and takes the new one of a result that changed', () => {
    const first = reuseUnchanged(new Map(), [{ type: 'track', track: track('a') }, { type: 'album', album: album('b') }]);
    const again: SearchItem[] = [{ type: 'album', album: album('b') }, { type: 'track', track: { ...track('a'), liked: true } }, { type: 'artist', artist: artist('c') }];
    const second = reuseUnchanged(first.shown, again);
    expect(second.items[0]).toBe(first.items[1]);
    expect(second.items[1]).toBe(again[1]);
    expect(second.items[2]).toBe(again[2]);
    expect(keys(second.items)).toEqual(keys(again));
    expect([...second.shown.keys()]).toEqual(keys(again));
  });
});
