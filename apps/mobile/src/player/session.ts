import { blockedLabel, followsJam, isOtherContext, isTrackBlocked, TRACK_BLOCKED_LABEL, type AwayDevice, deviceLabel, idleHint, listedDevices, reconnectingText, type SessionClientSnapshot, startsPreparing, UNAVAILABLE_LABEL, type Viewer } from '@squirmy/client-core';
import type {
  DeviceInfo, PlaybackContext, PlaybackQuery, QueueEntry, QueueSeed, RepeatMode, SessionQueue, SessionState, StreamQuality, TrackSummary,
  UserSettings,
} from '@squirmy/contracts';
import { unavailableReason } from '../downloads/model';
import type { AudioRoute } from './audioRoute';

/** The SF Symbol for a kind of device. */
export function deviceIcon(kind: DeviceInfo['kind']): string {
  switch (kind) {
    case 'ios':
    case 'android': return 'iphone';
    case 'ipad': return 'ipad';
    case 'tv': return 'appletv.fill';
    case 'web':
    case 'desktop': return 'laptopcomputer';
    case 'watch': return 'applewatch';
    case 'speaker':
    case 'other': return 'hifispeaker.fill';
  }
}

export type DeviceRow = {
  id: string;
  name: string;
  subtitle: string;
  icon: string;
  /** The session's audio is on this device, playing or paused. */
  active: boolean;
  canPlay: boolean;
  isThisDevice: boolean;
  /** "Reconnecting to …" while this is the active device and it went away (the client's `away`); else null. */
  reconnecting: string | null;
};

/**
 * The devices sheet: this device first, then the user's other live devices that can play,
 * one row per browser rather than per tab (client-core `listedDevices`). The server lists a
 * device only while it is live, so this one is added when the list has not caught up with
 * it yet (or the app is offline).
 *
 * The active device can be missing from the list: it went away and the session waits for
 * it (`away`, from the session client). It keeps a row so the output still names it, but
 * one that says it is reconnecting and cannot be picked.
 */
export function deviceRows(
  devices: readonly DeviceInfo[], thisDevice: DeviceInfo,
  { activeDeviceId, playing, away = null, onTv = false, route = null }: Pick<SessionState, 'activeDeviceId' | 'playing'> & {
    away?: AwayDevice | null;
    onTv?: boolean;
    /** Where this device's own sound goes (AirPods, a car), when not its speaker: its row takes the output's icon. */
    route?: Pick<AudioRoute, 'icon' | 'name'> | null;
  }, now = Date.now(),
): DeviceRow[] {
  const listed = listedDevices(devices, thisDevice.id).filter(device => !device.detached);
  const others = listed.filter(device => device.id !== thisDevice.id && device.canPlay);
  const known = activeDeviceId === null || activeDeviceId === thisDevice.id || others.some(device => device.id === activeDeviceId);
  const waiting = !known && away?.id === activeDeviceId ? away : null;
  // The session can also name a player before the device list has caught up with it (it just
  // connected). Without a row of its own the output would fall back to this device, and the
  // sheet would say "Playing on This iPhone" while the phone is silent.
  if (!known) others.push({ ...(waiting?.device ?? { name: 'Another device', kind: 'other' as const, isCurrent: false, lastSeenAt: now }), id: activeDeviceId, canPlay: !waiting, isActive: true });
  const thisName = `This ${onTv ? 'Apple TV' : thisDevice.kind === 'ios' ? 'iPhone' : thisDevice.kind === 'ipad' ? 'iPad' : 'phone'}`;
  return [thisDevice, ...others].map(device => {
    const active = device.id === activeDeviceId;
    const isThisDevice = device.id === thisDevice.id;
    const label = deviceLabel(device, listed, thisDevice.id, thisName, now);
    const reconnecting = waiting && device.id === waiting.id ? reconnectingText(waiting.device ? label : null) : null;
    return {
      id: device.id,
      name: reconnecting && !waiting?.device ? 'Playing device' : label.name,
      // The active device keeps the session while paused, so its row says which it is, as the web app's device menu does.
      subtitle: reconnecting ? 'Reconnecting…' : [
        active ? playing ? 'Playing' : 'Paused' : isThisDevice ? 'This device' : kindName(device.kind),
        ...isThisDevice ? [route?.name] : [active ? null : idleHint(device.lastSeenAt, now), active ? null : label.hint],
      ].filter(Boolean).join(' · '),
      icon: isThisDevice ? route?.icon ?? (onTv ? 'appletv.fill' : deviceIcon(device.kind)) : deviceIcon(device.kind),
      active,
      canPlay: device.canPlay,
      isThisDevice,
      reconnecting,
    };
  });
}

