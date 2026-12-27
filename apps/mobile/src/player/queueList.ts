import { MANUAL_QUEUE_TITLE, nextFromTitle, previousFromTitle, queueBehind, type PlaybackNotice, type Viewer } from '@squirmy/client-core';
import type { Artwork, PlaybackContext, QueueEntry, QueueMoveList, TrackSummary } from '@squirmy/contracts';
import type { ListCover, ListHeart, ListItem, ListSection, ListSnapshot, ListSwipe } from '../../modules/lists';
import { songSwipes } from '../library/songListItems';
import { pendingQueueRow, queuePlacementEntries, queueRow, type QueueList, type QueuePosition } from './session';

/** Where the rows and headings stand in from the edges of the queue, as Apple Music's do. */
export const queueInset = 24;

/** The ids of the queue's headings and of the song playing in the native list. */
export const queueIds = {
  now: 'now',
  toggles: 'toggles',
  history: 'heading:history',
  previous: 'heading:previous',
  manual: 'heading:manual',
  upNext: 'heading:upNext',
  autoplay: 'heading:autoplay',
} as const;

/**
 * Which part of the queue a row is in: the history, Previous from (`previous`, what lies behind
 * the current song in this cycle), Next in queue (`manual`, the songs queued by hand), Next from
 * (`upNext`, the rest of the context) or the Autoplay suggestions. Its list id is the part's
 * letter and the entry's id.
 */
export type QueuePart = 'history' | 'previous' | 'manual' | 'upNext' | 'autoplay';

/** The parts of what plays next. Their rows move within and between them (`moveInQueue`'s lists). */
export type UpcomingPart = Extract<QueuePart, 'manual' | 'upNext' | 'autoplay'>;

/** The session's list each part of what plays next is. */
export const upcomingLists: Record<UpcomingPart, QueueMoveList> = { manual: 'manual', upNext: 'queue', autoplay: 'autoplayQueue' };

export const isUpcoming = (part: string): part is UpcomingPart => part === 'manual' || part === 'upNext' || part === 'autoplay';

/** The native list's name for the sections whose rows move between them. */
export const upcomingMoveGroup = 'upcoming';

const prefixes: Record<QueuePart, string> = { history: 'h:', previous: 'p:', manual: 'm:', upNext: 'q:', autoplay: 'a:' };
const lists: Record<Exclude<QueuePart, 'history' | 'previous'>, QueueList> = { manual: 'manual', upNext: 'context', autoplay: 'autoplay' };
const entriesOf = (queue: QueueListInput['queue'], part: QueuePart) => {
  if (part === 'history') return queueBehind(queue.history, queue.playedInCycle ?? []).history;
  if (part === 'previous') return queueBehind(queue.history, queue.playedInCycle ?? []).previous;
  return part === 'manual' ? queue.manual : part === 'upNext' ? queue.queue : queue.autoplayQueue;
};

/**
 * A queue row's swipe actions, drawn as the song lists' are. From the leading edge (to the right):
 * Add to queue, which puts the song at the end of Next in queue and leaves the row where it is,
 * or on a row of Next in queue, Move to end. From the trailing edge (to the left): Remove, from
 * what plays next or from the history.
 */
export const queueSwipes = {
  last: songSwipes.last,
  end: { ...songSwipes.last, id: 'end', title: 'Move to end' },
  remove: { id: 'remove', title: 'Remove from queue', icon: 'trash', destructive: true },
  removeHistory: { id: 'removeHistory', title: 'Remove from history', icon: 'trash', destructive: true },
} as const satisfies Record<string, ListSwipe>;

export type QueueSwipe = keyof typeof queueSwipes;

/** Clearing a queue's History leaves the listening record in Recently Played alone. */
export const queueHistoryPrompt = {
  label: 'Clear queue history',
  detail: 'This can’t be undone. Recently Played won’t change.',
};

