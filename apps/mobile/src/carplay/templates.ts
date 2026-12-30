import {
  albumPresentation, artistBlocked, ARTIST_BLOCKED_LABEL, homeSectionTitled, isArtistBlocked, releaseSubtitle, UNAVAILABLE_LABEL, type Viewer,
} from '@squirmy/client-core';
import type {
  AlbumRef, AlbumSummary, ArtistSectionKey, ArtistSummary, Artwork, HomeItem, HomeResponse, LibraryItem, MixSummary, PlaybackContext, PlaylistSummary, QueueEntry, TrackSummary,
} from '@squirmy/contracts';
import { NOT_DOWNLOADED_LABEL, unavailableReason } from '../downloads/model';
import { pendingQueueRow, queueRow } from '../player/session';

export type CarPlayLimits = {
  maximumItems: number;
  maximumSections: number;
  maximumTabCount: number;
  maximumImageRowItems: number;
  maximumHeaderActions?: number;
  generation?: number;
  listImagePixels?: number;
  chipImagePixels?: number;
  imageRowImagePixels?: number;
  headerImagePixels?: number;
};

/** A cover of an image row. A chip's has a symbol where it has no cover, and is round for an artist. */
type CarPlayImage = { id: string; title: string; imageUrl?: string; icon?: string; round?: boolean; enabled?: boolean };
export type CarPlayRow = {
  id: string;
  title: string;
  detail?: string;
  imageUrl?: string;
  icon?: string;
  enabled?: boolean;
  playing?: boolean;
  disclosure?: boolean;
  images?: CarPlayImage[];
  /** The images as chips, two to a line, each its cover and title side by side, with no title above them (iOS 26). */
  chips?: boolean;
};

export type CarPlayList = {
  id: string;
  title: string;
  tabIcon?: string;
  sections: { title?: string; items: CarPlayRow[] }[];
  emptyTitle?: string;
  emptyDetail?: string;
  loading?: boolean;
  header?: { title: string; detail?: string; imageUrl?: string; icon?: string; actionIds: string[] };
};

export type BrowseRoute =
  | { type: 'album' | 'playlist'; id: string; title: string; downloaded?: boolean }
  | { type: 'artist'; id: string; title: string; section?: ArtistSectionKey | 'songs' }
  | { type: 'mix'; id: string; title: string; presetSlug?: string; seedArtistId?: string }
  | { type: 'liked'; title: string; downloaded?: boolean }
  | { type: 'downloaded-songs'; title: string };

type PlayAction = {
  type: 'play';
  tracks: readonly TrackSummary[];
  options: { start?: number; shuffle?: boolean; prepare?: boolean; context: PlaybackContext };
  loadTracks?: (signal?: AbortSignal) => Promise<readonly TrackSummary[]>;
};

export type BrowseAction = PlayAction
  | { type: 'open'; route: BrowseRoute }
  | { type: 'queue'; entryId: string; track: TrackSummary }
  | { type: 'run'; run: () => void | Promise<void> };

export type BrowsePage = { list: CarPlayList; actions: Record<string, BrowseAction>; offset?: number };

export type BrowsePresentation = {
  limits: CarPlayLimits;
  offline: boolean;
  viewer: Viewer | null;
  currentTrackId?: string;
  canPlay: (track: TrackSummary) => boolean;
  /** Collection metadata can be browsed offline when its music is on the phone. */
  canOpen: (route: BrowseRoute) => boolean;
  artwork: (artwork: Artwork | null | undefined, placement?: 'chip' | 'rail' | 'header') => string | undefined;
};

type Row = {
  item: CarPlayRow;
  artwork?: Artwork | null;
  /** Its cover drawn round, as an artist's is, where it is a chip. */
  round?: boolean;
  action?: BrowseAction;
  children?: Row[];
};

type Section = { title?: string; rows: Row[] };
type ListHeader = Pick<CarPlayList, 'id' | 'title' | 'tabIcon'>;

export const homeTab = { id: 'home', title: 'Home', tabIcon: 'music.note.house' };
export const libraryTab = { id: 'library', title: 'Library', tabIcon: 'music.note.list' };
export const downloadsTab = { id: 'downloads', title: 'Downloads', tabIcon: 'arrow.down.circle' };
const queueHeader = { id: 'up-next', title: 'Up Next' };
export const signInMessage = 'Open Squirmy on your iPhone to sign in.';
export const pendingApprovalMessage = 'Waiting for an admin to approve your account.';
export const offlineMessage = 'Check your connection to the server.';

