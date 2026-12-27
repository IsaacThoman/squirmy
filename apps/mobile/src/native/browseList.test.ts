import type { Artwork } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import type { Collection } from '../library/collections';
import { madeCoverLayout } from '@squirmy/client-core';
import { BrowseItemCache, browseZoomId, collectionTile, coverArt, gridSection, joinSections, plainTile, playableFirst, railSection, rowsSection, titleSection, zoomHref } from './browseList';

const art = (id: string): Artwork => ({ id, color: '#123456', thumbhash: null } as unknown as Artwork);
const source = (artwork: Artwork, size: number) => ({ uri: `https://music.test/art/${artwork.id}/${size}.webp`, key: `${artwork.id}:${size}` });

const album: Collection = {
  key: 'al1', kind: 'album', title: 'Sky Light', subtitle: 'Midnight Engines', href: { pathname: '/(tabs)/(library)/album/[id]', params: { id: 'al1' } } as Collection['href'],
  artwork: art('a1'),
};

const list = { kind: 'playlist', title: 'Road Trip' } as const;
const madeTile = madeCoverLayout(100).tile;

describe('coverArt', () => {
  it('draws four or more covers as a mosaic of the first four at half size', () => {
    const cover = coverArt({ ...list, artworks: [art('1'), art('2'), art('2'), art('3'), art('4'), art('5')] }, 100, 8, source);
    expect(cover.covers?.map(item => item.key)).toEqual(['1:50', '2:50', '3:50', '4:50']);
    expect(cover.radius).toBe(8);
  });

  it('draws one cover of a playlist with fewer than four whole', () => {
    expect(coverArt({ ...list, artworks: [art('1'), art('2')] }, 100, 8, source).covers?.map(item => item.key)).toEqual(['1:100']);
  });

  it('draws Liked Songs as its heart on one tone', () => {
    expect(coverArt({ ...list, special: 'liked' }, 100, 8, source)).toEqual({ gradient: ['#7862B4', '#7862B4'], symbol: 'heart.fill', radius: 8 });
  });

  it('makes a cover with its name for a playlist without covers, a mix and Top Songs', () => {
    expect(coverArt({ ...list, special: 'playlist', artworks: [] }, 100, 8, source)).toEqual({ name: 'Road Trip', tone: '#2E2C33', covers: [], radius: 8 });
    const mix = coverArt({ kind: 'mix', title: 'Mix 2 · Indie Folk', special: 'mix', artworks: [art('1'), art('2'), art('3'), art('4')] }, 100, 8, source);
    expect(mix).toMatchObject({ name: 'Indie Folk Mix', radius: 8 });
    expect(mix.covers?.map(item => item.key)).toEqual([`1:${madeTile}`, `2:${madeTile}`, `3:${madeTile}`]);
    expect(coverArt({ ...list, title: 'Top Songs', made: true, artworks: [art('1')] }, 100, 8, source)).toMatchObject({ name: 'Top Songs', covers: [{ key: `1:${madeTile}` }] });
  });

  it('draws an artist round, with the microphone when there is no image', () => {
    expect(coverArt({ kind: 'artist', title: 'Sylvan', round: true, artwork: null }, 110, 8, source)).toEqual({ covers: [], round: true, icon: 'music.mic' });
    expect(coverArt({ kind: 'album', title: 'Sky Light', artwork: art('9') }, 50, 5, source)).toEqual({ covers: [{ uri: 'https://music.test/art/9/50.webp', key: '9:50' }], radius: 5, icon: 'music.note' });
  });

  it('gives a cover with no address an empty one, so it shows its placeholder', () => {
    expect(coverArt({ kind: 'album', title: 'Sky Light', artwork: art('9') }, 50, 5, () => undefined).covers).toEqual([{ uri: '' }]);
  });
});