export function autoplayHint(on: boolean): string {
  return on ? 'Similar music will keep playing' : 'Turn on Autoplay to keep listening';
}
/** How many songs a list of the queue holds, under its heading. */
const songCount = (count: number) => `${count.toLocaleString()} ${count === 1 ? 'song' : 'songs'}`;

export function queueItemId(part: QueuePart, entryId: string): string {
  return prefixes[part] + entryId;
}

/** The part and entry a row id names, or null for the song playing and the headings. */
export function queueItemEntry(id: string): { part: QueuePart; entryId: string } | null {
  for (const part of Object.keys(prefixes) as QueuePart[]) {
    if (id.startsWith(prefixes[part])) return { part, entryId: id.slice(prefixes[part].length) };
  }
  return null;
}

/** Rows either side of the visible range whose `ListItem` payloads are built and sent natively. */
export const queueRowsAhead = 75;

const queuePartOrder: readonly QueuePart[] = ['history', 'previous', 'manual', 'upNext', 'autoplay'];

/**
 * Returns a predicate saying whether `(part, index)` is within `ahead` rows of `ranges` across
 * the flattened queue (so windows seamlessly spill over section boundaries like `manual` → `upNext`).
 * Before `onVisibleRange` reports any queue part, windows `±ahead` rows around `home`.
 */
export function queueNear(
  counts: Readonly<Record<QueuePart, number>>,
  ranges: Readonly<Record<string, readonly [number, number]>> | null | undefined,
  ahead = queueRowsAhead,
): (part: QueuePart, index: number, count: number) => boolean {
  const offsets: Record<QueuePart, number> = {
    history: 0,
    previous: counts.history,
    manual: counts.history + counts.previous,
    upNext: counts.history + counts.previous + counts.manual,
    autoplay: counts.history + counts.previous + counts.manual + counts.upNext,
  };
  let minLinear = Infinity;
  let maxLinear = -Infinity;
  if (ranges) {
    for (const part of queuePartOrder) {
      const count = counts[part];
      const range = ranges[part];
      if (!range || count <= 0) continue;
      const base = offsets[part];
      const lo = base + Math.max(0, Math.min(count - 1, range[0]));
      const hi = base + Math.max(0, Math.min(count - 1, range[1]));
      if (lo < minLinear) minLinear = lo;
      if (hi > maxLinear) maxLinear = hi;
    }
  }
  if (minLinear > maxLinear) {
    const homeLinear = offsets.manual;
    minLinear = homeLinear;
    maxLinear = homeLinear;
  }
  const from = Math.max(0, minLinear - ahead);
  const to = maxLinear + ahead;
  return (part, index) => {
    const linear = offsets[part] + index;
    return linear >= from && linear <= to;
  };
}

function sameListCover(a: ListCover | undefined, b: ListCover | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.uri === b.uri && a.key === b.key && a.thumbhash === b.thumbhash;
}

function sameListHeart(a: ListHeart | undefined, b: ListHeart | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.icon === b.icon && a.label === b.label && a.selected === b.selected && a.tone === b.tone;
}

type CachedQueueRow = {
  entry: QueueEntry;
  part: QueuePart;
  track: TrackSummary | undefined;
  hasPosition: boolean;
  canUp: boolean;
  canDown: boolean;
  isNotLast: boolean;
  playable: boolean;
  offline: boolean;
  viewer: Viewer | null | undefined;
  addedBy: string | null;
  cover: ListCover | undefined;
  heart: ListHeart | undefined;
  item: ListItem;
};

/**
 * Reuses built queue `ListItem`s, headings, toggles, and per-part id arrays across renders so
 * hearting one track or advancing the queue avoids rebuilding and re-stringifying unchanged rows.
 */
export class QueueItemCache {
  private readonly rows = new Map<string, CachedQueueRow>();
  private readonly seen = new Set<string>();
  private readonly statics = new Map<string, { key: string; item: ListItem }>();
  private readonly partIds = new Map<QueuePart, { entries: readonly QueueEntry[]; ids: readonly string[] }>();

