import { likedCoverTone, madeCoverLayout, mixTitle } from '@squirmy/client-core';
import type { Artwork } from '@squirmy/contracts';
import type { Href } from 'expo-router';
import type { BrowseContent, CoverArt, ListCover, ListItem, ListMark, ListSection, TileSpec } from '../../modules/lists';
import { specialCovers, type Collection } from '../library/collections';
import { collectionLabel } from '../library/collectionLabel';
import { madeCover } from '../library/madeArt';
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
 * A collection's cover as `CollectionCover` draws it: a made cover (a mix's, `madeCover`), four
 * covers as a mosaic, one cover, Liked Songs' heart on its tone, or the artwork (an artist's
 * round) with its placeholder symbol.
 */
export function coverArt(item: Pick<Collection, 'kind' | 'title' | 'artwork' | 'artworks' | 'special' | 'round' | 'made' | 'custom'>, size: number, radius: number, source: CoverSource): CoverArt {
  // A cover that has no address shows its placeholder, as `Cover` does.
  const cover = (artwork: Artwork, points: number): ListCover => source(artwork, points) ?? { uri: '' };
  // A mix, Top Songs or a list without covers: its name on its art's colour (`madeCover`).
  const made = madeCover(item);
  if (made) return { name: made.name, tone: made.tone, covers: made.covers.map(artwork => cover(artwork, madeCoverLayout(size).tile)), radius };
  const covers = mosaicCovers(item.artworks ?? []);
  if (covers.length >= 4) return { covers: covers.slice(0, 4).map(artwork => cover(artwork, size / 2)), radius };
  if (covers[0]) return { covers: [cover(covers[0], size)], radius };
  // Liked Songs: its heart on one flat tone; another built-in list without covers: the placeholder, its symbol on gray.
  if (item.special === 'liked') return { gradient: [likedCoverTone, likedCoverTone], symbol: specialCovers.liked.icon, radius };
  if (item.special) return { covers: [], icon: specialCovers[item.special].icon, radius };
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
export function collectionTile(item: Collection, cover: CoverArt, { menu, mark, viewerId }: { menu: boolean; mark?: ListMark; viewerId?: string | null }): TileSpec {
  // A daily mix by its label ("Indie Folk Mix"), as iOS titles mixes.
  const shown = { ...item, title: item.kind === 'mix' ? mixTitle(item.title) : item.title, subtitle: tileSubtitle(item, viewerId) };
  return {
    id: item.key,
    title: shown.title,
    subtitle: shown.subtitle,
    cover,
    ...item.dim ? { dim: true } : {},
    ...item.pinned ? { pinned: true } : {},
    ...mark ? { mark } : {},
    ...menu ? { menu: true, menuLabel: `More options for ${shown.title}` } : {},
    zoom: true,
    label: collectionLabel(shown),
  };
}

/**
 * A tile's second line. The viewer's own playlist says only that it is one, as Apple Music's do:
 * their own username after it ("Playlist · demo") read as a label rather than a name.
 */
export function tileSubtitle(item: Collection, viewerId?: string | null): string {
  // Drop only the redundant owner name. An offline status takes priority.
  if (viewerId && item.preview?.kind === 'playlist' && item.preview.summary.ownerId === viewerId
    && item.subtitle === `Playlist · ${item.preview.summary.ownerName}`) return 'Playlist';
  return item.subtitle;
}

/**
 * A tile without what it would say twice: no "Artist" under an artist's circle (the circle says
 * it). A pinned artist keeps "Artist" after its pin, which never stands on a line alone. Search's
 * rows keep the kind, where kinds mix in one run of rows.
 */
export function plainTile(tile: TileSpec): TileSpec {
  const { pinned, ...rest } = tile;
  const pin = Boolean(pinned);
  // An empty subtitle keeps its line in a grid, so the tiles of a row keep one baseline; a row
  // without one centres its title (`BrowseMetrics.rowSubtitle`).
  const subtitle = tile.cover.round && tile.subtitle === artistCaption && !pin ? '' : tile.subtitle;
  return { ...rest, subtitle, ...pin ? { pinned } : {} };
}
const artistCaption = 'Artist';

type Built = { sections: ListSection[]; items: Record<string, ListItem> };
/** A grid's columns and tile width, its inset, and the gap between its tiles where it isn't the usual 12 points (`gridLayout`). */
type GridOptions = { columns: number; size: number; inset: number; compact?: boolean; top?: number; gap?: number };

/**
 * A grid of tiles, a row of the grid per list row. Rows are named by where they are in the grid,
 * not by what they hold: sorting, filtering or another category moves tiles between rows, and
 * each row on screen then shows its new tiles rather than being made again.
 */
export function gridSection(id: string, tiles: readonly TileSpec[], { columns, size, inset, compact, top, gap }: GridOptions): Built {
  const items: Record<string, ListItem> = {};
  const ids: string[] = [];
  for (let start = 0; start < tiles.length; start += columns) {
    const row = `${id}:${start / columns}`;
    ids.push(row);
    items[row] = { kind: 'tiles', browse: { tiles: tiles.slice(start, start + columns), size, ...compact ? { compact } : {}, ...top && start === 0 ? { top } : {}, ...gap !== undefined ? { gap } : {} } };
  }
  return { sections: [{ id, kind: 'tiles', items: ids, inset }], items };
}

/** Collections as list rows, one each, named by the collection; `trailing` ends them short of the other edge. */
export function rowsSection(id: string, rows: readonly TileSpec[], { size, inset, trailing }: { size: number; inset: number; trailing?: number }): Built {
  const items: Record<string, ListItem> = {};
  const ids: string[] = [];
  for (const row of rows) {
    const item = `${id}:${row.id}`;
    // A collection listed twice keeps its first place (ids must be unique in a list).
    if (item in items) continue;
    ids.push(item);
    items[item] = { kind: 'collection', browse: { row, size } };
  }
  return { sections: [{ id, kind: 'collection', items: ids, inset, ...trailingInset(inset, trailing) }], items };
}

/** A section's title, with its button ("See all"), `top` points below what is above it. */
export function titleSection(id: string, title: BrowseContent, inset: number, trailing?: number): Built {
  return { sections: [{ id, kind: 'browseTitle', items: [id], inset, ...trailingInset(inset, trailing) }], items: { [id]: { kind: 'browseTitle', browse: title } } };
}

/** A section's trailing inset, set only where it differs from its leading one. */
function trailingInset(inset: number, trailing: number | undefined): { insetTrailing?: number } {
  return trailing === undefined || trailing === inset ? {} : { insetTrailing: trailing };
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

/**
 * Offline, what plays before what can't: `items` with the dimmed ones moved after the rest, each
 * part in its order. The same array when nothing moves.
 */
export function playableFirst<T extends { dim?: boolean }>(items: readonly T[]): readonly T[] {
  const firstDim = items.findIndex(item => item.dim);
  if (firstDim < 0 || items.slice(firstDim).every(item => item.dim)) return items;
  return [...items.filter(item => !item.dim), ...items.filter(item => item.dim)];
}

function sameMark(a: ListMark | undefined, b: ListMark | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.symbol === b.symbol && a.tone === b.tone && a.progress === b.progress;
}

function sameListCover(a: ListCover, b: ListCover): boolean {
  return a.uri === b.uri && a.key === b.key && a.thumbhash === b.thumbhash;
}

function sameCoverArt(a: CoverArt, b: CoverArt): boolean {
  if (a === b) return true;
  if (a.radius !== b.radius || a.round !== b.round || a.icon !== b.icon || a.name !== b.name || a.tone !== b.tone || a.symbol !== b.symbol) return false;
  if ((a.gradient?.[0] !== b.gradient?.[0]) || (a.gradient?.[1] !== b.gradient?.[1])) return false;
  const ac = a.covers;
  const bc = b.covers;
  if (ac === bc) return true;
  if (!ac || !bc || ac.length !== bc.length) return false;
  return ac.every((cover, index) => sameListCover(cover, bc[index]!));
}

/** Rows either side of the visible range whose browse items are built and sent natively. */
export const browseRowsAhead = 75;
/** Initial browse window size before the native list reports its first visible range (~100 rows/tiles). */
const initialBrowseRows = 100;

/** The inclusive `[from, to]` index range of browse rows near `range` (`from > to` when empty). */
export function nearBrowseRows(
  range: readonly [number, number] | undefined,
  count: number,
  ahead = browseRowsAhead,
  initial = initialBrowseRows,
): readonly [number, number] {
  if (count <= 0) return [0, -1];
  if (!range) return [0, Math.min(count - 1, Math.max(1, initial) - 1)];
  return [Math.max(0, range[0] - ahead), Math.min(count - 1, range[1] + ahead)];
}

/**
 * Reuses built `TileSpec` and `ListItem` objects across pagination and single-item updates
 * (such as one album's download mark advancing or another cover finishing caching), so
 * `useListData`'s identity fast-path skips re-serializing unchanged rows.
 */
export class BrowseItemCache {
  private readonly tiles = new Map<string, {
    item: Collection; size: number; radius: number; source: CoverSource; cover: CoverArt;
    mark: ListMark | undefined; viewerId: string | null | undefined; menu: boolean; plain: boolean; tile: TileSpec;
  }>();
  private readonly rows = new Map<string, {
    tiles: readonly TileSpec[]; size: number; compact?: boolean; top?: number; gap?: number; item: ListItem;
  }>();
  private readonly gridIds = new Map<string, { count: number; ids: string[] }>();
  private readonly rowOrder = new Map<string, {
    source: readonly Collection[]; unique: Collection[]; ids: string[]; seenKeys: Set<string>;
  }>();
  private readonly seenTiles = new Set<string>();
  private readonly seenRows = new Set<string>();
  private readonly seenSections = new Set<string>();

  /** Starts a build pass; `finish()` drops entries not used in this pass. */
  begin(): void {
    this.seenTiles.clear();
    this.seenRows.clear();
    this.seenSections.clear();
  }

  tile(
    scope: string,
    item: Collection,
    options: { size: number; radius: number; source: CoverSource; mark?: ListMark; viewerId?: string | null; menu: boolean; plain?: boolean },
  ): TileSpec {
    const key = `${scope}:${item.key}`;
    this.seenTiles.add(key);
    const plain = Boolean(options.plain);
    const known = this.tiles.get(key);
    const sameMeta = known && known.item === item && known.size === options.size && known.radius === options.radius
      && sameMark(known.mark, options.mark) && known.viewerId === options.viewerId
      && known.menu === options.menu && known.plain === plain;
    if (sameMeta && known.source === options.source) return known.tile;
    const cover = coverArt(item, options.size, options.radius, options.source);
    if (sameMeta && sameCoverArt(known.cover, cover)) {
      known.source = options.source;
      return known.tile;
    }
    const built = collectionTile(item, cover, {
      menu: options.menu, mark: options.mark, viewerId: options.viewerId,
    });
    const tile = plain ? plainTile(built) : built;
    this.tiles.set(key, {
      item, size: options.size, radius: options.radius, source: options.source, cover,
      mark: options.mark, viewerId: options.viewerId, menu: options.menu, plain, tile,
    });
    return tile;
  }

  /**
   * Like `gridSection`, but builds `TileSpec` and `ListItem` payloads only for rows near `range`
   * (~100 tiles initially, ±ahead rows around `range` while scrolling), while still keeping all row
   * ids in the section snapshot (reusing/appending the id array across pages).
   */
  windowedGridSection(
    id: string,
    collections: readonly Collection[],
    options: GridOptions & { range?: readonly [number, number]; ahead?: number; tile: (item: Collection) => TileSpec },
  ): Built {
    this.seenSections.add(id);
    const { columns, size, inset, compact, top, gap, range, ahead, tile } = options;
    const rowCount = Math.ceil(collections.length / columns);
    const cachedIds = this.gridIds.get(id);
    let ids: string[];
    if (cachedIds && cachedIds.count === rowCount) {
      ids = cachedIds.ids;
    } else if (cachedIds && cachedIds.count < rowCount) {
      ids = cachedIds.ids.slice();
      for (let r = cachedIds.count; r < rowCount; r++) ids.push(`${id}:${r}`);
      this.gridIds.set(id, { count: rowCount, ids });
    } else {
      ids = new Array<string>(rowCount);
      for (let r = 0; r < rowCount; r++) ids[r] = `${id}:${r}`;
      this.gridIds.set(id, { count: rowCount, ids });
    }
    const items: Record<string, ListItem> = {};
    const initialRows = Math.ceil(initialBrowseRows / Math.max(1, columns));
    const rowAhead = ahead ?? Math.max(25, Math.ceil(browseRowsAhead / Math.max(1, columns)));
    const [fromRow, toRow] = nearBrowseRows(range, rowCount, rowAhead, initialRows);
    for (let r = fromRow; r <= toRow; r++) {
      const row = ids[r]!;
      this.seenRows.add(row);
      const start = r * columns;
      const end = Math.min(collections.length, start + columns);
      const slice: TileSpec[] = [];
      for (let i = start; i < end; i++) slice.push(tile(collections[i]!));
      const rowTop = top && r === 0 ? top : undefined;
      const known = this.rows.get(row);
      if (known && known.size === size && known.compact === compact && known.top === rowTop && known.gap === gap
        && known.tiles.length === slice.length && known.tiles.every((t, i) => t === slice[i])) {
        items[row] = known.item;
      } else {
        const built: ListItem = { kind: 'tiles', browse: { tiles: slice, size, ...compact ? { compact } : {}, ...rowTop ? { top: rowTop } : {}, ...gap !== undefined ? { gap } : {} } };
        this.rows.set(row, { tiles: slice, size, compact, top: rowTop, gap, item: built });
        items[row] = built;
      }
    }
    return { sections: [{ id, kind: 'tiles', items: ids, inset }], items };
  }

  /**
   * Like `rowsSection`, but builds `TileSpec` and `ListItem` payloads only for rows near `range`
   * (~100 rows initially, ±ahead rows around `range` while scrolling) and maintains deduplicated
   * row ids incrementally across pagination.
   */
  windowedRowsSection(
    id: string,
    collections: readonly Collection[],
    options: { size: number; inset: number; trailing?: number; range?: readonly [number, number]; ahead?: number; tile: (item: Collection) => TileSpec },
  ): Built {
    this.seenSections.add(id);
    const { size, inset, trailing, range, ahead, tile } = options;
    const prev = this.rowOrder.get(id);
    let unique: Collection[];
    let ids: string[];
    if (prev && prev.source === collections) {
      unique = prev.unique;
      ids = prev.ids;
    } else if (prev && collections.length >= prev.source.length && prefixMatches(collections, prev.source)) {
      if (collections.length === prev.source.length) {
        prev.source = collections;
        unique = prev.unique;
        ids = prev.ids;
      } else {
        unique = prev.unique.slice();
        ids = prev.ids.slice();
        const seenKeys = prev.seenKeys;
        for (let i = prev.source.length; i < collections.length; i++) {
          const col = collections[i]!;
          if (seenKeys.has(col.key)) continue;
          seenKeys.add(col.key);
          unique.push(col);
          ids.push(`${id}:${col.key}`);
        }
        this.rowOrder.set(id, { source: collections, unique, ids, seenKeys });
      }
    } else {
      unique = [];
      ids = [];
      const seenKeys = new Set<string>();
      for (let i = 0; i < collections.length; i++) {
        const col = collections[i]!;
        if (seenKeys.has(col.key)) continue;
        seenKeys.add(col.key);
        unique.push(col);
        ids.push(`${id}:${col.key}`);
      }
      this.rowOrder.set(id, { source: collections, unique, ids, seenKeys });
    }
    const items: Record<string, ListItem> = {};
    const [from, to] = nearBrowseRows(range, unique.length, ahead ?? browseRowsAhead, initialBrowseRows);
    for (let index = from; index <= to; index++) {
      const col = unique[index]!;
      const item = ids[index]!;
      this.seenRows.add(item);
      const spec = tile(col);
      const known = this.rows.get(item);
      if (known && known.size === size && known.tiles.length === 1 && known.tiles[0] === spec) {
        items[item] = known.item;
      } else {
        const built: ListItem = { kind: 'collection', browse: { row: spec, size } };
        this.rows.set(item, { tiles: [spec], size, item: built });
        items[item] = built;
      }
    }
    return { sections: [{ id, kind: 'collection', items: ids, inset, ...trailingInset(inset, trailing) }], items };
  }

  gridSection(id: string, tiles: readonly TileSpec[], options: GridOptions): Built {
    const items: Record<string, ListItem> = {};
    const ids: string[] = [];
    const { columns, size, inset, compact, top, gap } = options;
    for (let start = 0; start < tiles.length; start += columns) {
      const row = `${id}:${start / columns}`;
      ids.push(row);
      this.seenRows.add(row);
      const rowTop = top && start === 0 ? top : undefined;
      const slice = tiles.slice(start, start + columns);
      const known = this.rows.get(row);
      if (known && known.size === size && known.compact === compact && known.top === rowTop && known.gap === gap
        && known.tiles.length === slice.length && known.tiles.every((t, i) => t === slice[i])) {
        items[row] = known.item;
      } else {
        const built: ListItem = { kind: 'tiles', browse: { tiles: slice, size, ...compact ? { compact } : {}, ...rowTop ? { top: rowTop } : {}, ...gap !== undefined ? { gap } : {} } };
        this.rows.set(row, { tiles: slice, size, compact, top: rowTop, gap, item: built });
        items[row] = built;
      }
    }
    return { sections: [{ id, kind: 'tiles', items: ids, inset }], items };
  }

  rowsSection(id: string, rows: readonly TileSpec[], options: { size: number; inset: number; trailing?: number }): Built {
    const items: Record<string, ListItem> = {};
    const ids: string[] = [];
    const { size, inset, trailing } = options;
    for (const row of rows) {
      const item = `${id}:${row.id}`;
      if (item in items) continue;
      ids.push(item);
      this.seenRows.add(item);
      const known = this.rows.get(item);
      if (known && known.size === size && known.tiles.length === 1 && known.tiles[0] === row) {
        items[item] = known.item;
      } else {
        const built: ListItem = { kind: 'collection', browse: { row, size } };
        this.rows.set(item, { tiles: [row], size, item: built });
        items[item] = built;
      }
    }
    return { sections: [{ id, kind: 'collection', items: ids, inset, ...trailingInset(inset, trailing) }], items };
  }

  railSection(id: string, tiles: readonly TileSpec[], size: number): Built {
    this.seenRows.add(id);
    const known = this.rows.get(id);
    if (known && known.size === size && known.tiles.length === tiles.length && known.tiles.every((t, i) => t === tiles[i])) {
      return { sections: [{ id, kind: 'rail', items: [id], inset: 0 }], items: { [id]: known.item } };
    }
    const built: ListItem = { kind: 'rail', browse: { tiles, size } };
    this.rows.set(id, { tiles, size, item: built });
    return { sections: [{ id, kind: 'rail', items: [id], inset: 0 }], items: { [id]: built } };
  }

  finish(): void {
    for (const key of this.tiles.keys()) if (!this.seenTiles.has(key)) this.tiles.delete(key);
    for (const key of this.rows.keys()) if (!this.seenRows.has(key)) this.rows.delete(key);
    for (const key of this.gridIds.keys()) if (!this.seenSections.has(key)) this.gridIds.delete(key);
    for (const key of this.rowOrder.keys()) if (!this.seenSections.has(key)) this.rowOrder.delete(key);
  }
}

function prefixMatches<T>(next: readonly T[], before: readonly T[]): boolean {
  for (let i = 0; i < before.length; i++) if (next[i] !== before[i]) return false;
  return true;
}