describe('plainTile', () => {
  const artist: Collection = {
    key: 'ar1', kind: 'artist', title: 'Midnight Engines', subtitle: 'Artist', round: true, artwork: art('ar1'),
    href: { pathname: '/(tabs)/(library)/artist/[id]', params: { id: 'ar1' } } as Collection['href'],
  };
  const tile = (item: Collection) => collectionTile(item, coverArt(item, 100, 8, source), { menu: true });

  it('leaves "Artist" out under an artist\'s circle, keeping it for VoiceOver', () => {
    const plain = plainTile(tile(artist));
    expect(plain.subtitle).toBe('');
    expect(plain.label).toBe(tile(artist).label);
    expect(plain.label).toContain('Artist');
  });

  it('keeps every other subtitle', () => {
    expect(plainTile(tile(album)).subtitle).toBe('Midnight Engines');
    // A square cover that says "Artist" is not an artist's circle.
    expect(plainTile({ ...tile(album), subtitle: 'Artist' }).subtitle).toBe('Artist');
  });

  it('keeps a pinned artist\'s "Artist" after its pin, so the pin never stands alone', () => {
    const plain = plainTile(tile({ ...artist, pinned: true }));
    expect(plain).toMatchObject({ subtitle: 'Artist', pinned: true });
  });

  it('keeps a pinned tile\'s pin and subtitle', () => {
    expect(plainTile(tile({ ...album, pinned: true }))).toMatchObject({ subtitle: 'Midnight Engines', pinned: true });
  });
});

describe('collectionTile', () => {
  it('carries what the tile shows and says, and opens with a zoom', () => {
    const tile = collectionTile({ ...album, dim: true, pinned: true }, { covers: [] }, { menu: true });
    expect(tile).toMatchObject({ id: 'al1', title: 'Sky Light', subtitle: 'Midnight Engines', dim: true, pinned: true, menu: true, zoom: true });
    expect(tile.label).toBe('Sky Light, Pinned, Midnight Engines');
    expect(tile.menuLabel).toBe('More options for Sky Light');
  });

  it('names a daily mix by its title in what VoiceOver reads, as the tile shows it', () => {
    const mix = { ...album, key: 'mx1', kind: 'mix', title: 'Mix 1 · Dream Pop & Synthwave', subtitle: 'Mix' } as unknown as Collection;
    const tile = collectionTile(mix, { covers: [] }, { menu: true });
    expect(tile.title).toBe('Dream Pop & Synthwave Mix');
    expect(tile.menuLabel).toBe('More options for Dream Pop & Synthwave Mix');
    expect(tile.label).not.toContain('Mix 1');
  });

  it('leaves out what is not so', () => {
    const tile = collectionTile(album, { covers: [] }, { menu: false });
    expect(tile).not.toHaveProperty('dim');
    expect(tile).not.toHaveProperty('pinned');
    expect(tile).not.toHaveProperty('menu');
  });

  it('says only Playlist under the viewer\'s own playlist, and its owner under someone else\'s', () => {
    const playlist = { ...album, kind: 'playlist', title: 'Road Trip', subtitle: 'Playlist · demo', preview: { kind: 'playlist', summary: { ownerId: 'u1', ownerName: 'demo' } } } as unknown as Collection;
    expect(collectionTile(playlist, { covers: [] }, { menu: true, viewerId: 'u1' })).toMatchObject({ subtitle: 'Playlist', label: 'Road Trip, Playlist' });
    expect(collectionTile(playlist, { covers: [] }, { menu: true, viewerId: 'u2' }).subtitle).toBe('Playlist · demo');
    expect(collectionTile(playlist, { covers: [] }, { menu: true }).subtitle).toBe('Playlist · demo');
    const unavailable = { ...playlist, dim: true, subtitle: 'Unavailable' };
    expect(collectionTile(unavailable, { covers: [] }, { menu: true, viewerId: 'u1' })).toMatchObject({
      subtitle: 'Unavailable', label: 'Road Trip, Unavailable',
    });
  });
});

describe('sections', () => {
  const tiles = ['a', 'b', 'c', 'd', 'e'].map(id => collectionTile({ ...album, key: id }, { covers: [] }, { menu: true }));

  it('groups a grid into rows named by their place, the last one short', () => {
    const grid = gridSection('grid', tiles, { columns: 2, size: 120, inset: 22 });
    expect(grid.sections).toEqual([{ id: 'grid', kind: 'tiles', items: ['grid:0', 'grid:1', 'grid:2'], inset: 22 }]);
    expect(grid.items['grid:2']).toEqual({ kind: 'tiles', browse: { tiles: [tiles[4]], size: 120 } });
  });

  it('marks a grid of small tiles, each with one line of title', () => {
    const grid = gridSection('recent', tiles, { columns: 3, size: 108, inset: 22, compact: true, top: 4 });
    expect(grid.items['recent:0']).toEqual({ kind: 'tiles', browse: { tiles: tiles.slice(0, 3), size: 108, compact: true, top: 4 } });
  });

  it('names rows by their collection and keeps the first of two with one key', () => {
    const rows = rowsSection('rows', [...tiles, tiles[0]!], { size: 50, inset: 22 });
    expect(rows.sections[0]!.items).toEqual(['rows:a', 'rows:b', 'rows:c', 'rows:d', 'rows:e']);
    expect(rows.items['rows:a']).toEqual({ kind: 'collection', browse: { row: tiles[0], size: 50 } });
  });

  it('joins titles and rails in order', () => {
    const joined = joinSections([titleSection('title:x', { title: 'X', top: 26 }, 22), railSection('rail:x', tiles, 131)]);
    expect(joined.sections.map(section => [section.id, section.kind, section.inset])).toEqual([['title:x', 'browseTitle', 22], ['rail:x', 'rail', 0]]);
    expect(Object.keys(joined.items)).toEqual(['title:x', 'rail:x']);
  });
});