  begin(): void {
    this.seen.clear();
  }

  ids(part: QueuePart, entries: readonly QueueEntry[]): readonly string[] {
    const cached = this.partIds.get(part);
    if (cached && cached.entries === entries) return cached.ids;
    const prefix = prefixes[part];
    const next = new Array<string>(entries.length);
    for (let i = 0; i < entries.length; i++) next[i] = prefix + entries[i]!.id;
    this.partIds.set(part, { entries, ids: next });
    return next;
  }

  row(
    id: string,
    input: QueueListInput,
    entry: QueueEntry,
    part: QueuePart,
    track: TrackSummary | undefined,
    position: QueuePosition | undefined,
    across: { above?: boolean; below?: boolean },
  ): ListItem {
    this.seen.add(id);
    const hasPosition = position !== undefined;
    const canUp = hasPosition && (position.index > 0 || Boolean(across.above));
    const canDown = hasPosition && (position.index + 1 < position.total || Boolean(across.below));
    const isNotLast = hasPosition && position.index + 1 < position.total;
    const playable = track ? input.canPlay(track) : false;
    const addedBy = input.addedBy(entry);
    const artwork = track?.album?.artwork;
    const cover = artwork ? input.cover(artwork) : undefined;
    const heart = track && input.heart ? input.heart(track) : undefined;
    const known = this.rows.get(id);
    if (
      known
      && known.entry === entry
      && known.part === part
      && known.track === track
      && known.hasPosition === hasPosition
      && known.canUp === canUp
      && known.canDown === canDown
      && known.isNotLast === isNotLast
      && known.playable === playable
      && known.offline === input.offline
      && known.viewer === input.viewer
      && known.addedBy === addedBy
      && sameListCover(known.cover, cover)
      && sameListHeart(known.heart, heart)
    ) {
      return known.item;
    }
    const item = buildQueueItem(input, entry, part, track, position, across, playable, addedBy, cover, heart);
    this.rows.set(id, {
      entry, part, track, hasPosition, canUp, canDown, isNotLast, playable,
      offline: input.offline, viewer: input.viewer, addedBy, cover, heart, item,
    });
    return item;
  }

  staticItem(id: string, key: string, make: () => ListItem): ListItem {
    const known = this.statics.get(id);
    if (known && known.key === key) return known.item;
    const item = make();
    this.statics.set(id, { key, item });
    return item;
  }

  finish(): void {
    for (const id of this.rows.keys()) if (!this.seen.has(id)) this.rows.delete(id);
  }
}

export type QueueListInput = {
  queue: {
    history: readonly QueueEntry[];
    playedInCycle?: readonly QueueEntry[];
    manual: readonly QueueEntry[];
    queue: readonly QueueEntry[];
    autoplayQueue: readonly QueueEntry[];
  };
  modes: { shuffle: boolean; repeat: 'off' | 'all' | 'one'; autoplay: boolean; context: PlaybackContext | null | undefined };
  /** The song playing as a row of its own; null where the player shows it beside the queue (iPad's pane). */
  nowPlaying: Extract<ListItem, { kind: 'nowPlaying' }> | null;
  /** An entry's song, when its summary has loaded; `index` is its place in its part of the queue. */
  track: (entry: QueueEntry, part: QueuePart, index: number) => TrackSummary | undefined;
  canPlay: (track: TrackSummary) => boolean;
  offline: boolean;
  viewer: Viewer | null | undefined;
  /** Who added an entry, in a listening session. */
  addedBy: (entry: QueueEntry) => string | null;
  cover: (artwork: Artwork) => ListCover | undefined;
  /** A song's heart, as on a song row; none while its summary is loading. */
  heart?: (track: TrackSummary) => ListHeart;
  /** Optional window predicate: only rows where `near(part, index, count)` returns true populate `items`. */
  near?: (part: QueuePart, index: number, count: number) => boolean;
  /** Optional reusable cache preserving `ListItem` and id-array identity across renders. */
  cache?: QueueItemCache;
};

