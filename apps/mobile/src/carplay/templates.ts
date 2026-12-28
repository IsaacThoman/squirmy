import { homeSectionTitled, releaseSubtitle, type Viewer } from '@squirmy/client-core';
import type {
  AlbumSummary, ArtistSummary, Artwork, HomeItem, HomeResponse, LibraryItem, MixSummary, PlaybackContext, PlaylistSummary, QueueEntry, TrackSummary,
} from '@squirmy/contracts';
import { NOT_DOWNLOADED_LABEL, unavailableReason } from '../downloads/model';
import { pendingQueueRow, queueRow } from '../player/session';

export type CarPlayLimits = {
  maximumItems: number;
  maximumSections: number;
  maximumTabCount: number;
  maximumImageRowItems: number;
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
  | { type: 'artist'; id: string; title: string }
  | { type: 'mix'; id: string; title: string; presetSlug?: string; seedArtistId?: string }
  | { type: 'liked'; title: string; downloaded?: boolean }
  | { type: 'downloaded-songs'; title: string };

type PlayAction = {
  type: 'play';
  tracks: readonly TrackSummary[];
  options: { start?: number; shuffle?: boolean; context: PlaybackContext };
  loadTracks?: () => Promise<readonly TrackSummary[]>;
};

export type BrowseAction = PlayAction
  | { type: 'open'; route: BrowseRoute }
  | { type: 'queue'; entryId: string; track: TrackSummary }
  | { type: 'run'; run: () => void | Promise<void> };

export type BrowsePage = { list: CarPlayList; actions: Record<string, BrowseAction> };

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
        const image = { id: child.item.id, title: child.item.title };
        return item.chips
          ? { ...image, imageUrl: presentation.artwork(child.artwork, 'chip'), icon: child.item.icon, round: child.round, enabled: child.item.enabled }
          : { ...image, imageUrl: presentation.artwork(child.artwork, 'rail') };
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

type Paging = {
  offset: number;
  onPage: (offset: number) => void | Promise<void>;
  hasMore?: boolean;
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
  mapRow: (item: T, index: number) => Row,
): Row[] {
  const limit = itemLimit(ui.limits);
  if (source.length + controls.length <= limit && !paging.hasMore && paging.offset === 0) {
    return [...controls, ...source.map(mapRow)];
  }
  if (limit < 3) {
    const budget = Math.max(0, limit - controls.length);
    return [...controls, ...source.slice(0, budget).map(mapRow)].slice(0, limit);
  }
  const size = pageSize(ui.limits, controls.length);
  const offset = pageOffset(paging.offset, source.length, size);
  const end = Math.min(offset + size, source.length);
  const nav = (id: string, title: string, icon: string, to: number): Row => ({
    item: { id, title, icon },
    action: { type: 'run', run: () => paging.onPage(to) },
  });
  const back = offset > 0 ? [nav('previous-page', 'Previous', 'chevron.up', Math.max(0, offset - size))] : [];
  const more = end < source.length || paging.hasMore ? [nav('next-page', 'More', 'chevron.down', Math.min(offset + size, source.length))] : [];
  const slice: Row[] = [];
  for (let index = offset; index < end; index++) {
    slice.push(mapRow(source[index]!, index));
  }
  return [...controls, ...back, ...slice, ...more];
}

function routeRow(route: BrowseRoute, id: string, detail: string, icon: string, artwork: Artwork | null | undefined, ui: BrowsePresentation): Row {
  const enabled = ui.canOpen(route);
  return {
    item: { id, title: route.title, detail: enabled ? detail : NOT_DOWNLOADED_LABEL, icon, enabled, disclosure: enabled },
    artwork, action: { type: 'open', route },
  };
}

function albumRow(album: AlbumSummary, id: string, ui: BrowsePresentation, detail = album.artistCredit): Row {
  return routeRow({ type: 'album', id: album.id, title: album.title }, id, detail, 'music.note', album.artwork, ui);
}

function artistRow(artist: ArtistSummary, id: string, ui: BrowsePresentation): Row {
  return { ...routeRow({ type: 'artist', id: artist.id, title: artist.name }, id, 'Artist', 'person.crop.circle', artist.image, ui), round: true };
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
): Row {
  const enabled = ui.canPlay(track);
  return {
    item: {
      id: `${prefix}:${track.id}:${start}`, title: track.title, icon: 'music.note',
      detail: enabled ? track.artistCredit : unavailableReason(track, ui.offline, ui.viewer),
      enabled, playing: track.id === ui.currentTrackId,
    },
    artwork: track.album?.artwork,
    action: { type: 'play', tracks: allTracks, options: { start, context }, loadTracks },
  };
}

function homeItemRow(item: HomeItem, idFor: (id: string) => string, ui: BrowsePresentation): Row {
  switch (item.kind) {
    case 'album': return albumRow(item.album, idFor(`album:${item.album.id}`), ui);
    case 'artist': return artistRow(item.artist, idFor(`artist:${item.artist.id}`), ui);
    case 'playlist': return playlistRow(item.playlist, idFor(`playlist:${item.playlist.id}`), ui);
    case 'liked': return routeRow({ type: 'liked', title: 'Liked Songs' }, idFor('liked'), 'Playlist', 'heart.fill', null, ui);
    case 'mix': return mixRow(item.mix, idFor(`mix:${item.mix.id}`), ui);
  }
}

/** Chips in Jump back in, as many as the phone's pills. */
const chipLimit = 8;

export function homePage(home: HomeResponse, ui: BrowsePresentation): BrowsePage {
  const maxSectionCount = Math.min(sectionLimit(ui.limits), itemLimit(ui.limits));
  const groups = home.sections.flatMap(section => {
    const idFor = (id: string) => `home:${section.id}:${id}`;
    const maxItems = Math.max(chipLimit, ui.limits.maximumImageRowItems, 4);
    let rows: Row[];
    switch (section.kind) {
      case 'items': rows = section.items.slice(0, maxItems).map(item => homeItemRow(item, idFor, ui)); break;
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
    const children = rows.slice(0, ui.limits.maximumImageRowItems);
    // A native image row has one enabled state for the whole row, and no playing marker.
    const canUseRail = children.length > 1 && children.every(child => child.item.enabled !== false && !child.item.playing)
      && children.some(child => child.artwork);
    return canUseRail
      ? { rows: [{ item: { id: `rail:${id}`, title }, children }] }
      : { title, rows: rows.slice(0, rowsPerSection) };
  });
  return page(homeTab, sections, ui, { title: 'No music yet' });
}

export function libraryPage(items: readonly LibraryItem[], ui: BrowsePresentation, paging: Paging): BrowsePage {
  const rows = pagedWindow(items, ui, paging, [], (item): Row => {
    switch (item.kind) {
      case 'liked': return routeRow({ type: 'liked', title: 'Liked Songs' }, 'liked', 'Playlist', 'heart.fill', null, ui);
      case 'album': return albumRow(item.album, `album:${item.album.id}`, ui);
      case 'artist': return artistRow(item.artist, `artist:${item.artist.id}`, ui);
      case 'playlist': return playlistRow(item.playlist, `playlist:${item.playlist.id}`, ui);
      case 'mix': return mixRow(item.mix, `mix:${item.mix.id}`, ui);
    }
  });
  return page(libraryTab, [{ rows }], ui, { title: 'Your library is empty' });
}

export type DownloadCollection = { route: Exclude<BrowseRoute, { type: 'mix' }>; detail: string; artwork?: Artwork };
const downloadIcon: Record<DownloadCollection['route']['type'], string> = {
  album: 'music.note', playlist: 'music.note.list', artist: 'person.crop.circle', liked: 'heart.fill', 'downloaded-songs': 'music.note',
};

export function downloadsPage(collections: readonly DownloadCollection[], ui: BrowsePresentation, paging: Paging): BrowsePage {
  const rows = pagedWindow(collections, ui, paging, [], ({ route, detail, artwork }) =>
    routeRow(route, routeHeader(route).id, detail, downloadIcon[route.type], artwork, ui));
  return page(downloadsTab, [{ rows }], ui, { title: 'No downloads yet' });
}

export function songsPage(
  route: BrowseRoute,
  tracks: readonly TrackSummary[],
  context: PlaybackContext,
  ui: BrowsePresentation,
  paging: Paging,
  { loadTracks, subtitle, artwork }: { loadTracks?: PlayAction['loadTracks']; subtitle?: string; artwork?: Artwork | null } = {},
): BrowsePage {
  const controls = ui.limits.maximumItems >= 5 && tracks.some(ui.canPlay) ? [
    { item: { id: 'play', title: 'Play', icon: 'play.fill' }, action: { type: 'play', tracks, options: { shuffle: false, context }, loadTracks } },
    { item: { id: 'shuffle', title: 'Shuffle', icon: 'shuffle' }, action: { type: 'play', tracks, options: { shuffle: true, context }, loadTracks } },
  ] satisfies Row[] : [];
  const header = routeHeader(route);
  const rows = pagedWindow(tracks, ui, paging, controls, (track, index) => trackRow('song', track, index, tracks, context, ui, loadTracks));
  const result = page(header, [{ rows }], ui, { title: 'No songs yet' });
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

export function artistPage(
  route: Extract<BrowseRoute, { type: 'artist' }>,
  artist: { id: string; name: string; topTracks: readonly TrackSummary[]; albums: readonly AlbumSummary[] },
  ui: BrowsePresentation,
  paging: Paging,
): BrowsePage {
  const context: PlaybackContext = { type: 'artist', id: artist.id, title: artist.name };
  const combined = !artist.albums.length || sectionLimit(ui.limits) < 2 || itemLimit(ui.limits) < 6;
  if (combined) {
    type CombinedItem = { kind: 'track'; track: TrackSummary; index: number } | { kind: 'album'; album: AlbumSummary };
    const merged: CombinedItem[] = [
      ...artist.topTracks.map((track, index): CombinedItem => ({ kind: 'track', track, index })),
      ...artist.albums.map((album): CombinedItem => ({ kind: 'album', album })),
    ];
    const rows = pagedWindow(merged, ui, paging, [], entry =>
      entry.kind === 'track'
        ? trackRow('top', entry.track, entry.index, artist.topTracks, context, ui)
        : albumRow(entry.album, `album:${entry.album.id}`, ui, releaseSubtitle(entry.album)),
    );
    return page({ ...routeHeader(route), title: artist.name }, [{ rows }], ui, { title: 'No songs or releases yet' });
  }
  // Leave room for a release as well as top songs on smaller displays.
  const previewCount = Math.max(1, Math.min(5, itemLimit(ui.limits) - (artist.albums.length ? 3 : 0)));
  const preview = artist.topTracks.slice(0, previewCount).map((track, index) => trackRow('top', track, index, artist.topTracks, context, ui));
  const releaseRows = pagedWindow(artist.albums, ui, paging, preview, album => albumRow(album, `album:${album.id}`, ui, releaseSubtitle(album)))
    .slice(preview.length);
  return page(
    { ...routeHeader(route), title: artist.name },
    [
      { title: ui.offline ? 'Songs' : 'Top Songs', rows: preview },
      { title: 'Releases', rows: releaseRows },
    ],
    ui,
    { title: 'No songs or releases yet' },
  );
}

export function queuePage({
  entries, current, tracks, presentation: ui, offset, onPage,
}: {
  entries: readonly QueueEntry[];
  current: QueueEntry | null;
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
      item: { id: entry.id, title: track?.title ?? pending.title, detail: detail || pending.detail, icon: 'music.note',
        playing, enabled: !playing && !unavailable && Boolean(track) },
      artwork: track?.album?.artwork,
      action: track && { type: 'queue', entryId: entry.id, track },
    };
  };
  const upcoming = entries.filter(entry => entry.id !== current?.id);
  const now = current && (itemLimit(ui.limits) >= 4 || upcoming.length === 0) ? [row(current, true)] : [];
  const rows = pagedWindow(upcoming, ui, { offset, onPage }, now, entry => row(entry, false));
  const visible = now.length ? rows.slice(1) : rows;
  const twoSections = now.length > 0 && sectionLimit(ui.limits) > 1;
  return page(queueHeader, twoSections ? [{ title: 'Now Playing', rows: now }, { title: 'Up Next', rows: visible }] : [{ rows: [...now, ...visible] }],
    ui, { title: 'Nothing queued' });
}