describe('zoom', () => {
  it('names the list, row and tile, the tile last so its key may hold anything', () => {
    expect(browseZoomId('library-3', 'grid:0', 'radio:artist:x|y')).toBe('squirmy-list|library-3|grid:0|radio:artist:x|y');
  });

  it('adds the zoom source to the pushed params, as expo-router\'s own links do', () => {
    expect(zoomHref({ pathname: '/(tabs)/(home)/album/[id]', params: { id: 'al1' } } as Collection['href'], 'z')).toEqual({
      pathname: '/(tabs)/(home)/album/[id]', params: { id: 'al1', __internal_expo_router_zoom_transition_source_id: 'z' },
    });
    expect(zoomHref('/(tabs)/(library)/collection?x=1' as Collection['href'], 'z')).toEqual({
      pathname: '/(tabs)/(library)/collection', params: { x: '1', __internal_expo_router_zoom_transition_source_id: 'z' },
    });
  });
});

describe('playableFirst', () => {
  const item = (id: string, dim?: boolean) => ({ id, dim });
  it('moves what is dimmed after the rest, each part in its order', () => {
    const items = [item('a', true), item('b'), item('c', true), item('d')];
    expect(playableFirst(items).map(entry => entry.id)).toEqual(['b', 'd', 'a', 'c']);
  });
  it('keeps the same array when nothing moves', () => {
    const lit = [item('a'), item('b')];
    const tail = [item('a'), item('b', true)];
    expect(playableFirst(lit)).toBe(lit);
    expect(playableFirst(tail)).toBe(tail);
  });
});

