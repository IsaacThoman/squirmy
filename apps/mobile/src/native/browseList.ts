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
    ...menu ? { menu: true, menuLabel: `More options for ${item.title}` } : {},
    zoom: true,
    label: collectionLabel(shown),
  };
}

/**
 * A tile's second line. The viewer's own playlist says only that it is one, as Apple Music's do:
 * their own username after it ("Playlist · demo") read as a label rather than a name.
 */
export function tileSubtitle(item: Collection, viewerId?: string | null): string {
  if (viewerId && item.preview?.kind === 'playlist' && item.preview.summary.ownerId === viewerId) return 'Playlist';
  return item.subtitle;
}

/**
 * A tile where its place already says what it says twice: no "Artist" under an artist's circle
 * (the circle says it) and no pin before its subtitle under a Pinned heading. A pinned artist
 * elsewhere keeps "Artist" after its pin, which never stands on a line alone. Search's rows keep
 * the kind, where kinds mix in one run of rows.
 */
export function plainTile(tile: TileSpec, { pinnedSection = false }: { pinnedSection?: boolean } = {}): TileSpec {
  const { pinned, ...rest } = tile;
  const pin = Boolean(pinned) && !pinnedSection;
  // An empty subtitle keeps its line in a grid, so the tiles of a row keep one baseline; a row
  // without one centres its title (`BrowseMetrics.rowSubtitle`).
  const subtitle = tile.cover.round && tile.subtitle === artistCaption && !pin ? '' : tile.subtitle;
  return { ...rest, subtitle, ...pin ? { pinned } : {} };
}
const artistCaption = 'Artist';

type Built = { sections: ListSection[]; items: Record<string, ListItem> };

/**
 * A grid of tiles, a row of the grid per list row. Rows are named by where they are in the grid,
 * not by what they hold: sorting, filtering or another category moves tiles between rows, and
 * each row on screen then shows its new tiles rather than being made again.
 */
export function gridSection(id: string, tiles: readonly TileSpec[], { columns, size, inset, compact, top }: { columns: number; size: number; inset: number; compact?: boolean; top?: number }): Built {
  const items: Record<string, ListItem> = {};
  const ids: string[] = [];
  for (let start = 0; start < tiles.length; start += columns) {
    const row = `${id}:${start / columns}`;
    ids.push(row);
    items[row] = { kind: 'tiles', browse: { tiles: tiles.slice(start, start + columns), size, ...compact ? { compact } : {}, ...top && start === 0 ? { top } : {} } };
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