/** Where an entry of what plays next sits, for its menu and VoiceOver's actions. */
export function queuePosition(input: Pick<QueueListInput, 'queue'>, part: QueuePart, entryId: string): QueuePosition | undefined {
  if (part === 'history' || part === 'previous') return undefined;
  const entries = entriesOf(input.queue, part);
  const index = entries.findIndex(entry => entry.id === entryId);
  return index < 0 ? undefined : { index, total: entries.length, list: lists[part] };
}

/** The entries of a part of the queue. */
export function queuePartEntries(queue: QueueListInput['queue'], part: QueuePart): readonly QueueEntry[] {
  return entriesOf(queue, part);
}

/**
 * The parts of what plays next the queue shows, top to bottom: Next in queue and Next from while
 * they have songs, and the suggestions while Autoplay is on and has some. A row moves into any of
 * them.
 */
export function shownUpcomingParts(queue: QueueListInput['queue'], autoplay: boolean): UpcomingPart[] {
  return (['manual', 'upNext', 'autoplay'] as const).filter(part => (part !== 'autoplay' || autoplay) && entriesOf(queue, part).length > 0);
}

/**
 * Rows of what plays next show drag handles whenever there is somewhere to move a song,
 * including the only song of Next in queue when another list has songs.
 */
export function upcomingMoves(queue: QueueListInput['queue'], autoplay: boolean): boolean {
  return shownUpcomingParts(queue, autoplay).reduce((count, part) => count + entriesOf(queue, part).length, 0) > 1;
}

/** Whether a row's Move up and Move down can cross into the part shown above it and below it (`queueStep`). */
export function queueAcross(queue: QueueListInput['queue'], autoplay: boolean, part: QueuePart): { above: boolean; below: boolean } {
  const shown = shownUpcomingParts(queue, autoplay);
  const at = isUpcoming(part) ? shown.indexOf(part) : -1;
  return { above: at > 0, below: at >= 0 && at + 1 < shown.length };
}

/** Where a move puts an entry: a part of what plays next and its index there, for `moveInQueue`. */
export type QueueTarget = { part: UpcomingPart; index: number };

/**
 * Where Move up or Move down takes an entry: a place up or down its part, or from the first place
 * of a part into the end of the part shown above, and from the last into the start of the part
 * below. Null where there is nowhere to go.
 */
export function queueStep(queue: QueueListInput['queue'], autoplay: boolean, part: UpcomingPart, entryId: string, direction: 'up' | 'down'): QueueTarget | null {
  const entries = entriesOf(queue, part);
  const index = entries.findIndex(entry => entry.id === entryId);
  if (index < 0) return null;
  if (direction === 'up' && index > 0) return { part, index: index - 1 };
  if (direction === 'down' && index + 1 < entries.length) return { part, index: index + 1 };
  const shown = shownUpcomingParts(queue, autoplay);
  const at = shown.indexOf(part);
  const next = at < 0 ? undefined : shown[direction === 'up' ? at - 1 : at + 1];
  if (!next) return null;
  return { part: next, index: direction === 'up' ? entriesOf(queue, next).length : 0 };
}

/**
 * Where a row dragged into `toPart` after the entry `afterId` (null: first) goes, worked out
 * against the queue as it is now. Null when there is nothing to do: the entry has left its part,
 * its new neighbour has left `toPart` (the next snapshot puts the row back), or it is already there.
 */
export function queueDropTarget(
  queue: QueueListInput['queue'], entry: { part: QueuePart; entryId: string }, toPart: UpcomingPart, afterId: string | null,
): QueueTarget | null {
  if (!isUpcoming(entry.part) || !entriesOf(queue, entry.part).some(candidate => candidate.id === entry.entryId)) return null;
  const entries = entriesOf(queue, toPart);
  if (toPart === entry.part) {
    const index = queueMoveIndex(entries, entry.entryId, afterId);
    return index === null ? null : { part: toPart, index };
  }
  const index = afterId === null ? 0 : entries.findIndex(candidate => candidate.id === afterId) + 1;
  return afterId !== null && index === 0 ? null : { part: toPart, index };
}