describe('BrowseItemCache', () => {
  const make = (id: string): Collection => ({ ...album, key: id, title: `Album ${id}` });

  it('reuses unchanged TileSpec and ListItem references across pagination', () => {
    const cache = new BrowseItemCache();
    const page1 = [make('a'), make('b'), make('c'), make('d')];
    cache.begin();
    const tiles1 = page1.map(item => cache.tile('grid:all', item, { size: 120, radius: 8, source, menu: true, plain: true }));
    const grid1 = cache.gridSection('grid:all', tiles1, { columns: 2, size: 120, inset: 22 });
    cache.finish();

    const page2 = [...page1, make('e'), make('f')];
    cache.begin();
    const tiles2 = page2.map(item => cache.tile('grid:all', item, { size: 120, radius: 8, source, menu: true, plain: true }));
    const grid2 = cache.gridSection('grid:all', tiles2, { columns: 2, size: 120, inset: 22 });
    cache.finish();

    expect(tiles2[0]).toBe(tiles1[0]);
    expect(tiles2[3]).toBe(tiles1[3]);
    expect(grid2.items['grid:all:0']).toBe(grid1.items['grid:all:0']);
    expect(grid2.items['grid:all:1']).toBe(grid1.items['grid:all:1']);
    expect(grid2.items['grid:all:2']).toBeDefined();
  });

  it('rebuilds only the affected row when a single download mark changes', () => {
    const cache = new BrowseItemCache();
    const items = [make('a'), make('b'), make('c'), make('d')];

    cache.begin();
    const tiles1 = items.map(item => cache.tile('rows:all', item, {
      size: 50, radius: 5, source, menu: true, plain: true,
      mark: item.key === 'a' ? { symbol: 'arrow.down.circle.fill', tone: 'quiet' } : undefined,
    }));
    const rows1 = cache.rowsSection('rows:all', tiles1, { size: 50, inset: 22 });
    cache.finish();

    cache.begin();
    const tiles2 = items.map(item => cache.tile('rows:all', item, {
      size: 50, radius: 5, source, menu: true, plain: true,
      // Fresh equal object for 'a', changed mark for 'c'.
      mark: item.key === 'a'
        ? { symbol: 'arrow.down.circle.fill', tone: 'quiet' }
        : item.key === 'c' ? { symbol: 'arrow.down.circle', tone: 'accent', progress: 0.5 } : undefined,
    }));
    const rows2 = cache.rowsSection('rows:all', tiles2, { size: 50, inset: 22 });
    cache.finish();

    expect(rows2.items['rows:all:a']).toBe(rows1.items['rows:all:a']);
    expect(rows2.items['rows:all:b']).toBe(rows1.items['rows:all:b']);
    expect(rows2.items['rows:all:c']).not.toBe(rows1.items['rows:all:c']);
    expect(rows2.items['rows:all:d']).toBe(rows1.items['rows:all:d']);
  });

  it('reuses tiles when the artwork source function changes but resolved cover art is unchanged', () => {
    const cache = new BrowseItemCache();
    const items = [make('a'), make('b')];
    const source1 = (artwork: Parameters<typeof source>[0], size: number) => source(artwork, size);
    const source2 = (artwork: Parameters<typeof source>[0], size: number) => source(artwork, size);

    cache.begin();
    const tiles1 = items.map(item => cache.tile('grid:all', item, { size: 120, radius: 8, source: source1, menu: true, plain: true }));
    cache.finish();

    cache.begin();
    const tiles2 = items.map(item => cache.tile('grid:all', item, { size: 120, radius: 8, source: source2, menu: true, plain: true }));
    cache.finish();

    expect(tiles2[0]).toBe(tiles1[0]);
    expect(tiles2[1]).toBe(tiles1[1]);
  });

  it('windows grid and list sections to near rows while preserving all section ids and deduplicating incrementally', () => {
    const cache = new BrowseItemCache();
    const page1 = Array.from({ length: 300 }, (_, i) => make(`a${i}`));
    const tile = (scope: string) => (item: Collection) => cache.tile(scope, item, { size: 50, radius: 6, source, menu: true, plain: true });

    cache.begin();
    const list1 = cache.windowedRowsSection('rows:all', [...page1, page1[0]!], { size: 50, inset: 22, tile: tile('rows:all') });
    cache.finish();
    expect(list1.sections[0]!.items).toHaveLength(300);
    expect(Object.keys(list1.items)).toHaveLength(100);
    expect(list1.items['rows:all:a0']).toBeDefined();
    expect(list1.items['rows:all:a200']).toBeUndefined();

    // Scrolling updates the materialized window and appends a new page incrementally.
    const page2 = [...page1, ...Array.from({ length: 50 }, (_, i) => make(`a${300 + i}`))];
    cache.begin();
    const list2 = cache.windowedRowsSection('rows:all', page2, { size: 50, inset: 22, range: [250, 274], tile: tile('rows:all') });
    cache.finish();
    expect(list2.sections[0]!.items).toHaveLength(350);
    expect(list2.items['rows:all:a0']).toBeUndefined();
    expect(list2.items['rows:all:a250']).toBeDefined();
    expect(list2.items['rows:all:a349']).toBeDefined();

    // Grid mode: 300 items in 3 columns = 100 rows; initial window materializes ~34 rows (~102 tiles).
    cache.begin();
    const grid1 = cache.windowedGridSection('grid:all', page1, { columns: 3, size: 112, inset: 22, tile: tile('grid:all') });
    cache.finish();
    expect(grid1.sections[0]!.items).toHaveLength(100);
    expect(Object.keys(grid1.items).length).toBeLessThanOrEqual(40);
    expect(grid1.items['grid:all:0']).toBeDefined();
    expect(grid1.items['grid:all:99']).toBeUndefined();

    // Re-running with the same item count reuses both the id array and materialized rows.
    cache.begin();
    const grid2 = cache.windowedGridSection('grid:all', page1, { columns: 3, size: 112, inset: 22, tile: tile('grid:all') });
    cache.finish();
    expect(grid2.sections[0]!.items).toBe(grid1.sections[0]!.items);
    expect(grid2.items['grid:all:0']).toBe(grid1.items['grid:all:0']);
  });
});