export function routeHeader(route: BrowseRoute): ListHeader {
  const id = 'id' in route ? `${route.type}:${route.id}` : route.type;
  if (route.type === 'artist' && route.section) return { id: `${id}:${route.section}`, title: route.title };
  return { id: 'downloaded' in route && route.downloaded ? `downloaded:${id}` : id, title: route.title };
}

/** Keep lists short enough to scan and respect head units with stricter limits. */
export function itemLimit(limits: CarPlayLimits): number {
  return Math.max(1, Math.min(limits.maximumItems, 24));
}

function sectionLimit(limits: CarPlayLimits): number {
  return Math.max(1, limits.maximumSections);
}

function page(
  header: ListHeader,
  sections: Section[],
  presentation: BrowsePresentation,
  empty: { title: string; detail?: string } = { title: 'Nothing here yet' },
): BrowsePage {
  const actions: BrowsePage['actions'] = {};
  let remaining = itemLimit(presentation.limits);
  const visibleSections = sections.filter(section => section.rows.length).slice(0, sectionLimit(presentation.limits)).flatMap(section => {
    const rows = section.rows.slice(0, remaining);
    remaining -= rows.length;
    if (!rows.length) return [];
    const items = rows.map(({ item, action, artwork, children }) => {
      if (action && item.enabled !== false) actions[item.id] = action;
      if (!children) return { ...item, imageUrl: presentation.artwork(artwork) };
      const images = children.map((child): CarPlayImage => {
        if (child.action && child.item.enabled !== false) actions[child.item.id] = child.action;
        return {
          id: child.item.id, title: child.item.title, icon: child.item.icon, round: child.round, enabled: child.item.enabled,
          imageUrl: presentation.artwork(child.artwork, item.chips ? 'chip' : 'rail'),
        };
      });
      return { ...item, images };
    });
    return [{ title: section.title, items }];
  });
  return {
    list: { ...header, sections: visibleSections, emptyTitle: empty.title, emptyDetail: empty.detail },
    actions,
  };
}

export function messagePage(
  header: ListHeader,
  title: string,
  detail?: string,
  retry?: () => void | Promise<void>,
): BrowsePage {
  const retryId = 'retry';
  return {
    list: {
      ...header,
      sections: retry ? [{ items: [
        { id: 'status', title, detail, enabled: false },
        { id: retryId, title: 'Try Again', icon: 'arrow.clockwise' },
      ] }] : [],
      emptyTitle: title,
      emptyDetail: detail,
    },
    actions: retry ? { [retryId]: { type: 'run', run: retry } } : {},
  };
}

export function loadingPage(route: BrowseRoute): BrowsePage {
  const result = messagePage(routeHeader(route), 'Loading…');
  result.list.loading = true;
  return result;
}

export function queueLoadingPage(): BrowsePage {
  const result = messagePage(queueHeader, 'Loading…');
  result.list.loading = true;
  return result;
}

export type Paging = {
  offset: number;
  onPage: (offset: number) => void | Promise<void>;
  hasMore?: boolean;
  /** A short server page may end before the normal display boundary. */
  previous?: number;
  next?: number;
};

/** At most one template is needed to page through a long list. The navigation rows keep
 * a fixed budget so the forward and back buttons always land on the same boundaries. */
export function pageSize(limits: CarPlayLimits, controls = 0): number {
  return Math.max(1, itemLimit(limits) - controls - 2);
}

export function pageOffset(offset: number, count: number, size: number): number {
  return offset < count ? offset : Math.floor(Math.max(0, count - 1) / size) * size;
}

/**
 * Computes the visible slice of a potentially large source array BEFORE mapping items to rows,
 * avoiding O(N) row allocations and availability scans when CarPlay displays at most 24 rows.
 */
