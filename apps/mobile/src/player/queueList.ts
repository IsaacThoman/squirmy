import { MANUAL_QUEUE_TITLE, nextFromTitle, previousFromTitle, queueBehind, type Viewer } from '@squirmy/client-core';
import type { Artwork, PlaybackContext, QueueEntry, TrackSummary } from '@squirmy/contracts';
import type { ListCover, ListHeart, ListItem, ListSection, ListSnapshot } from '../../modules/lists';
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

const prefixes: Record<QueuePart, string> = { history: 'h:', previous: 'p:', manual: 'm:', upNext: 'q:', autoplay: 'a:' };
const lists: Record<Exclude<QueuePart, 'history' | 'previous'>, QueueList> = { manual: 'manual', upNext: 'context', autoplay: 'autoplay' };
const entriesOf = (queue: QueueListInput['queue'], part: QueuePart) => {
  if (part === 'history') return queueBehind(queue.history, queue.playedInCycle ?? []).history;
  if (part === 'previous') return queueBehind(queue.history, queue.playedInCycle ?? []).previous;
  return part === 'manual' ? queue.manual : part === 'upNext' ? queue.queue : queue.autoplayQueue;
};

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
 * The queue as a native list, laid out and scrolled as Apple Music's queue: the history and
 * Previous from above, out of view, then the song playing (where the list rests), the row of
 * toggles, Next in queue and Next from (each while it has songs) and the Autoplay suggestions. The
 * heading of the part in view pins to the top, under the toggles once the song playing has
 * scrolled away; Next in queue's and Next from's fade as the next heading pushes them off.
 * Each list reorders within itself.
 */
export function queueListSnapshot(input: QueueListInput): { snapshot: ListSnapshot; items: Record<string, ListItem> } {
  const { queue, modes, nowPlaying } = input;
  const behind = queueBehind(queue.history, queue.playedInCycle ?? []);
  const items: Record<string, ListItem> = {};
  const sections: ListSection[] = [];
  const ids = (part: QueuePart, entries: readonly QueueEntry[]) => entries.map((entry, index) => {
    const id = queueItemId(part, entry.id);
    const position = part === 'history' || part === 'previous' ? undefined : { index, total: entries.length, list: lists[part] };
    items[id] = queueItem(input, entry, input.track(entry, part, index), position);
    return id;
  });

  if (behind.history.length) {
    items[queueIds.history] = { kind: 'heading', title: 'History', action: { id: 'clear', label: 'Clear' } };
    sections.push({
      id: 'history', kind: 'queue', header: queueIds.history, headerKind: 'heading', items: ids('history', behind.history),
      inset: queueInset, clip: true, pin: { limit: 'section' },
    });
  }
  if (behind.previous.length) {
    items[queueIds.previous] = { kind: 'heading', title: previousFromTitle(modes.context) };
    sections.push({
      id: 'previous', kind: 'queue', header: queueIds.previous, headerKind: 'heading', items: ids('previous', behind.previous),
      inset: queueInset, clip: true, pin: { limit: 'section' },
    });
  }
  if (nowPlaying) {
    items[queueIds.now] = nowPlaying;
    sections.push({ id: 'now', kind: 'nowPlaying', items: [queueIds.now], inset: 0 });
  }
  items[queueIds.toggles] = {
    kind: 'toggles',
    toggles: [
      { id: 'shuffle', symbol: 'shuffle', label: 'Shuffle', active: modes.shuffle },
      { id: 'repeat', symbol: modes.repeat === 'one' ? 'repeat.1' : 'repeat', label: `Repeat ${modes.repeat}`, active: modes.repeat !== 'off' },
      { id: 'autoplay', symbol: 'infinity', label: 'Autoplay', active: modes.autoplay },
    ],
  };
  sections.push({ id: 'controls', kind: 'queue', header: queueIds.toggles, headerKind: 'toggles', items: [], inset: queueInset, pin: { limit: 'none' } });

  if (queue.manual.length) {
    // As on the web, the songs queued by hand clear at once, with Undo on the player.
    items[queueIds.manual] = {
      kind: 'heading', title: MANUAL_QUEUE_TITLE, detail: songCount(queue.manual.length), action: { id: 'clear', label: 'Clear', spoken: 'Clear queue' },
    };
    sections.push({
      id: 'manual', kind: 'queue', header: queueIds.manual, headerKind: 'heading', items: ids('manual', queue.manual),
      inset: queueInset, reorder: queue.manual.length > 1, clip: true, pin: { below: queueIds.toggles, limit: 'section', fades: true },
    });
  }

  // Next from only while the context has songs left: a heading over nothing reads as songs to come.
  if (queue.queue.length) {
    items[queueIds.upNext] = { kind: 'heading', title: nextFromTitle(modes.context), detail: songCount(queue.queue.length) };
    sections.push({
      id: 'upNext', kind: 'queue', header: queueIds.upNext, headerKind: 'heading', items: ids('upNext', queue.queue),
      inset: queueInset, reorder: queue.queue.length > 1, clip: true, pin: { below: queueIds.toggles, limit: 'section', fades: true },
    });
  }

  const suggestions = modes.autoplay ? queue.autoplayQueue : [];
  items[queueIds.autoplay] = {
    kind: 'heading', title: 'Autoplay', symbol: 'infinity', ...modes.autoplay ? {} : { symbolTone: 'quiet' as const },
    detail: modes.autoplay ? 'Similar music will keep playing' : 'Turn on Autoplay to keep listening',
  };
  sections.push({
    id: 'autoplay', kind: 'queue', header: queueIds.autoplay, headerKind: 'heading', items: ids('autoplay', suggestions),
    inset: queueInset, reorder: suggestions.length > 1, clip: true, pin: { below: queueIds.toggles, limit: 'none' },
  });

  return {
    snapshot: { sections, home: nowPlaying ? queueIds.now : queueIds.toggles, snapsToHome: behind.history.length > 0 || behind.previous.length > 0, bottomPadding: 8 },
    items,
  };
}

