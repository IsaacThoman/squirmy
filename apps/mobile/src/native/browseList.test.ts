import type { Artwork } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import type { Collection } from '../library/collections';
import { madeCoverLayout } from '@squirmy/client-core';
import { browseZoomId, collectionTile, coverArt, gridSection, joinSections, plainTile, playableFirst, railSection, rowsSection, titleSection, zoomHref } from './browseList';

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

  it('keeps a pinned artist\'s "Artist" after its pin outside the Pinned section, so the pin never stands alone', () => {
    const plain = plainTile(tile({ ...artist, pinned: true }));
    expect(plain).toMatchObject({ subtitle: 'Artist', pinned: true });
  });

  it('leaves the pin out under the Pinned heading, and with it a pinned artist\'s "Artist"', () => {
    const plain = plainTile(tile({ ...artist, pinned: true }), { pinnedSection: true });
    expect(plain.subtitle).toBe('');
    expect(plain).not.toHaveProperty('pinned');
    const pinnedAlbum = plainTile(tile({ ...album, pinned: true }), { pinnedSection: true });
    expect(pinnedAlbum).toMatchObject({ subtitle: 'Midnight Engines' });
    expect(pinnedAlbum).not.toHaveProperty('pinned');
  });

  it('keeps a pin outside the Pinned section', () => {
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

  it('leaves out what is not so', () => {
    const tile = collectionTile(album, { covers: [] }, { menu: false });
    expect(tile).not.toHaveProperty('dim');
    expect(tile).not.toHaveProperty('pinned');
    expect(tile).not.toHaveProperty('menu');
  });

  it('says only Playlist under the viewer\'s own playlist, and its owner under someone else\'s', () => {
    const playlist = { ...album, kind: 'playlist', title: 'Road Trip', subtitle: 'Playlist · demo', preview: { kind: 'playlist', summary: { ownerId: 'u1' } } } as unknown as Collection;
    expect(collectionTile(playlist, { covers: [] }, { menu: true, viewerId: 'u1' })).toMatchObject({ subtitle: 'Playlist', label: 'Road Trip, Playlist' });
    expect(collectionTile(playlist, { covers: [] }, { menu: true, viewerId: 'u2' }).subtitle).toBe('Playlist · demo');
    expect(collectionTile(playlist, { covers: [] }, { menu: true }).subtitle).toBe('Playlist · demo');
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