function pagedWindow<T>(
  source: readonly T[],
  ui: BrowsePresentation,
  paging: Paging,
  controls: Row[] = [],
  mapRow: (item: T, index: number) => Row | null,
): { rows: Row[]; offset: number } {
  const limit = itemLimit(ui.limits);
  if (source.length + controls.length <= limit && !paging.hasMore) {
    return { rows: [...controls, ...source.map(mapRow).filter(row => row !== null)], offset: 0 };
  }
  if (limit < 3) {
    const budget = Math.max(0, limit - controls.length);
    return { rows: [...controls, ...source.slice(0, budget).map(mapRow).filter(row => row !== null)].slice(0, limit), offset: 0 };
  }
  const size = pageSize(ui.limits, controls.length);
  const offset = pageOffset(paging.offset, source.length, size);
  const end = Math.min(offset + size, source.length, paging.next ?? Infinity);
  const previous = offset === paging.offset && paging.previous !== undefined ? paging.previous : Math.max(0, offset - size);
  const nav = (id: string, title: string, icon: string, to: number): Row => ({
    item: { id, title, icon },
    action: { type: 'run', run: () => paging.onPage(to) },
  });
  const back = offset > 0 ? [nav('previous-page', 'Previous', 'chevron.up', previous)] : [];
  const more = end < source.length || paging.hasMore ? [nav('next-page', 'More', 'chevron.down', end)] : [];
  const slice: Row[] = [];
  for (let index = offset; index < end; index++) {
    const row = mapRow(source[index]!, index);
    if (row) slice.push(row);
  }
  return { rows: [...controls, ...back, ...slice, ...more], offset };
}

function routeRow(route: BrowseRoute, id: string, detail: string, icon: string, artwork: Artwork | null | undefined, ui: BrowsePresentation, reason?: string): Row {
  const enabled = !reason && ui.canOpen(route);
  return {
    item: { id, title: route.title, detail: enabled ? detail : reason ?? NOT_DOWNLOADED_LABEL, icon, enabled, disclosure: enabled },
    artwork, action: { type: 'open', route },
  };
}

function albumRow(album: AlbumSummary, id: string, ui: BrowsePresentation, detail = album.artistCredit): Row {
  const reason = artistBlocked(album, ui.viewer) ? ARTIST_BLOCKED_LABEL
    : !ui.offline && albumPresentation(album, ui.viewer) === 'dimmed' ? UNAVAILABLE_LABEL : undefined;
  return routeRow({ type: 'album', id: album.id, title: album.title }, id, detail, 'music.note', album.artwork, ui, reason);
}

function artistRow(artist: ArtistSummary, id: string, ui: BrowsePresentation): Row {
  const reason = artist.blocked || isArtistBlocked(artist.id, ui.viewer) ? ARTIST_BLOCKED_LABEL : undefined;
  return { ...routeRow({ type: 'artist', id: artist.id, title: artist.name }, id, 'Artist', 'person.crop.circle', artist.image, ui, reason), round: true };
}

function playlistRow(playlist: PlaylistSummary, id: string, ui: BrowsePresentation): Row {
  return routeRow({ type: 'playlist', id: playlist.id, title: playlist.name }, id, 'Playlist', 'music.note.list', playlist.artworks[0], ui);
}

export function mixRoute(mix: Pick<MixSummary, 'id' | 'name' | 'presetSlug' | 'seed' | 'trackCount'>): Extract<BrowseRoute, { type: 'mix' }> {
  const presetSlug = mix.presetSlug ?? undefined;
  const seedArtistId = !presetSlug && mix.seed?.type === 'artist' && mix.trackCount === 0 ? mix.seed.id : undefined;
  return {
    type: 'mix',
    id: mix.id,
    title: mix.name,
    ...(presetSlug ? { presetSlug } : {}),
    ...(seedArtistId ? { seedArtistId } : {}),
  };
}

function mixRow(mix: MixSummary, id: string, ui: BrowsePresentation): Row {
  return routeRow(mixRoute(mix), id, mix.description, 'music.note.list', mix.artworks[0], ui);
}

function trackRow(
  prefix: string,
  track: TrackSummary,
  start: number,
  allTracks: readonly TrackSummary[],
  context: PlaybackContext,
  ui: BrowsePresentation,
  loadTracks?: PlayAction['loadTracks'],
  prepare?: boolean,
): Row {
  const enabled = ui.canPlay(track);
  return {
    item: {
      id: `${prefix}:${track.id}:${start}`, title: track.title, icon: 'music.note',
      detail: enabled ? track.artistCredit : unavailableReason(track, ui.offline, ui.viewer),
      enabled, playing: track.id === ui.currentTrackId,
    },
    artwork: track.album?.artwork,
    action: { type: 'play', tracks: allTracks, options: { start, context, prepare }, loadTracks },
  };
}

