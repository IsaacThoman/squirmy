import { MANUAL_QUEUE_TITLE, nextFromTitle, previousFromTitle, queueBehind, type PlaybackNotice, type Viewer } from '@squirmy/client-core';
import type { Artwork, JamInfo, PlaybackContext, QueueEntry, QueueMoveList, TrackSummary } from '@squirmy/contracts';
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

/**
 * What the listener may change of the queue. In someone else's jam the host decides: a member
 * adds songs only while everyone may, takes out only what they added, and moves nothing (the
 * server refuses the rest, `jamCommand`). Anyone else changes all of it.
 */
export type QueueEdits = {
  /** Whether the listener controls playback, mode toggles, clearing history/queue, and playing rows. */
  control: boolean;
  enqueue: boolean;
  move: boolean;
  remove: (entry: Pick<QueueEntry, 'addedBy'>, part: QueuePart) => boolean;
};

export function queueEdits(jam: Pick<JamInfo, 'role' | 'queuePolicy'> | null | undefined, userId: string | null | undefined): QueueEdits {
  if (jam?.role !== 'member') return { control: true, enqueue: true, move: true, remove: () => true };
  const everyone = jam.queuePolicy === 'everyone';
  return {
    control: false,
    enqueue: everyone,
    move: false,
    remove: (entry, part) => everyone && part === 'manual' && Boolean(userId) && entry.addedBy === userId,
  };
}

/** Clearing a queue's History leaves the listening record in Recently Played alone. */
export const queueHistoryPrompt = {
  label: 'Clear queue history',
  detail: 'This can’t be undone. Recently Played won’t change.',
};

