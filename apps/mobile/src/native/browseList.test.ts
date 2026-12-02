import type { Artwork, StationSummary } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import type { Collection } from '../library/collections';
import { browseZoomId, collectionTile, coverArt, gridSection, joinSections, railSection, rowsSection, stationTile, titleSection, zoomHref } from './browseList';

const art = (id: string): Artwork => ({ id, color: '#123456', thumbhash: null } as unknown as Artwork);
const source = (artwork: Artwork, size: number) => ({ uri: `https://music.test/art/${artwork.id}/${size}.webp`, key: `${artwork.id}:${size}` });

const album: Collection = {
  key: 'al1', kind: 'album', title: 'Sky Light', subtitle: 'Midnight Engines', href: { pathname: '/(tabs)/(library)/album/[id]', params: { id: 'al1' } } as Collection['href'],
  artwork: art('a1'),
};

describe('coverArt', () => {
  it('draws four or more covers as a mosaic of the first four at half size', () => {
    const cover = coverArt({ artworks: [art('1'), art('2'), art('2'), art('3'), art('4'), art('5')] }, 100, 8, source);
    expect(cover.covers?.map(item => item.key)).toEqual(['1:50', '2:50', '3:50', '4:50']);
    expect(cover.radius).toBe(8);
  });

  it('draws one cover of a playlist with fewer than four whole', () => {
    expect(coverArt({ artworks: [art('1'), art('2')] }, 100, 8, source).covers?.map(item => item.key)).toEqual(['1:100']);
  });

  it('draws a built-in list without covers as its gradient and symbol', () => {
    expect(coverArt({ special: 'liked' }, 100, 8, source)).toEqual({ gradient: ['#C6B4FA', '#7862B4', '#30274A'], symbol: 'heart.fill', radius: 8 });
  });

  it('draws an artist round, with the microphone when there is no image', () => {
    expect(coverArt({ round: true, artwork: null }, 110, 8, source)).toEqual({ covers: [], round: true, icon: 'music.mic' });
    expect(coverArt({ artwork: art('9') }, 50, 5, source)).toEqual({ covers: [{ uri: 'https://music.test/art/9/50.webp', key: '9:50' }], radius: 5, icon: 'music.note' });
  });

  it('gives a cover with no address an empty one, so it shows its placeholder', () => {
    expect(coverArt({ artwork: art('9') }, 50, 5, () => undefined).covers).toEqual([{ uri: '' }]);
  });
});

describe('collectionTile', () => {
  it('carries what the tile shows and says, and opens with a zoom', () => {
    const tile = collectionTile({ ...album, dim: true, pinned: true }, { covers: [] }, { menu: true });
    expect(tile).toMatchObject({ id: 'al1', title: 'Sky Light', subtitle: 'Midnight Engines', dim: true, pinned: true, menu: true, zoom: true });
    expect(tile.label).toBe('Sky Light, Pinned, Midnight Engines');
    expect(tile.menuLabel).toBe('More options for Sky Light');
  });

  it('leaves out what is not so', () => {
    const tile = collectionTile(album, { covers: [] }, { menu: false });
    expect(tile).not.toHaveProperty('dim');
    expect(tile).not.toHaveProperty('pinned');
    expect(tile).not.toHaveProperty('menu');
  });
});

describe('stationTile', () => {
  const station = { id: 'st1', title: 'Deep cuts', preset: 'deepCuts', startTrackId: 't1', artwork: art('s1') } as unknown as StationSummary;
  const tile = (starting: string | null, offline = false) =>
    stationTile(station, { size: 100, radius: 8, subtitle: starting === 'st1' ? 'Starting…' : 'Station', offline, starting }, source);

  it('carries its mark and plays rather than opens', () => {
    expect(tile(null)).toEqual({
      id: 'station:st1', title: 'Deep cuts', subtitle: 'Station', label: 'Deep cuts, Station',
      cover: { covers: [{ uri: 'https://music.test/art/s1/100.webp', key: 's1:100' }], radius: 8, mark: 'dot.radiowaves.left.and.right' },
    });
  });

  it('is busy while it starts, and takes no press while any station starts or offline', () => {
    expect(tile('st1')).toMatchObject({ busy: true, disabled: true, subtitle: 'Starting…' });
    expect(tile('st2')).toMatchObject({ disabled: true });
    expect(tile('st2').busy).toBeUndefined();
    expect(tile(null, true)).toMatchObject({ dim: true, disabled: true });
  });
});

describe('sections', () => {
  const tiles = ['a', 'b', 'c', 'd', 'e'].map(id => collectionTile({ ...album, key: id }, { covers: [] }, { menu: true }));

  it('groups a grid into rows named by their place, the last one short', () => {
    const grid = gridSection('grid', tiles, { columns: 2, size: 120, inset: 22 });
    expect(grid.sections).toEqual([{ id: 'grid', kind: 'tiles', items: ['grid:0', 'grid:1', 'grid:2'], inset: 22 }]);
    expect(grid.items['grid:2']).toEqual({ kind: 'tiles', browse: { tiles: [tiles[4]], size: 120 } });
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
