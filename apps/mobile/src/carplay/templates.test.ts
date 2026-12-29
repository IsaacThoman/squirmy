import type { AlbumSummary, ArtistSummary, Artwork, HomeResponse, LibraryItem, QueueEntry, TrackSummary } from '@squirmy/contracts';
import { describe, expect, it, vi } from 'vitest';
import {
  artistPage, downloadsPage, homePage, libraryPage, loadingPage, messagePage, queuePage, songsPage,
  type BrowsePage, type BrowsePresentation, type BrowseRoute,
} from './templates';

const art: Artwork = { id: 'cover', color: null, thumbhash: null };
const album = (id: string): AlbumSummary => ({
  id, mbid: null, title: id, artistCredit: 'Artist', artists: [],
  year: 2025, type: 'album', artwork: art, availability: 'full', trackCount: 1, ownedTrackCount: 1,
});
const track = (id: string): TrackSummary => ({
  id, mbid: null, title: id, artistCredit: 'Artist', artists: [], durationMs: 200_000,
  album: album('Album'), disc: 1, position: 1, availability: 'server', liked: false, explicit: null, hasLyrics: false, inLibrary: false, rating: null, blocked: false,
});
const entry = (id: string, trackId: string, state: QueueEntry['state'] = 'ready'): QueueEntry =>
  ({ id, trackId, albumId: 'Album', durationMs: 200_000, state });
const asLibraryItem = (id: string): LibraryItem => ({ kind: 'album', album: album(id), playedAt: null, pinned: false });

const presentation: BrowsePresentation = {
  limits: { maximumItems: 24, maximumSections: 10, maximumTabCount: 3, maximumImageRowItems: 4 },
  offline: false, viewer: null, canPlay: () => true, canOpen: () => true,
  artwork: (image, placement) => image && `file:///${placement ?? 'row'}-${image.id}.webp` || undefined,
};
const albumRoute: BrowseRoute = { type: 'album', id: 'album', title: 'Album' };
const albumContext = { type: 'album', id: 'album', title: 'Album' } as const;
const visibleRows = (page: BrowsePage) => page.list.sections.flatMap(section => section.items);
const firstPage = { offset: 0, onPage: vi.fn() };