/** Only the host has the mode toggles, even when everyone can add songs. */
export function autoplayHint(on: boolean, control: boolean): string {
  if (on) return 'Similar music will keep playing';
  return control ? 'Turn on Autoplay to keep listening' : 'Only the host can turn on Autoplay';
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
  /** What the listener may change (`queueEdits`); everything when left out. */
  edits?: QueueEdits;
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
 * Whether rows of what plays next can be dragged: the listener may move them (`queueEdits`) and
 * there is somewhere to move one to, another song up next in any part. Every such row then shows
 * a handle, the only song of Next in queue too.
 */
export function upcomingMoves(queue: QueueListInput['queue'], autoplay: boolean, edits: Pick<QueueEdits, 'move'>): boolean {
  if (!edits.move) return false;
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
  const { queue, modes, nowPlaying } = input;
  const behind = queueBehind(queue.history, queue.playedInCycle ?? []);
  const items: Record<string, ListItem> = {};
  const sections: ListSection[] = [];
  const ids = (part: QueuePart, entries: readonly QueueEntry[]) => entries.map((entry, index) => {
    const id = queueItemId(part, entry.id);
    const position = part === 'history' || part === 'previous' ? undefined : { index, total: entries.length, list: lists[part] };
    // Move up and Move down cross into the part shown above or below.
    items[id] = queueItem(input, entry, part, input.track(entry, part, index), position, queueAcross(queue, modes.autoplay, part));
    return id;
  });
  const edits = input.edits ?? queueEdits(null, null);
  const reorder = upcomingMoves(queue, modes.autoplay, edits);
  const belowToggles = edits.control ? { below: queueIds.toggles } : {};

  if (behind.history.length) {
    items[queueIds.history] = { kind: 'heading', title: 'History', ...edits.control ? { action: { id: 'clear', label: 'Clear', spoken: queueHistoryPrompt.label } } : {} };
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
  if (edits.control) {
    items[queueIds.toggles] = {
      kind: 'toggles',
      toggles: [
        { id: 'shuffle', symbol: 'shuffle', label: 'Shuffle', active: modes.shuffle },
        { id: 'repeat', symbol: modes.repeat === 'one' ? 'repeat.1' : 'repeat', label: `Repeat ${modes.repeat}`, active: modes.repeat !== 'off' },
        { id: 'autoplay', symbol: 'infinity', label: 'Autoplay', active: modes.autoplay },
      ],
    };
    sections.push({ id: 'controls', kind: 'queue', header: queueIds.toggles, headerKind: 'toggles', items: [], inset: queueInset, pin: { limit: 'none' } });
  }

  if (queue.manual.length) {
    // As on the web, the songs queued by hand clear at once, with Undo on the player.
    items[queueIds.manual] = {
      kind: 'heading', title: MANUAL_QUEUE_TITLE, detail: songCount(queue.manual.length),
      ...edits.control ? { action: { id: 'clear', label: 'Clear', spoken: 'Clear queue' } } : {},
    };
    sections.push({
      id: 'manual', kind: 'queue', header: queueIds.manual, headerKind: 'heading', items: ids('manual', queue.manual),
      inset: queueInset, reorder, moveGroup: upcomingMoveGroup, clip: true, pin: { ...belowToggles, limit: 'section', fades: true },
    });
  }

  // Next from only while the context has songs left: a heading over nothing reads as songs to come.
  if (queue.queue.length) {
    items[queueIds.upNext] = { kind: 'heading', title: nextFromTitle(modes.context), detail: songCount(queue.queue.length) };
    sections.push({
      id: 'upNext', kind: 'queue', header: queueIds.upNext, headerKind: 'heading', items: ids('upNext', queue.queue),
      inset: queueInset, reorder, moveGroup: upcomingMoveGroup, clip: true, pin: { ...belowToggles, limit: 'section', fades: true },
    });
  }

  const suggestions = modes.autoplay ? queue.autoplayQueue : [];
  items[queueIds.autoplay] = {
    kind: 'heading', title: 'Autoplay', symbol: 'infinity', ...modes.autoplay ? {} : { symbolTone: 'quiet' as const },
    detail: autoplayHint(modes.autoplay, edits.control),
  };
  sections.push({
    id: 'autoplay', kind: 'queue', header: queueIds.autoplay, headerKind: 'heading', items: ids('autoplay', suggestions),
    // Its rows take a song dragged in only while they show.
    inset: queueInset, reorder: reorder && suggestions.length > 0, moveGroup: upcomingMoveGroup, clip: true, pin: { ...belowToggles, limit: 'none' },
  });

  const firstUpNext = queue.manual.length ? queueIds.manual : queue.queue.length ? queueIds.upNext : queueIds.autoplay;
  return {
    snapshot: {
      sections, home: nowPlaying ? queueIds.now : edits.control ? queueIds.toggles : firstUpNext,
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
  const row = queueRow(entry, track, { playable, offline: input.offline, viewer: input.viewer });
  const failed = row.unavailable;
  const pending = track ? null : pendingQueueRow(input.offline);
  const title = track?.title ?? '';
  const addedBy = input.addedBy(entry);
  const detail = [pending?.detail || row.detail, addedBy && `Added by ${addedBy}`].filter(Boolean).join(' · ');
  const artwork = track?.album?.artwork;
  const cover = artwork ? input.cover(artwork) : undefined;
  const edits = input.edits ?? queueEdits(null, null);
  const swipes = queueRowSwipes(entry, part, position, { queueable: Boolean(track) && playable && !failed, edits });
  const placements = position ? queuePlacementEntries(position, across).filter(({ id }) => id === 'queue:remove' ? swipes.trailing.length > 0 : edits.move) : [];
  return {
    kind: 'queue',
    title: pending?.title ?? title,
    ...detail ? { detail } : {},
    ...pending ? { titleTone: 'pending' as const } : failed ? { titleTone: 'faded' as const } : {},
    ...failed ? { detailTone: 'faded' as const, faded: true } : {},
    ...cover ? { cover } : {},
    label: [pending?.title ?? title, detail].filter(Boolean).join(', '),
    ...track || placements.length ? { menu: true, menuLabel: `More options for ${title || 'this song'}` } : {},
    ...track && input.heart ? { heart: input.heart(track) } : {},
    ...placements.length ? { actions: placements.map(({ id, title: name }) => ({ id, title: name })) } : {},
    ...swipes.leading.length ? { leading: swipes.leading } : {},
    ...swipes.trailing.length ? { trailing: swipes.trailing } : {},
  };
}

/**
 * A queue row's swipes (`queueSwipes`). To the right, a song that plays joins the end of Next in
 * queue and stays where it is (History, Previous from, Next from, Autoplay); one already in Next
 * in queue moves to its end instead, unless it is there. To the left, any row leaves the queue,
 * or the history. Each only where the listener may (`queueEdits`).
 */
export function queueRowSwipes(
  entry: Pick<QueueEntry, 'addedBy'>, part: QueuePart, position: QueuePosition | undefined,
  { queueable, edits }: { queueable: boolean; edits: QueueEdits },
): { leading: QueueSwipe[]; trailing: QueueSwipe[] } {
  const leading: QueueSwipe[] = part === 'manual'
    ? edits.move && position && position.index + 1 < position.total ? ['end'] : []
    : queueable && edits.enqueue ? ['last'] : [];
  const trailing: QueueSwipe[] = edits.remove(entry, part) ? [part === 'history' || part === 'previous' ? 'removeHistory' : 'remove'] : [];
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
