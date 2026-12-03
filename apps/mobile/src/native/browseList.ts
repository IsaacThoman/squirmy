import type { Artwork, StationSummary } from '@squirmy/contracts';
import type { Href } from 'expo-router';
import type { BrowseContent, CoverArt, ListCover, ListItem, ListMark, ListSection, TileSpec } from '../../modules/lists';
import { specialCovers, type Collection } from '../library/collections';
import { collectionLabel } from '../library/collectionLabel';
import { mosaicCovers } from '../library/mosaic';

/** A cover's source for a view of `size` points (`useArtworkSources`). */
export type CoverSource = (artwork: Artwork, size: number) => ListCover | undefined;

/** expo-router's own name for the zoom's source in a pushed page's params (`useZoomHref`). */
const zoomParam = '__internal_expo_router_zoom_transition_source_id';

/**
 * What names a tile's cover as the source of the zoom into the page it opens: the list, the
 * row and the tile, which `ListZoom` (`BrowseZoom.swift`) finds on screen as the page opens and
 * closes.
 */
export function browseZoomId(listId: string, item: string, tile: string): string {
  return `squirmy-list|${listId}|${item}|${tile}`;
}

/** `href`, pushed so the page zooms out of the cover `zoomId` names, as `Link.AppleZoom` does for a React view. */
export function zoomHref(href: Href, zoomId: string): Href {
  if (typeof href === 'string') {
    const [pathname = '', query = ''] = href.split('?');
    return { pathname, params: { ...Object.fromEntries(new URLSearchParams(query)), [zoomParam]: zoomId } } as Href;
  }
  return { pathname: href.pathname, params: { ...href.params ?? {}, [zoomParam]: zoomId } } as Href;
}

/**
 * A collection's cover as `CollectionCover` draws it: four covers as a mosaic, one cover, a
 * built-in list's gradient, or the artwork (an artist's round) with its placeholder symbol.
 */
export function coverArt(item: Pick<Collection, 'artwork' | 'artworks' | 'special' | 'round'>, size: number, radius: number, source: CoverSource): CoverArt {
  // A cover that has no address shows its placeholder, as `Cover` does.
  const cover = (artwork: Artwork, points: number): ListCover => source(artwork, points) ?? { uri: '' };
  const covers = mosaicCovers(item.artworks ?? []);
  if (covers.length >= 4) return { covers: covers.slice(0, 4).map(artwork => cover(artwork, size / 2)), radius };
  if (covers[0]) return { covers: [cover(covers[0], size)], radius };
  if (item.special) {
    const { colors, icon } = specialCovers[item.special];
    return { gradient: colors, symbol: icon, radius };
  }
  return {
    covers: item.artwork ? [cover(item.artwork, size)] : [],
    ...item.round ? { round: true } : { radius },
    icon: item.round ? 'music.mic' : 'music.note',
  };
}

/**
 * A collection as a tile or row: its titles, cover, whether it is gray or pinned, its download's
 * mark (`useCollectionMarks`), and what pressing it does.
 */
export function collectionTile(item: Collection, cover: CoverArt, { menu, mark }: { menu: boolean; mark?: ListMark }): TileSpec {
  return {
    id: item.key,
    title: item.title,
    subtitle: item.subtitle,
    cover,
    ...item.dim ? { dim: true } : {},
    ...item.pinned ? { pinned: true } : {},
    ...mark ? { mark } : {},
    ...menu ? { menu: true, menuLabel: `More options for ${item.title}` } : {},
    zoom: true,
    label: collectionLabel(item),
  };
}

/** A station's tile key, apart from the collections' keys. */
export const stationKey = (id: string) => `station:${id}`;

/**
 * A station as a tile (`StationTile`): its cover with the station mark, or the radio's gradient
 * without one. It plays rather than opens; offline it is gray, and while a station starts none
 * can be pressed. `starting`: the station starting, if any.
 */
export function stationTile(station: StationSummary, { size, radius, subtitle, offline, starting }: {
  size: number; radius: number; subtitle: string; offline: boolean; starting: string | null;
}, source: CoverSource): TileSpec {
  const cover: CoverArt = station.artwork
    ? { covers: [source(station.artwork, size) ?? { uri: '' }], radius, mark: 'dot.radiowaves.left.and.right' }
    : coverArt({ special: 'radio' }, size, radius, source);
  return {
    id: stationKey(station.id), title: station.title, subtitle, cover,
    ...offline ? { dim: true } : {},
    ...offline || starting !== null ? { disabled: true } : {},
    ...starting === station.id ? { busy: true } : {},
    label: collectionLabel({ title: station.title, subtitle }),
  };
}

type Built = { sections: ListSection[]; items: Record<string, ListItem> };

/**
 * A grid of tiles, a row of the grid per list row. Rows are named by where they are in the grid,
 * not by what they hold: sorting, filtering or another category moves tiles between rows, and
 * each row on screen then shows its new tiles rather than being made again.
 */
export function gridSection(id: string, tiles: readonly TileSpec[], { columns, size, inset, pill, top }: { columns: number; size: number; inset: number; pill?: boolean; top?: number }): Built {
  const items: Record<string, ListItem> = {};
  const ids: string[] = [];
  for (let start = 0; start < tiles.length; start += columns) {
    const row = `${id}:${start / columns}`;
    ids.push(row);
    items[row] = { kind: 'tiles', browse: { tiles: tiles.slice(start, start + columns), size, ...pill ? { pill } : {}, ...top && start === 0 ? { top } : {} } };
  }
  return { sections: [{ id, kind: 'tiles', items: ids, inset }], items };
}

/** Collections as list rows, one each, named by the collection. */
export function rowsSection(id: string, rows: readonly TileSpec[], { size, inset }: { size: number; inset: number }): Built {
  const items: Record<string, ListItem> = {};
  const ids: string[] = [];
  for (const row of rows) {
    const item = `${id}:${row.id}`;
    // A collection listed twice keeps its first place (ids must be unique in a list).
    if (item in items) continue;
    ids.push(item);
    items[item] = { kind: 'collection', browse: { row, size } };
  }
  return { sections: [{ id, kind: 'collection', items: ids, inset }], items };
}

/** A section's title, with its button ("See all"), `top` points below what is above it. */
export function titleSection(id: string, title: BrowseContent, inset: number): Built {
  return { sections: [{ id, kind: 'browseTitle', items: [id], inset }], items: { [id]: { kind: 'browseTitle', browse: title } } };
}

/** A rail of tiles, scrolling sideways from the page's gutter (the rail insets its own tiles). */
export function railSection(id: string, tiles: readonly TileSpec[], size: number): Built {
  return { sections: [{ id, kind: 'rail', items: [id], inset: 0 }], items: { [id]: { kind: 'rail', browse: { tiles, size } } } };
}

/** A line of text under the row before it: what in a song matched a search (its lyrics, its credits). */
export function noteSection(id: string, text: string, { leading, trailing }: { leading: number; trailing: number }): Built {
  return { sections: [{ id, kind: 'browseNote', items: [id], inset: leading, insetTrailing: trailing }], items: { [id]: { kind: 'browseNote', browse: { detail: text } } } };
}

/** The parts of a list, in order, as one. */
export function joinSections(parts: readonly Built[]): Built {
  const built: Built = { sections: [], items: {} };
  for (const part of parts) {
    built.sections.push(...part.sections);
    Object.assign(built.items, part.items);
  }
  return built;
}