function homeItemRow(item: HomeItem, idFor: (id: string) => string, ui: BrowsePresentation): Row | null {
  switch (item.kind) {
    case 'album': return albumRow(item.album, idFor(`album:${item.album.id}`), ui);
    case 'artist': return artistRow(item.artist, idFor(`artist:${item.artist.id}`), ui);
    case 'playlist': return playlistRow(item.playlist, idFor(`playlist:${item.playlist.id}`), ui);
    case 'liked': return routeRow({ type: 'liked', title: 'Liked Songs' }, idFor('liked'), 'Playlist', 'heart.fill', null, ui);
    case 'mix': return mixRow(item.mix, idFor(`mix:${item.mix.id}`), ui);
    default: return null; // A kind added by a newer server.
  }
}

/** Chips in Jump back in, as many as the phone's pills. */
const chipLimit = 8;
const railLimit = 4;

export function homePage(home: HomeResponse, ui: BrowsePresentation): BrowsePage {
  const maxSectionCount = Math.min(sectionLimit(ui.limits), itemLimit(ui.limits));
  const groups = home.sections.flatMap(section => {
    const idFor = (id: string) => `home:${section.id}:${id}`;
    const maxItems = homeSectionTitled(section) ? railLimit : chipLimit;
    let rows: Row[];
    switch (section.kind) {
      case 'items': rows = section.items.slice(0, maxItems).map(item => homeItemRow(item, idFor, ui)).filter(row => row !== null); break;
      case 'albums': rows = section.albums.slice(0, maxItems).map(album => albumRow(album, idFor(album.id), ui)); break;
      case 'artists': rows = section.artists.slice(0, maxItems).map(artist => artistRow(artist, idFor(artist.id), ui)); break;
      case 'playlists': rows = section.playlists.slice(0, maxItems).map(playlist => playlistRow(playlist, idFor(playlist.id), ui)); break;
      case 'tracks': {
        const context: PlaybackContext = section.mix
          ? { type: 'mix', id: section.mix.id, title: section.mix.name }
          : { type: 'other', id: section.id, title: section.title };
        rows = section.tracks.slice(0, maxItems).map((track, index) => trackRow(idFor('song'), track, index, section.tracks, context, ui));
        break;
      }
      default: return [];
    }
    return rows.length ? [{ id: section.id, title: section.title, titled: homeSectionTitled(section), rows }] : [];
  }).slice(0, maxSectionCount);
  const rowsPerSection = Math.max(1, Math.min(4, Math.floor(itemLimit(ui.limits) / Math.max(1, groups.length))));
  const sections = groups.map(({ id, title, titled, rows }) => {
    if (!titled) {
      // Jump back in, as the phone's pills: chips under no title, each enabled on its own.
      const chips = rows.slice(0, Math.min(chipLimit, ui.limits.maximumImageRowItems));
      return chips.length
        ? { rows: [{ item: { id: `chips:${id}`, title: '', chips: true }, children: chips }] }
        : { rows: rows.slice(0, rowsPerSection) };
    }
    const children = rows.slice(0, Math.min(railLimit, ui.limits.maximumImageRowItems));
    // A native image row has one enabled state for the whole row, and no playing marker.
    const canUseRail = children.length > 1 && children.every(child => child.item.enabled !== false && !child.item.playing)
      && children.some(child => child.artwork);
    return canUseRail
      ? { rows: [{ item: { id: `rail:${id}`, title }, children }] }
      : { title, rows: rows.slice(0, rowsPerSection) };
  });
  return page(homeTab, sections, ui, { title: 'No music yet' });
}