/**
 * A queue row: the song, its heart, and its menu (a press and hold). A queued row (not the
 * history) swipes away. A failed entry
 * is gray and will be skipped, as is one that is not on the phone while offline. Without its
 * summary a row says why it is empty; a queued one can still be moved or taken out of the queue.
 */
function queueItem(input: QueueListInput, entry: QueueEntry, track: TrackSummary | undefined, position: QueuePosition | undefined): ListItem {
  const row = queueRow(entry, track, { playable: track ? input.canPlay(track) : false, offline: input.offline, viewer: input.viewer });
  const failed = row.unavailable;
  const pending = track ? null : pendingQueueRow(input.offline);
  const title = track?.title ?? '';
  const addedBy = input.addedBy(entry);
  const detail = [pending?.detail || row.detail, addedBy && `Added by ${addedBy}`].filter(Boolean).join(' · ');
  const artwork = track?.album?.artwork;
  const cover = artwork ? input.cover(artwork) : undefined;
  return {
    kind: 'queue',
    title: pending?.title ?? title,
    ...detail ? { detail } : {},
    ...pending ? { titleTone: 'pending' as const } : failed ? { titleTone: 'faded' as const } : {},
    ...failed ? { detailTone: 'faded' as const, faded: true } : {},
    ...cover ? { cover } : {},
    label: [pending?.title ?? title, detail].filter(Boolean).join(', '),
    ...track || position ? { menu: true, menuLabel: `More options for ${title || 'this song'}` } : {},
    ...track && input.heart ? { heart: input.heart(track) } : {},
    ...position ? { removable: true, actions: queuePlacementEntries(position).map(({ id, title: name }) => ({ id, title: name })) } : {},
  };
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