describe('CarPlay browse templates', () => {
  it('uses native artwork rows with a distinct action for each cover', () => {
    const home: HomeResponse = { sections: [{
      kind: 'albums', id: 'recently-added', title: 'Recently Added', albums: ['First', 'Second', 'Third'].map(album),
    }] };
    const result = homePage(home, { ...presentation, limits: { ...presentation.limits, maximumImageRowItems: 2 } });
    expect(visibleRows(result)[0]?.images).toEqual([
      { id: 'home:recently-added:First', title: 'First', imageUrl: 'file:///rail-cover.webp', enabled: true, icon: 'music.note' },
      { id: 'home:recently-added:Second', title: 'Second', imageUrl: 'file:///rail-cover.webp', enabled: true, icon: 'music.note' },
    ]);
    expect(result.actions['home:recently-added:Second']).toEqual({ type: 'open', route: { type: 'album', id: 'Second', title: 'Second' } });
    expect(result.actions['home:recently-added:Third']).toBeUndefined();
  });

  it('renders the collections and mixes in personal Home', () => {
    const home: HomeResponse = { sections: [{
      kind: 'items', id: 'jump-back-in', title: 'Jump Back In', items: [
        { kind: 'album', album: album('Saved Album') },
        { kind: 'liked' },
        { kind: 'mix', mix: { id: 'mix', name: 'Mix 1', description: 'Artist', artworks: [art], trackCount: 1,
          durationMs: 200_000, generatedAt: '2026-11-28T00:00:00Z', seed: null, liked: false, custom: false } },
      ],
    }] };
    const actions = homePage(home, presentation).actions;
    expect(actions['home:jump-back-in:liked']).toMatchObject({ type: 'open', route: { type: 'liked' } });
    expect(actions['home:jump-back-in:mix:mix']).toMatchObject({ type: 'open', route: { type: 'mix', id: 'mix' } });
  });

  it('leads with Jump back in as chips under no title, each enabled on its own', () => {
    const artist: ArtistSummary = { id: 'artist', mbid: null, name: 'Daine', image: art, inLibrary: true, blocked: false };
    const home: HomeResponse = { sections: [
      { kind: 'items', id: 'jump-back-in', title: 'Jump back in', items: [
        { kind: 'artist', artist }, { kind: 'liked' },
        { kind: 'mix', mix: { id: 'mix', name: 'Mix 1', description: 'Daine', artworks: [], trackCount: 1, durationMs: 200_000, generatedAt: '2026-11-28T00:00:00Z', seed: null, liked: false, custom: false } },
        ...Array.from({ length: 8 }, (_, n) => ({ kind: 'album' as const, album: album(`Album ${n}`) })),
      ] },
      { kind: 'albums', id: 'recently-added', title: 'Recently Added', albums: ['First', 'Second'].map(album) },
    ] };
    const limits = { ...presentation.limits, maximumImageRowItems: 12 };
    const result = homePage(home, { ...presentation, limits, offline: true, canOpen: route => route.type !== 'mix' });
    expect(result.list.sections.map(section => section.title)).toEqual([undefined, undefined]);
    const [chips, rail] = visibleRows(result);
    expect(chips).toMatchObject({ id: 'chips:jump-back-in', title: '', chips: true });
    expect(chips?.images?.slice(0, 3)).toEqual([
      { id: 'home:jump-back-in:artist:artist', title: 'Daine', imageUrl: 'file:///chip-cover.webp', icon: 'person.crop.circle', round: true, enabled: true },
      { id: 'home:jump-back-in:liked', title: 'Liked Songs', imageUrl: undefined, icon: 'heart.fill', round: undefined, enabled: true },
      { id: 'home:jump-back-in:mix:mix', title: 'Mix 1', imageUrl: undefined, icon: 'music.note.list', round: undefined, enabled: false },
    ]);
    // As many as the phone's pills; offline, the mix can't open.
    expect(chips?.images).toHaveLength(8);
    expect(result.actions['home:jump-back-in:liked']).toMatchObject({ type: 'open' });
    expect(result.actions['home:jump-back-in:mix:mix']).toBeUndefined();
    // Other sections keep their titled rails.
    expect(rail).toMatchObject({ id: 'rail:recently-added', title: 'Recently Added' });
  });

  it('shows Jump back in as untitled rows where the car has no image rows', () => {
    const home: HomeResponse = { sections: [{ kind: 'items', id: 'jump-back-in', title: 'Jump back in', items: [{ kind: 'liked' }] }] };
    const result = homePage(home, { ...presentation, limits: { ...presentation.limits, maximumImageRowItems: 0 } });
    expect(result.list.sections).toMatchObject([{ title: undefined, items: [{ title: 'Liked Songs', detail: 'Playlist' }] }]);
  });

  it('falls back to individual rows for dimmed and currently playing songs', () => {
    const songs = ['Current', 'Unavailable'].map(track);
    const home: HomeResponse = { sections: [{ kind: 'tracks', id: 'popular', title: 'Most Played', tracks: songs }] };
    const result = homePage(home, { ...presentation, offline: true, currentTrackId: 'Current', canPlay: song => song.id === 'Current' });
    expect(visibleRows(result)).toMatchObject([
      { title: 'Current', playing: true, enabled: true, imageUrl: 'file:///row-cover.webp' },
      { title: 'Unavailable', detail: 'Not downloaded', playing: false, enabled: false },
    ]);
    expect(result.actions).toMatchObject({
      'home:popular:song:Current:0': { type: 'play', tracks: songs, options: { start: 0, context: { type: 'other', id: 'popular', title: 'Most Played' } } },
    });
    expect(Object.keys(result.actions)).toHaveLength(1);
  });

  it('keeps collection scope and the position of duplicate songs for playback', () => {
    const songs = ['Repeated', 'Middle', 'Repeated'].map(track);
    const loadTracks = vi.fn(async () => songs);
    const result = songsPage(albumRoute, songs, albumContext, presentation, firstPage, {
      artwork: art, subtitle: 'Artist', loadTracks,
    });
    expect(result.list.header).toEqual({
      title: 'Album', detail: 'Artist', imageUrl: 'file:///header-cover.webp', actionIds: ['play', 'shuffle'],
    });
    expect(result.actions).toMatchObject({
      play: { type: 'play', tracks: songs, options: { shuffle: false, context: albumContext }, loadTracks },
      shuffle: { type: 'play', tracks: songs, options: { shuffle: true, context: albumContext }, loadTracks },
      'song:Repeated:2': { type: 'play', tracks: songs, options: { start: 2, context: albumContext }, loadTracks },
    });
  });

  it('pages within limits and advances to the first unseen item across a short server page', () => {
    const limits = { ...presentation.limits, maximumItems: 5, maximumSections: 1 };
    const ui = { ...presentation, limits };
    const onPage = vi.fn();
    const rows = ['A', 'B', 'C', 'D'].map(asLibraryItem);
    const first = libraryPage(rows, ui, { offset: 0, onPage, hasMore: true });
    expect(visibleRows(first).map(row => row.title)).toEqual(['A', 'B', 'C', 'More']);
    expect(first.actions['next-page']).toMatchObject({ type: 'run' });
    if (first.actions['next-page']?.type === 'run') first.actions['next-page'].run();
    expect(onPage).toHaveBeenLastCalledWith(3);
    const second = libraryPage(rows, ui, { offset: 3, onPage, hasMore: true });
    expect(visibleRows(second).map(row => row.title)).toEqual(['Previous', 'D', 'More']);
    if (second.actions['next-page']?.type === 'run') second.actions['next-page'].run();
    expect(onPage).toHaveBeenLastCalledWith(4);
  });

  it('renders saved mixes in the library page', () => {
    const savedMix: LibraryItem = {
      kind: 'mix',
      mix: { id: 'mix-1', name: 'Mix 1 · Ambient', description: 'Low Hum', artworks: [art], trackCount: 10, durationMs: 1_200_000, generatedAt: '2026-11-28T00:00:00Z', seed: null, liked: true, custom: false },
      playedAt: null,
      pinned: false,
    };
    const result = libraryPage([savedMix], presentation, firstPage);
    expect(visibleRows(result)).toMatchObject([{ id: 'mix:mix-1', title: 'Mix 1 · Ambient', detail: 'Low Hum' }]);
    expect(result.actions['mix:mix-1']).toEqual({ type: 'open', route: { type: 'mix', id: 'mix-1', title: 'Mix 1 · Ambient' } });
  });

  it('lists an artist’s top songs and releases', () => {
    const route = { type: 'artist', id: 'artist', title: 'Artist' } as const;
    const artist = { id: 'artist', name: 'Artist', topTracks: [track('Song')], albums: [album('Album')] };
    const result = artistPage(route, artist, presentation, firstPage);
    expect(result.list.sections.map(section => section.title)).toEqual(['Top Songs', 'Releases']);
    expect(result.actions['top:Song:0']).toMatchObject({ type: 'play' });
    expect(result.actions['album:Album']).toMatchObject({ type: 'open' });
  });

  it('keeps download routes distinct from online routes', () => {
    const route = { type: 'album', id: 'album', title: 'Album', downloaded: true } as const;
    const result = downloadsPage([{ route, detail: '1 song' }], presentation, firstPage);
    expect(result.actions['downloaded:album:album']).toEqual({ type: 'open', route });
    expect(loadingPage(route).list).toMatchObject({ id: 'downloaded:album:album', loading: true });
  });

  it('offers a retry only when the failure can be retried', () => {
    expect(messagePage({ id: 'home', title: 'Home' }, 'Offline', 'Check your connection').actions).toEqual({});
    const retry = vi.fn();
    const page = messagePage({ id: 'home', title: 'Home' }, 'Couldn’t load', undefined, retry);
    expect(page.actions.retry).toEqual({ type: 'run', run: retry });
    expect(visibleRows(page)).toMatchObject([{ enabled: false }, { title: 'Try Again' }]);
  });
});