/** The line with Undo on the player after a song moved into another part of what plays next. */
export function queueMoveNotice(part: UpcomingPart, context: PlaybackContext | null | undefined, title?: string): PlaybackNotice {
  const heading = part === 'manual' ? MANUAL_QUEUE_TITLE : part === 'upNext' ? nextFromTitle(context) : 'Autoplay';
  return { message: `Moved to ${heading}`, ...title ? { detail: title } : {} };
}

function acrossFromShown(shown: readonly UpcomingPart[], part: QueuePart): { above: boolean; below: boolean } {
  const at = isUpcoming(part) ? shown.indexOf(part) : -1;
  return { above: at > 0, below: at >= 0 && at + 1 < shown.length };
}

/**
 * The queue as a native list, laid out and scrolled as Apple Music's queue: the history and
 * Previous from above, out of view, then the song playing (where the list rests), the row of
 * toggles, Next in queue and Next from (each while it has songs) and the Autoplay suggestions. The
 * heading of the part in view pins to the top, under the toggles once the song playing has
 * scrolled away; Next in queue's and Next from's fade as the next heading pushes them off.
 * Every row of Next in queue, Next from and the suggestions has a handle (`upcomingMoves`), and
 * drags within its list or into another of the three.
 */
export function queueListSnapshot(input: QueueListInput): { snapshot: ListSnapshot; items: Record<string, ListItem> } {
  const { queue, modes, nowPlaying, near, cache } = input;
  const behind = queueBehind(queue.history, queue.playedInCycle ?? []);
  const items: Record<string, ListItem> = {};
  const sections: ListSection[] = [];
  cache?.begin();
  const shown = shownUpcomingParts(queue, modes.autoplay);
  const reorder = shown.reduce((count, part) => count + entriesOf(queue, part).length, 0) > 1;
  const staticItem = (id: string, key: string, make: () => ListItem): ListItem =>
    cache ? cache.staticItem(id, key, make) : make();

  const ids = (part: QueuePart, entries: readonly QueueEntry[]): readonly string[] => {
    const partIds = cache ? cache.ids(part, entries) : entries.map(entry => queueItemId(part, entry.id));
    // Hoisted out of the per-entry loop: `across` depends only on the part and which parts are non-empty.
    const across = acrossFromShown(shown, part);
    const isPast = part === 'history' || part === 'previous';
    const listKind = isPast ? undefined : lists[part];
    const total = entries.length;
    for (let index = 0; index < total; index++) {
      if (near && !near(part, index, total)) continue;
      const entry = entries[index]!;
      const id = partIds[index]!;
      const position = listKind ? { index, total, list: listKind } : undefined;
      const track = input.track(entry, part, index);
      items[id] = cache
        ? cache.row(id, input, entry, part, track, position, across)
        : queueItem(input, entry, part, track, position, across);
    }
    return partIds;
  };

  if (behind.history.length) {
    items[queueIds.history] = staticItem(queueIds.history, 'history', () => ({
      kind: 'heading', title: 'History', action: { id: 'clear', label: 'Clear', spoken: queueHistoryPrompt.label },
    }));
    sections.push({
      id: 'history', kind: 'queue', header: queueIds.history, headerKind: 'heading', items: ids('history', behind.history),
      inset: queueInset, clip: true, pin: { limit: 'section' },
    });
  }
  if (behind.previous.length) {
    const title = previousFromTitle(modes.context);
    items[queueIds.previous] = staticItem(queueIds.previous, title, () => ({ kind: 'heading', title }));
    sections.push({
      id: 'previous', kind: 'queue', header: queueIds.previous, headerKind: 'heading', items: ids('previous', behind.previous),
      inset: queueInset, clip: true, pin: { limit: 'section' },
    });
  }
  if (nowPlaying) {
    items[queueIds.now] = nowPlaying;
    sections.push({ id: 'now', kind: 'nowPlaying', items: [queueIds.now], inset: 0 });
  }
  items[queueIds.toggles] = staticItem(queueIds.toggles, `${modes.shuffle}|${modes.repeat}|${modes.autoplay}`, () => ({
    kind: 'toggles',
    toggles: [
      { id: 'shuffle', symbol: 'shuffle', label: 'Shuffle', active: modes.shuffle },
      { id: 'repeat', symbol: modes.repeat === 'one' ? 'repeat.1' : 'repeat', label: `Repeat ${modes.repeat}`, active: modes.repeat !== 'off' },
      { id: 'autoplay', symbol: 'infinity', label: 'Autoplay', active: modes.autoplay },
    ],
  }));
  sections.push({ id: 'controls', kind: 'queue', header: queueIds.toggles, headerKind: 'toggles', items: [], inset: queueInset, pin: { limit: 'none' } });

  if (queue.manual.length) {
    // As on the web, the songs queued by hand clear at once, with Undo on the player.
    const count = queue.manual.length;
    items[queueIds.manual] = staticItem(queueIds.manual, String(count), () => ({
      kind: 'heading', title: MANUAL_QUEUE_TITLE, detail: songCount(count),
      action: { id: 'clear', label: 'Clear', spoken: 'Clear queue' },
    }));
    sections.push({
      id: 'manual', kind: 'queue', header: queueIds.manual, headerKind: 'heading', items: ids('manual', queue.manual),
      inset: queueInset, reorder, moveGroup: upcomingMoveGroup, clip: true, pin: { below: queueIds.toggles, limit: 'section', fades: true },
    });
  }

  // Next from only while the context has songs left: a heading over nothing reads as songs to come.
  if (queue.queue.length) {
    const title = nextFromTitle(modes.context);
    const count = queue.queue.length;
    items[queueIds.upNext] = staticItem(queueIds.upNext, `${title}|${count}`, () => ({
      kind: 'heading', title, detail: songCount(count),
    }));
    sections.push({
      id: 'upNext', kind: 'queue', header: queueIds.upNext, headerKind: 'heading', items: ids('upNext', queue.queue),
      inset: queueInset, reorder, moveGroup: upcomingMoveGroup, clip: true, pin: { below: queueIds.toggles, limit: 'section', fades: true },
    });
  }

  const suggestions = modes.autoplay ? queue.autoplayQueue : [];
  items[queueIds.autoplay] = staticItem(queueIds.autoplay, String(modes.autoplay), () => ({
    kind: 'heading', title: 'Autoplay', symbol: 'infinity', ...modes.autoplay ? {} : { symbolTone: 'quiet' as const },
    detail: autoplayHint(modes.autoplay),
  }));
  sections.push({
    id: 'autoplay', kind: 'queue', header: queueIds.autoplay, headerKind: 'heading', items: ids('autoplay', suggestions),
    // Its rows take a song dragged in only while they show.
    inset: queueInset, reorder: reorder && suggestions.length > 0, moveGroup: upcomingMoveGroup, clip: true, pin: { below: queueIds.toggles, limit: 'none' },
  });

  cache?.finish();
  return {
    snapshot: {
      sections, home: nowPlaying ? queueIds.now : queueIds.toggles,
      snapsToHome: behind.history.length > 0 || behind.previous.length > 0, bottomPadding: 8,
      swipes: queueSwipes, fullSwipe: ['leading', 'trailing'],
    },
    items,
  };
}