/** "Playing on …" (or `verb` on …) for the output device, or "Reconnecting to …" while the session waits for it. */
export function whereItPlays(output: Pick<DeviceRow, 'name' | 'reconnecting'>, verb: 'Playing' | 'Paused' = 'Playing'): string {
  return output.reconnecting ?? `${verb} on ${output.name}`;
}

function kindName(kind: DeviceInfo['kind']): string {
  switch (kind) {
    case 'ios': return 'iPhone';
    case 'ipad': return 'iPad';
    case 'android': return 'Android';
    case 'tv': return 'Apple TV';
    case 'web': return 'Web browser';
    case 'desktop': return 'Computer';
    case 'speaker': return 'Squirmy speaker';
    case 'watch': return 'Apple Watch';
    case 'other': return 'Speaker';
  }
}

/**
 * The device the transport's output button names: the active one, or this device when
 * nothing plays (pressing play here makes it the active one).
 */
export function outputDevice(rows: readonly DeviceRow[]): DeviceRow {
  return rows.find(row => row.active) ?? rows.find(row => row.isThisDevice)!;
}

/** Another device plays, so this one is a remote control with no sound of its own. */
export function isRemote(state: Pick<SessionState, 'activeDeviceId'>, thisDeviceId: string): boolean {
  return state.activeDeviceId !== null && state.activeDeviceId !== thisDeviceId;
}

export type PlaybackNetwork = 'wifi' | 'cellular' | 'other';

/** What `GET /tracks/:id/playback` should ask for on this network: Wi-Fi rules unless on cellular. */
export function qualityFor(settings: Pick<UserSettings, 'qualityWifi' | 'qualityCellular'> | undefined, network: PlaybackNetwork): StreamQuality {
  return network === 'cellular' ? settings?.qualityCellular ?? 'high' : settings?.qualityWifi ?? 'original';
}

/** Codecs AVPlayer decodes natively. Opus and Vorbis would need a transcode on iOS. */
export function codecsFor(platform: string): string {
  return platform === 'ios' ? 'flac,alac,aac,mp3,wav,aiff' : 'flac,aac,mp3,opus,vorbis,wav';
}

export type PlaybackRequest = Pick<PlaybackQuery, 'codecs' | 'containers' | 'engine'>;

/**
 * What `/tracks/:id/playback` asks for. The native engine, given its codec probe, reads the
 * server's fragmented MP4 transcodes, with exact gapless numbers and Opus where the device
 * decodes it; it says `engine: 'native'` so a device without Opus is not taken for a browser.
 * Any other player gets what `codecsFor` lists, in today's profiles.
 */
export function playbackRequestFor(platform: string, probeCodecs?: () => readonly string[]): PlaybackRequest {
  return probeCodecs ? { codecs: probeCodecs().join(','), containers: 'fmp4', engine: 'native' } : { codecs: codecsFor(platform) };
}

/** `none` is catalog only: shown gray, never queued. */
export function isPlayable(track: Pick<TrackSummary, 'availability'>): boolean {
  return track.availability !== 'none';
}

/** The catalog decides readiness unless playing a local copy or waiting for a picked format. */
export function seedOf(track: TrackSummary, blocked = false, state?: QueueSeed['state']): QueueSeed {
  return {
    trackId: track.id,
    albumId: track.album?.id ?? null,
    durationMs: track.durationMs,
    state: state ?? (startsPreparing(track) ? 'preparing' : 'ready'),
    ...(blocked ? { blocked: true } : {}),
  };
}