describe('CarPlay Up Next', () => {
  it('marks the current entry, skips failures and offline misses, and selects the concrete queue entry', () => {
    const current = entry('now', 'A');
    const entries = [entry('failure', 'B', 'failed'), entry('unsaved', 'C'), entry('repeat', 'A'), entry('unknown', 'D')];
    const summaries = new Map([['now', track('A')], ['failure', track('B')], ['unsaved', track('C')], ['repeat', track('A')]]);
    const offline = { ...presentation, offline: true, canPlay: (song: TrackSummary) => song.id === 'A' };
    const result = queuePage({ entries, current, tracks: summaries, presentation: offline, ...firstPage });
    expect(visibleRows(result)).toMatchObject([
      { id: 'now', playing: true, enabled: false },
      { id: 'failure', detail: 'Not available', enabled: false },
      { id: 'unsaved', detail: 'Not downloaded', enabled: false },
      { id: 'repeat', playing: false, enabled: true },
      { id: 'unknown', title: 'Song not loaded', enabled: false },
    ]);
    expect(result.actions).toEqual({ repeat: { type: 'queue', entryId: 'repeat', track: summaries.get('repeat') } });
  });
});

describe('CarPlay display budgets and availability', () => {
  it('keeps at most four round covers in an artist rail even when the native grid holds 24', () => {
    const artists = Array.from({ length: 24 }, (_, i) => ({
      id: String(i), name: `Artist ${i}`, mbid: null, image: art, inLibrary: false, blocked: i === 17,
    }));
    const result = homePage({ sections: [{ kind: 'artists', id: 'top', title: 'Top artists', artists }] },
      { ...presentation, limits: { ...presentation.limits, maximumImageRowItems: 24 } });
    const [rail] = visibleRows(result);
    expect(rail?.images).toHaveLength(4);
    expect(rail?.images?.[0]).toMatchObject({ round: true, enabled: true, icon: 'person.crop.circle' });
    expect(Object.keys(result.actions)).toHaveLength(4);
  });

  it('skips unfamiliar server kinds without dropping known Home and Library items', () => {
    const future = { kind: 'future' };
    const home = homePage({ sections: [
      future, { kind: 'items', id: 'jump-back-in', title: '', items: [future, { kind: 'liked' }] },
    ] } as HomeResponse, presentation);
    expect(Object.keys(home.actions)).toEqual(['home:jump-back-in:liked']);
    const library = libraryPage([future as LibraryItem, asLibraryItem('A')], presentation, firstPage);
    expect(Object.keys(library.actions)).toEqual(['album:A']);
  });

  it('uses the viewer’s artist blocks and acquisition permissions on Home and Library', () => {
    const artist = { id: 'blocked', name: 'Artist', mbid: null, image: art, inLibrary: false, blocked: true };
    const ui = { ...presentation, viewer: { role: 'member' as const, canAcquire: false, blockedArtistIds: ['other'] } };
    const items: LibraryItem[] = [
      { kind: 'artist', artist, pinned: false, playedAt: null },
      { ...asLibraryItem('A'), kind: 'album', album: { ...album('A'), artists: [{ id: 'other', name: 'Other' }] } },
      { ...asLibraryItem('B'), kind: 'album', album: { ...album('B'), availability: 'none' } },
      { ...asLibraryItem('C'), kind: 'album', album: { ...album('C'), availability: 'on_demand' } },
    ];
    const library = libraryPage(items, ui, firstPage);
    expect(visibleRows(library).map(row => row.detail)).toEqual(['Artist blocked', 'Artist blocked', 'Not available', 'Not available']);
    expect(library.actions).toEqual({});
    const home: HomeResponse = { sections: [{ kind: 'items', id: 'jump-back-in', title: '', items }] };
    expect(homePage(home, ui).actions).toEqual({});
    expect(Object.keys(homePage(home, { ...ui, viewer: { ...ui.viewer, canAcquire: true } }).actions)).toEqual(['home:jump-back-in:album:C']);
  });

  it.each([0, 1, 2])('reserves list slots only for controls outside a %i-button header', maximumHeaderActions => {
    const ui = { ...presentation, limits: { ...presentation.limits, maximumItems: 7, maximumHeaderActions } };
    const songs = Array.from({ length: 12 }, (_, index) => track(String(index)));
    const result = songsPage(albumRoute, songs, albumContext, ui, { ...firstPage, offset: 3 });
    expect(visibleRows(result)).toHaveLength(7 + maximumHeaderActions);
    expect(Object.keys(result.actions).filter(id => id.startsWith('song:'))).toHaveLength(3 + maximumHeaderActions);
    expect(result.actions).toMatchObject({ play: { type: 'play' }, shuffle: { type: 'play' }, 'next-page': { type: 'run' } });
  });

  it('keeps an empty credit blank offline and never marks a remote current song as playing here', () => {
    const current = entry('remote', 'A');
    const song = { ...track('B'), artistCredit: '' };
    const page = queuePage({
      entries: [entry('next', 'B')], current, tracks: new Map([['next', song]]), playingHere: false,
      presentation: { ...presentation, offline: true }, ...firstPage,
    });
    expect(visibleRows(page)).toEqual([expect.objectContaining({ id: 'next', enabled: true, playing: false, detail: '' })]);
  });
});