/**
 * A queue row: the song, its heart, its menu (a press and hold) and its swipes (`queueRowSwipes`).
 * A failed entry is gray and will be skipped, as is one that is not on the phone while offline.
 * Without its summary a row says why it is empty; a queued one can still be moved or taken out
 * of the queue.
 */
function queueItem(
  input: QueueListInput, entry: QueueEntry, part: QueuePart, track: TrackSummary | undefined, position: QueuePosition | undefined,
  across: { above?: boolean; below?: boolean },
): ListItem {
  const playable = track ? input.canPlay(track) : false;
  const addedBy = input.addedBy(entry);
  const artwork = track?.album?.artwork;
  const cover = artwork ? input.cover(artwork) : undefined;
  const heart = track && input.heart ? input.heart(track) : undefined;
  return buildQueueItem(input, entry, part, track, position, across, playable, addedBy, cover, heart);
}

function buildQueueItem(
  input: QueueListInput, entry: QueueEntry, part: QueuePart, track: TrackSummary | undefined, position: QueuePosition | undefined,
  across: { above?: boolean; below?: boolean }, playable: boolean, addedBy: string | null, cover: ListCover | undefined, heart: ListHeart | undefined,
): ListItem {
  const row = queueRow(entry, track, { playable, offline: input.offline, viewer: input.viewer });
  const failed = row.unavailable;
  const pending = track ? null : pendingQueueRow(input.offline);
  const title = track?.title ?? '';
  const detail = [pending?.detail || row.detail, addedBy && `Added by ${addedBy}`].filter(Boolean).join(' · ');
  const swipes = queueRowSwipes(part, position, Boolean(track) && playable && !failed);
  const placements = position ? queuePlacementEntries(position, across) : [];
  return {
    kind: 'queue',
    title: pending?.title ?? title,
    ...detail ? { detail } : {},
    ...pending ? { titleTone: 'pending' as const } : failed ? { titleTone: 'faded' as const } : {},
    ...failed ? { detailTone: 'faded' as const, faded: true } : {},
    ...cover ? { cover } : {},
    label: [pending?.title ?? title, detail].filter(Boolean).join(', '),
    ...track || placements.length ? { menu: true, menuLabel: `More options for ${title || 'this song'}` } : {},
    ...heart ? { heart } : {},
    ...placements.length ? { actions: placements.map(({ id, title: name }) => ({ id, title: name })) } : {},
    ...swipes.leading.length ? { leading: swipes.leading } : {},
    ...swipes.trailing.length ? { trailing: swipes.trailing } : {},
  };
}