/**
 * The playable tracks of a list as seeds, and where `start` (an index into `tracks`)
 * lands among them. A gray start falls through to the next playable track. `playable`
 * decides what counts, e.g. only downloads while offline. When `keepBlocked` is given,
 * blocked tracks (or ones by a blocked artist) that are otherwise playable stay in the list marked
 * `blocked: true` so they appear grayed out in the queue and are skipped, while `startIndex`
 * still lands on an unblocked track (or returns empty if none are unblocked).
 * Bound a command after filtering. Keep the requested song, then as much as fits
 * after it. If there is room, keep the preceding songs for Previous as well.
 */
export function playableSeeds(
  tracks: readonly TrackSummary[],
  start = 0,
  playable: (track: TrackSummary) => boolean = isPlayable,
  keepBlocked?: (track: TrackSummary) => boolean,
  state?: QueueSeed['state'],
  limit = Infinity,
): { seeds: QueueSeed[]; startIndex: number } {
  const seeds: QueueSeed[] = [];
  let startIndex = -1;
  let first = -1;
  for (let index = 0; index < tracks.length; index++) {
    const track = tracks[index]!;
    const can = playable(track);
    const blocked = !can && Boolean(keepBlocked?.(track));
    if (!can && !blocked) continue;
    if (can) {
      if (first < 0) first = seeds.length;
      if (startIndex < 0 && index >= start) startIndex = seeds.length;
    }
    seeds.push(seedOf(track, blocked, state));
    if (startIndex >= 0 && seeds.length - startIndex >= limit) break;
  }
  if (first < 0) return { seeds: [], startIndex: 0 };
  if (startIndex < 0) startIndex = first;
  if (seeds.length <= limit) return { seeds, startIndex };
  const offset = Math.min(startIndex, seeds.length - limit);
  return { seeds: seeds.slice(offset, offset + limit), startIndex: startIndex - offset };
}

const repeatCycle: Record<RepeatMode, RepeatMode> = { off: 'all', all: 'one', one: 'off' };

export function nextRepeat(mode: RepeatMode): RepeatMode {
  return repeatCycle[mode];
}

type Entries = Pick<SessionState, 'current'> & Pick<SessionQueue, 'manual' | 'queue' | 'history' | 'autoplayQueue'>;

function allEntries(session: Entries): QueueEntry[] {
  return [...(session.current ? [session.current] : []), ...session.manual, ...session.queue, ...session.autoplayQueue, ...session.history];
}

/**
 * A queue row's second line and whether it is gray. A waiting or fetching entry looks like
 * any other (its artist); one the server could not fetch says "Not available", and offline
 * one that is not on the phone says "Not downloaded". An entry whose summary has not loaded
 * yet is not grayed, so rows do not flash.
 */
export function queueRow(entry: Pick<QueueEntry, 'state' | 'blocked'>, track: (Pick<TrackSummary, 'availability' | 'artistCredit'> & { explicit?: boolean | null; blocked?: boolean; artists?: readonly { id: string }[] }) | undefined, {
  playable, offline, viewer,
}: { playable: boolean; offline: boolean; viewer: Viewer | null | undefined }): { detail: string; unavailable: boolean } {
  // The session marks an entry blocked a moment before the song's own flag arrives: it is the song's block then.
  if (entry.blocked || isTrackBlocked(track, viewer)) return { detail: blockedLabel(track, viewer) ?? TRACK_BLOCKED_LABEL, unavailable: true };
  if (entry.state === 'failed') return { detail: UNAVAILABLE_LABEL, unavailable: true };
  if (track && !playable) return { detail: unavailableReason(track, offline, viewer), unavailable: true };
  return { detail: track?.artistCredit ?? '', unavailable: false };
}

/**
 * What a queue row says while its song's summary is missing. Online it is on its way;
 * offline it may not come until the connection does, so the row says why it is empty.
 */
export function pendingQueueRow(offline: boolean): { title: string; detail: string } {
  return offline ? { title: 'Song not loaded', detail: 'Needs a connection' } : { title: 'Loading…', detail: '' };
}

/** Finds an entry anywhere in the session by id. */
export function findEntry(session: Entries, entryId: string): QueueEntry | undefined {
  return allEntries(session).find(entry => entry.id === entryId);
}

