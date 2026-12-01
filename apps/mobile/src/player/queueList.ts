import { contextLabel, upNextDetail, upNextTitle, type Viewer } from '@squirmy/client-core';
import type { Artwork, PlaybackContext, QueueEntry, TrackSummary } from '@squirmy/contracts';
import type { ListCover, ListItem, ListSection, ListSnapshot } from '../../modules/lists';
import { pendingQueueRow, queuePlacementEntries, queueRow, type QueuePosition } from './session';

/** Where the rows and headings stand in from the edges of the queue, as Apple Music's do. */
export const queueInset = 24;

/** The ids of the queue's headings and of the song playing in the native list. */
export const queueIds = {
  now: 'now',
  toggles: 'toggles',
  history: 'heading:history',
  upNext: 'heading:upNext',
  autoplay: 'heading:autoplay',
} as const;

/** Which part of the queue a row is in; its list id is the part's letter and the entry's id. */
export type QueuePart = 'history' | 'upNext' | 'autoplay';

const prefixes: Record<QueuePart, string> = { history: 'h:', upNext: 'q:', autoplay: 'a:' };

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
  queue: { history: readonly QueueEntry[]; queue: readonly QueueEntry[]; autoplayQueue: readonly QueueEntry[] };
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
};

/** Where an entry of Up next or the suggestions sits, for its menu and VoiceOver's actions. */
export function queuePosition(input: Pick<QueueListInput, 'queue'>, part: QueuePart, entryId: string): QueuePosition | undefined {
  if (part === 'history') return undefined;
  const entries = part === 'upNext' ? input.queue.queue : input.queue.autoplayQueue;
  const index = entries.findIndex(entry => entry.id === entryId);
  return index < 0 ? undefined : { index, total: entries.length, autoplay: part === 'autoplay' };
}

/**
 * The queue as a native list, laid out and scrolled as Apple Music's queue: the history above,
 * out of view, then the song playing (where the list rests), the row of toggles, Up next ("Continue
 * Playing") and the Autoplay suggestions. The heading of the part in view pins to the top, under
 * the toggles once the song playing has scrolled away; Up next's fades as Autoplay's pushes it
 * off. Up next and the suggestions reorder within themselves.
 */
export function queueListSnapshot(input: QueueListInput): { snapshot: ListSnapshot; items: Record<string, ListItem> } {
  const { queue, modes, nowPlaying } = input;
  const items: Record<string, ListItem> = {};
  const sections: ListSection[] = [];
  const context = contextLabel(modes.context);
  const ids = (part: QueuePart, entries: readonly QueueEntry[]) => entries.map((entry, index) => {
    const id = queueItemId(part, entry.id);
    items[id] = queueItem(input, entry, input.track(entry, part, index), part === 'history' ? undefined : { index, total: entries.length, autoplay: part === 'autoplay' });
    return id;
  });

  if (queue.history.length) {
    items[queueIds.history] = { kind: 'heading', title: 'History', action: { id: 'clear', label: 'Clear' } };
    sections.push({
      id: 'history', kind: 'queue', header: queueIds.history, headerKind: 'heading', items: ids('history', queue.history),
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

  // As on the web, the queue clears at once: what was in it is still in the album or list it came from.
  items[queueIds.upNext] = {
    kind: 'heading',
    title: upNextTitle(context, queue.queue),
    detail: upNextDetail(context, queue.queue) ?? 'Songs you queue appear here.',
    ...queue.queue.length ? { action: { id: 'clear', label: 'Clear', spoken: 'Clear queue' } } : {},
  };
  sections.push({
    id: 'upNext', kind: 'queue', header: queueIds.upNext, headerKind: 'heading', items: ids('upNext', queue.queue),
    inset: queueInset, reorder: queue.queue.length > 1, clip: true, pin: { below: queueIds.toggles, limit: 'section', fades: true },
  });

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
    snapshot: { sections, home: nowPlaying ? queueIds.now : queueIds.toggles, snapsToHome: queue.history.length > 0, bottomPadding: 8 },
    items,
  };
}

/**
 * A queue row: the song and its menu, which holds Save to library with the rest. A failed entry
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
    ...position ? { actions: queuePlacementEntries(position).map(({ id, title: name }) => ({ id, title: name })) } : {},
  };
}