/**
 * A queue row's swipes (`queueSwipes`). To the right, a song that plays joins the end of Next in
 * queue and stays where it is (History, Previous from, Next from, Autoplay); one already in Next
 * in queue moves to its end instead, unless it is there. To the left, any row leaves the queue,
 * or the history.
 */
export function queueRowSwipes(
  part: QueuePart, position: QueuePosition | undefined, queueable: boolean,
): { leading: QueueSwipe[]; trailing: QueueSwipe[] } {
  const leading: QueueSwipe[] = part === 'manual'
    ? position && position.index + 1 < position.total ? ['end'] : []
    : queueable ? ['last'] : [];
  const trailing: QueueSwipe[] = [part === 'history' || part === 'previous' ? 'removeHistory' : 'remove'];
  return { leading, trailing };
}

/**
 * Where a dragged entry goes in its list, given the entry it now follows (null: first): the
 * index for `moveInQueue`, worked out against the list as it is now. Null when there is nothing
 * to do: the entry or its neighbour has left the list (the next snapshot puts the row back), or
 * the entry is already there.
 */
export function queueMoveIndex(entries: readonly Pick<QueueEntry, 'id'>[], entryId: string, afterId: string | null): number | null {
  const from = entries.findIndex(entry => entry.id === entryId);
  if (from < 0) return null;
  const others = entries.filter(entry => entry.id !== entryId);
  const index = afterId === null ? 0 : others.findIndex(entry => entry.id === afterId) + 1;
  if (afterId !== null && index === 0) return null;
  return index === from ? null : index;
}