/**
 * Whether `next` would advance to another playable entry rather than pause at the end of the
 * queue (or repeat the current failing entry). Checked before skipping on playback failure.
 */
export function hasNextPlayable(
  session: Pick<SessionState, 'repeat' | 'autoplay'> & Pick<SessionQueue, 'manual' | 'queue' | 'autoplayQueue' | 'playedInCycle'>,
): boolean {
  const playable = (entry: QueueEntry) => entry.state !== 'failed' && !entry.blocked;
  if (session.manual.some(playable) || session.queue.some(playable)) return true;
  if (session.repeat === 'all' && session.playedInCycle.some(playable)) return true;
  if (session.autoplay && session.autoplayQueue.some(playable)) return true;
  return false;
}

/**
 * Where playback goes offline when the current entry can't be streamed: the first
 * downloaded, ready entry that `next` would reach (Next in queue, the rest of the context,
 * then autoplay suggestions when autoplay is on). Null when there is none.
 */
export function nextDownloaded(
  session: Pick<SessionState, 'autoplay'> & Pick<SessionQueue, 'manual' | 'queue' | 'autoplayQueue'>,
  isDownloaded: (trackId: string) => boolean,
): QueueEntry | null {
  const upcoming = [...session.manual, ...session.queue];
  const candidates = session.autoplay ? [...upcoming, ...session.autoplayQueue] : upcoming;
  return candidates.find(entry => entry.state === 'ready' && !entry.blocked && isDownloaded(entry.trackId)) ?? null;
}

export { MANUAL_QUEUE_TITLE, nextFromTitle, previousFromTitle } from '@squirmy/client-core';

/**
 * Where a row of the queue sits, for what its menu offers: its list (Next in queue, the rest of
 * the context, the autoplay suggestions), and its place and that list's length.
 */
export type QueuePosition = { index: number; total: number; list: QueueList };
export type QueueList = 'manual' | 'context' | 'autoplay';

/**
 * A row not of Next in queue joins it with Play next, leaving its own list, and with Add to
 * queue, staying in it too (a suggestion or a song of the context stays where it was).
 */
export const joinsQueue = (list: QueueList) => list !== 'manual';

/** What a queued row's menu action does to the entry itself; null for an action that is not about its place. */
export type QueuedEntryCommand = 'playEntry' | 'promote' | 'moveToEnd' | null;

/**
 * A queued row's menu acts on the entry rather than queue the song a second time: Play now
 * plays the entry where it is, Play next moves it to the front of Next in queue, and Move to end
 * to its end. A song of the context or an autoplay suggestion moves into Next in queue with Play
 * next, leaving its own list; Add to queue puts it at the end of Next in queue and leaves it
 * where it was, as its swipe does.
 */
export function queuedEntryCommand(actionId: string): QueuedEntryCommand {
  switch (actionId) {
    case 'play': return 'playEntry';
    case 'next': return 'promote';
    case 'last': return 'moveToEnd';
    default: return null;
  }
}

/** What `runQueuedEntry` asks of playback (`usePlaybackActions`). */
export type QueuedEntryActions = {
  playQueueEntry: (entryId: string) => unknown;
  promote: (entry: QueueEntry, track: TrackSummary | undefined, joins: boolean) => unknown;
  moveInQueue: (entryId: string, toIndex: number) => unknown;
  enqueue: (tracks: readonly TrackSummary[], placement: 'next' | 'last') => unknown;
};

/**
 * Carries out a queued row's menu action on its entry (`queuedEntryCommand`); false for an action
 * that is not about its place, which runs as it does anywhere. `manualLength`: Next in queue's
 * length now. Add to queue on a song of the context or a suggestion puts it at the end of Next in
 * queue and leaves it where it was.
 */
export function runQueuedEntry(
  actions: QueuedEntryActions, entry: QueueEntry, track: TrackSummary, actionId: string, { list }: Pick<QueuePosition, 'list'>, manualLength: number,
): boolean {
  switch (queuedEntryCommand(actionId)) {
    case 'playEntry':
      actions.playQueueEntry(entry.id);
      return true;
    case 'promote':
      actions.promote(entry, track, joinsQueue(list));
      return true;
    case 'moveToEnd':
      if (joinsQueue(list)) actions.enqueue([track], 'last');
      else if (manualLength > 0) actions.moveInQueue(entry.id, manualLength - 1);
      return true;
    default:
      return false;
  }
}