// Keep cursor drift and unknown kinds out of the paging count as well as the native row IDs.
export function libraryRows(items: readonly LibraryItem[], liftPins: boolean): LibraryItem[] {
  const seen = new Set<string>();
  const pinned: LibraryItem[] = [];
  const rest: LibraryItem[] = [];
  for (const item of items) {
    let id: string;
    switch (item.kind) {
      case 'liked': id = 'liked'; break;
      case 'album': id = `album:${item.album.id}`; break;
      case 'artist': id = `artist:${item.artist.id}`; break;
      case 'playlist': id = `playlist:${item.playlist.id}`; break;
      case 'mix': id = `mix:${item.mix.id}`; break;
      default: continue;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    (liftPins && item.pinned ? pinned : rest).push(item);
  }
  return pinned.length ? pinned.concat(rest) : rest;
}

export function libraryPage(items: readonly LibraryItem[], ui: BrowsePresentation, paging: Paging): BrowsePage {
  const { rows, offset } = pagedWindow(items, ui, paging, [], item => homeItemRow(item, id => id, ui));
  return { ...page(libraryTab, [{ rows }], ui, { title: 'Your library is empty' }), offset };
}

export type DownloadCollection = { route: Exclude<BrowseRoute, { type: 'mix' }>; detail: string; artwork?: Artwork; album?: AlbumSummary };
const downloadIcon: Record<DownloadCollection['route']['type'], string> = {
  album: 'music.note', playlist: 'music.note.list', artist: 'person.crop.circle', liked: 'heart.fill', 'downloaded-songs': 'music.note',
};

export function downloadsPage(collections: readonly DownloadCollection[], ui: BrowsePresentation, paging: Paging): BrowsePage {
  const { rows, offset } = pagedWindow(collections, ui, paging, [], ({ route, detail, artwork, album }) =>
    routeRow(route, routeHeader(route).id, detail, downloadIcon[route.type], artwork, ui,
      artistBlocked(album, ui.viewer) ? ARTIST_BLOCKED_LABEL : undefined));
  return { ...page(downloadsTab, [{ rows }], ui, { title: 'No downloads yet' }), offset };
}

export function songsPage(
  route: BrowseRoute,
  tracks: readonly TrackSummary[],
  context: PlaybackContext,
  ui: BrowsePresentation,
  paging: Paging,
  { loadTracks, subtitle, artwork, prepare }: { loadTracks?: PlayAction['loadTracks']; prepare?: boolean; subtitle?: string; artwork?: Artwork | null } = {},
): BrowsePage {
  const controls = ui.limits.maximumItems >= 5 && tracks.some(ui.canPlay) ? [
    { item: { id: 'play', title: 'Play', icon: 'play.fill' }, action: { type: 'play', tracks, options: { shuffle: false, context, prepare }, loadTracks } },
    { item: { id: 'shuffle', title: 'Shuffle', icon: 'shuffle' }, action: { type: 'play', tracks, options: { shuffle: true, context, prepare }, loadTracks } },
  ] satisfies Row[] : [];
  const header = routeHeader(route);
  // Swift needs the models for the header buttons but removes those buttons before counting list rows.
  const inHeader = route.type === 'downloaded-songs' ? 0 : Math.min(ui.limits.maximumHeaderActions ?? 0, controls.length);
  const { rows, offset } = pagedWindow(tracks, ui, paging, controls.slice(inHeader),
    (track, index) => trackRow('song', track, index, tracks, context, ui, loadTracks, prepare));
  const result = page(header, [{ rows }], ui, { title: 'No songs yet' });
  result.offset = offset;
  if (inHeader) {
    const buttons = controls.slice(0, inHeader);
    result.list.sections[0]!.items.unshift(...buttons.map(row => row.item));
    for (const row of buttons) result.actions[row.item.id] = row.action;
  }
  if (controls.length && route.type !== 'downloaded-songs') {
    const icon = !artwork && route.type === 'liked' ? 'heart.fill' : undefined;
    result.list.header = {
      title: header.title,
      detail: subtitle,
      imageUrl: ui.artwork(artwork, 'header'),
      ...(icon ? { icon } : {}),
      actionIds: controls.map(row => row.item.id),
    };
  }
  return result;
}

type ArtistRoute = Extract<BrowseRoute, { type: 'artist' }>;
export type ArtistRelease = AlbumRef | AlbumSummary | { section: ArtistSectionKey; title: string; total: number };

export function artistPage(
  route: ArtistRoute,
  artist: {
    id: string; name: string; topTracks: readonly TrackSummary[]; albums: readonly ArtistRelease[];
    savedAlbum?: (id: string) => AlbumSummary | undefined;
  },
  ui: BrowsePresentation,
  paging: Paging,
): BrowsePage {
  const context: PlaybackContext = { type: 'artist', id: artist.id, title: artist.name };
  const songsTitle = ui.offline ? 'Songs' : 'Top Songs';
  if (route.section === 'songs') return songsPage(route, artist.topTracks, context, ui, paging);
  const more = (section: NonNullable<ArtistRoute['section']>, title: string, detail: string): Row =>
    routeRow({ type: 'artist', id: artist.id, section, title }, `all:${section}`, detail, 'list.bullet', undefined, ui);
  const release = (album: ArtistRelease): Row => {
    if ('section' in album) return more(album.section, `All ${album.title}`, String(album.total));
    const id = `album:${album.id}`;
    if ('availability' in album) return albumRow(album, id, ui, releaseSubtitle(album));
    // A cached song carries an album reference without credits. Resolve only visible rows.
    const blocked = ui.viewer?.blockedArtistIds?.length && artistBlocked(artist.savedAlbum?.(album.id), ui.viewer);
    return routeRow({ type: 'album', id: album.id, title: album.title }, id, 'Album', 'music.note', album.artwork, ui,
      blocked ? ARTIST_BLOCKED_LABEL : undefined);
  };
  const header = { ...routeHeader(route), title: route.section ? route.title : artist.name };
  const empty = { title: 'No songs or releases yet' };
  if (!artist.albums.length || !artist.topTracks.length || sectionLimit(ui.limits) < 2 || itemLimit(ui.limits) < 6) {
    const source = [...artist.topTracks, ...artist.albums];
    const { rows, offset } = pagedWindow(source, ui, paging, [], (item, index) => 'album' in item
      ? trackRow('top', item, index, artist.topTracks, context, ui)
      : release(item));
    return { ...page(header, [{ rows }], ui, empty), offset };
  }
  const slots = Math.min(6, itemLimit(ui.limits) - 3);
  const previewCount = artist.topTracks.length > slots ? slots - 1 : slots;
  const preview = artist.topTracks.slice(0, previewCount).map((track, index) => trackRow('top', track, index, artist.topTracks, context, ui));
  if (previewCount < artist.topTracks.length) preview.push(more('songs', `All ${songsTitle}`, String(artist.topTracks.length)));
  const { rows, offset } = pagedWindow(artist.albums, ui, paging, preview, release);
  return {
    ...page(header, [{ title: songsTitle, rows: preview }, { title: 'Releases', rows: rows.slice(preview.length) }], ui, empty),
    offset,
  };
}

export function queuePage({
  entries, current, tracks, presentation: ui, offset, onPage, playingHere = true,
}: {
  entries: readonly QueueEntry[];
  current: QueueEntry | null;
  playingHere?: boolean;
  tracks: ReadonlyMap<string, TrackSummary>;
  presentation: BrowsePresentation;
  offset: number;
  onPage: Paging['onPage'];
}): BrowsePage {
  const row = (entry: QueueEntry, playing: boolean): Row => {
    const track = tracks.get(entry.id);
    const pending = pendingQueueRow(ui.offline);
    const { detail, unavailable } = queueRow(entry, track, { playable: track ? ui.canPlay(track) : !ui.offline, offline: ui.offline, viewer: ui.viewer });
    return {
      item: { id: entry.id, title: track?.title ?? pending.title, detail: track || detail ? detail : pending.detail, icon: 'music.note',
        playing, enabled: !playing && !unavailable && Boolean(track) },
      artwork: track?.album?.artwork,
      action: track && { type: 'queue', entryId: entry.id, track },
    };
  };
  const upcoming = entries.filter(entry => entry.id !== current?.id);
  const now = current && playingHere && !current.blocked && current.state !== 'failed' && (itemLimit(ui.limits) >= 4 || upcoming.length === 0) ? [row(current, true)] : [];
  const { rows, offset: shown } = pagedWindow(upcoming, ui, { offset, onPage }, now, entry => row(entry, false));
  const visible = now.length ? rows.slice(1) : rows;
  const twoSections = now.length > 0 && sectionLimit(ui.limits) > 1;
  return {
    ...page(queueHeader, twoSections ? [{ title: 'Now Playing', rows: now }, { title: 'Up Next', rows: visible }] : [{ rows }],
      ui, { title: 'Nothing queued' }),
    offset: shown,
  };
}