/**
 * A queued row's menu: an entry of Next in queue offers Move to end in place of Add to queue,
 * and leaves out a move that would keep it where it is (Play next on the first row, Move to end
 * on the last). The other lists' rows keep the usual titles: they join Next in queue. When
 * `edits` restricts jam members, host-only actions are omitted.
 */
export function queuedEntryActions<T extends { id: string; title: string }>(
  actions: readonly T[],
  { index, total, list }: QueuePosition,
  edits?: { control: boolean; enqueue: boolean; move: boolean },
): T[] {
  const filtered = edits ? actions.filter(action => {
    if (action.id === 'play' || action.id === 'resume') return edits.control;
    if (action.id === 'next') return edits.move;
    if (action.id === 'last') return joinsQueue(list) ? edits.enqueue : edits.move;
    return true;
  }) : actions;
  if (joinsQueue(list)) return [...filtered];
  return filtered.flatMap(action => {
    if (action.id === 'next') return index > 0 ? [action] : [];
    if (action.id === 'last') return index + 1 < total ? [{ ...action, title: 'Move to end' }] : [];
    return [action];
  });
}

/** What a queued row's own menu entries do: move it a place, or take it out of the queue. */
export type QueuePlacement = 'up' | 'down' | 'remove';

/**
 * A queued row's own menu entries, after its song's: Move up and Move down while there is a
 * place to move to (in its list, or across into the list shown above or below it: `across`),
 * and Remove from queue. Ids start `queue:`, which no song action's does.
 */
export function queuePlacementEntries(
  { index, total }: Pick<QueuePosition, 'index' | 'total'>, across: { above?: boolean; below?: boolean } = {},
): { id: `queue:${QueuePlacement}`; title: string; icon: string; destructive?: boolean }[] {
  return [
    ...index > 0 || across.above ? [{ id: 'queue:up' as const, title: 'Move up', icon: 'chevron.up' }] : [],
    ...index + 1 < total || across.below ? [{ id: 'queue:down' as const, title: 'Move down', icon: 'chevron.down' }] : [],
    { id: 'queue:remove', title: 'Remove from queue', icon: 'trash', destructive: true },
  ];
}

/** The placement a `queuePlacementEntries` id names, or null for any other id. */
export function queuePlacement(id: string): QueuePlacement | null {
  return id === 'queue:up' || id === 'queue:down' || id === 'queue:remove' ? id.slice(6) as QueuePlacement : null;
}

/**
 * What tapping the row of `trackId` (in `context`, when the list has one) does when it is
 * already the session's current song: `'restart'` seeks to 0 while playing, `'restart-and-play'`
 * seeks to 0 and starts playback (when paused, or when another device playing went away), and
 * `null` falls through to playing the list from that row (a different track, a failed entry,
 * another list than the session plays from, or someone else's jam).
 */
export function currentRowRestart(
  snapshot: Pick<SessionClientSnapshot, 'away'> & {
    session: Pick<SessionState, 'current' | 'playing' | 'context' | 'jam' | 'activeDeviceId'>;
  },
  deviceId: string | undefined,
  trackId: string,
  context?: PlaybackContext,
): 'restart' | 'restart-and-play' | null {
  const { session, away } = snapshot;
  const { current } = session;
  if (current?.trackId !== trackId || current.state === 'failed') return null;
  if (isOtherContext(context, session.context)) return null;
  if (followsJam(session)) return null;
  if (!session.playing || (away !== null && session.activeDeviceId !== deviceId)) return 'restart-and-play';
  return 'restart';
}

/**
 * Whether an engine event's `entryId` belongs to the session's active entry. Guards against
 * `session.current === null` matching an `undefined` `entryId` (`undefined === undefined`).
 */
export function matchesCurrentEntry(current: QueueEntry | null, entryId: string | null | undefined): current is QueueEntry {
  return current !== null && current.id === entryId;
}
