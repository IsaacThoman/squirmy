import type { DeviceInfo, QueueEntry, TrackSummary } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import {
  codecsFor, currentRowRestart, deviceRows, hasNextPlayable, playbackRequestFor, isPlayable, matchesCurrentEntry, pendingQueueRow, queuedEntryActions, queuedEntryCommand, queuePlacement, runQueuedEntry, queuePlacementEntries, queueRow, isRemote, nextDownloaded, nextRepeat, outputDevice, playableSeeds, qualityFor,
  seedOf, whereItPlays,
} from './session';

const phone: DeviceInfo = { id: 'phone', name: 'Isa’s iPhone', kind: 'ios', canPlay: true, isActive: false, isCurrent: true, lastSeenAt: Date.now() };
const web: DeviceInfo = { id: 'web', name: 'Firefox on Mac', kind: 'web', canPlay: true, isActive: true, isCurrent: false, lastSeenAt: Date.now() };
const remote: DeviceInfo = { id: 'remote', name: 'Watch', kind: 'other', canPlay: false, isActive: false, isCurrent: false, lastSeenAt: Date.now() };

function track(id: string, availability: TrackSummary['availability'] = 'server'): TrackSummary {
  return {
    id, mbid: null, title: id, artistCredit: 'Artist', artists: [], durationMs: 200_000,
    album: { id: `album-${id}`, title: 'Album', artwork: null }, disc: 1, position: 1,
    availability, liked: false, explicit: null, hasLyrics: false, inLibrary: false, rating: null, blocked: false,
  };
}

const entry = (id: string, state: QueueEntry['state']): QueueEntry => ({ id, trackId: id, albumId: null, durationMs: 1, state });

describe('deviceRows', () => {
  const playingOn = (activeDeviceId: string) => ({ activeDeviceId, playing: true });
  const idle = { activeDeviceId: null, playing: false };

  it('puts this device first, keeps only other devices that can play, and marks the active one', () => {
    const rows = deviceRows([web, phone, remote], phone, playingOn('web'));
    expect(rows.map(row => [row.id, row.name, row.subtitle, row.icon, row.active])).toEqual([
      ['phone', 'This iPhone', 'This device', 'iphone', false],
      ['web', 'Firefox on Mac', 'Playing', 'laptopcomputer', true],
    ]);
  });

  it('says the active device is paused while the session is', () => {
    const rows = deviceRows([web, phone], phone, { activeDeviceId: 'web', playing: false });
    expect(rows.map(row => [row.id, row.subtitle, row.active])).toEqual([
      ['phone', 'This device', false],
      ['web', 'Paused', true],
    ]);
    expect(deviceRows([web, phone], phone, { activeDeviceId: 'phone', playing: false })[0]!.subtitle).toBe('Paused');
  });

  it('says how long a quiet device has been idle, so two of the same name can be told apart', () => {
    const now = Date.UTC(2026, 10, 22, 12);
    const tab = (id: string, minutes: number): DeviceInfo => ({ id, name: 'Chrome on macOS', kind: 'web', canPlay: true, isActive: false, isCurrent: false, lastSeenAt: now - minutes * 60_000 });
    const rows = deviceRows([tab('now', 1), tab('minutes', 20), tab('hours', 180), tab('days', 3 * 24 * 60), { ...web, isActive: false }], phone, idle, now);
    expect(rows.slice(1).map(row => row.subtitle)).toEqual([
      'Web browser', 'Web browser · Active 20 min ago', 'Web browser · Active 3 h ago', 'Web browser · Active 3 days ago', 'Web browser',
    ]);
  });

  it('shows a Squirmy speaker with a speaker icon', () => {
    const speaker: DeviceInfo = { id: 'speaker', name: 'Living room', kind: 'speaker', canPlay: true, isActive: false, isCurrent: false, lastSeenAt: Date.now() };
    expect(deviceRows([phone, speaker], phone, idle).map(row => [row.name, row.subtitle, row.icon])).toEqual([
      ['This iPhone', 'This device', 'iphone'],
      ['Living room', 'Squirmy speaker', 'hifispeaker.fill'],
    ]);
  });

  it('shows an Apple Watch with a watch icon', () => {
    const watch: DeviceInfo = { id: 'watch', name: 'Isa’s Apple Watch', kind: 'watch', canPlay: true, isActive: false, isCurrent: false, lastSeenAt: Date.now() };
    expect(deviceRows([phone, watch], phone, idle).map(row => [row.name, row.subtitle, row.icon])).toEqual([
      ['This iPhone', 'This device', 'iphone'],
      ['Isa’s Apple Watch', 'Apple Watch', 'applewatch'],
    ]);
  });

  it('calls an iPad an iPad, here and on the other devices it is listed on', () => {
    const iPad: DeviceInfo = { id: 'ipad', name: 'iPad', kind: 'ipad', canPlay: true, isActive: false, isCurrent: true, lastSeenAt: Date.now() };
    expect(deviceRows([iPad, phone], iPad, idle).map(row => [row.name, row.subtitle, row.icon])).toEqual([
      ['This iPad', 'This device', 'ipad'],
      ['Isa’s iPhone', 'iPhone', 'iphone'],
    ]);
    expect(deviceRows([phone, iPad], phone, idle).map(row => [row.name, row.subtitle, row.icon])).toEqual([
      ['This iPhone', 'This device', 'iphone'],
      ['iPad', 'iPad', 'ipad'],
    ]);
  });

  it('lists this device even before the server has', () => {
    expect(deviceRows([], phone, idle).map(row => row.id)).toEqual(['phone']);
  });

  it('names a player the device list does not know yet instead of falling back to this device', () => {
    const rows = deviceRows([phone], phone, playingOn('new'));
    expect(rows.map(row => [row.id, row.name, row.subtitle, row.active])).toEqual([
      ['phone', 'This iPhone', 'This device', false],
      ['new', 'Another device', 'Playing', true],
    ]);
    expect(outputDevice(rows).id).toBe('new');
  });

  it('waits for a playing device that went away: named as it was listed, said to be reconnecting, never offered', () => {
    const rows = deviceRows([phone], phone, { ...playingOn('web'), away: { id: 'web', device: web } });
    expect(rows.map(row => [row.id, row.name, row.subtitle, row.active, row.canPlay])).toEqual([
      ['phone', 'This iPhone', 'This device', false, true],
      ['web', 'Firefox on Mac', 'Reconnecting…', true, false],
    ]);
    const output = outputDevice(rows);
    expect(whereItPlays(output)).toBe('Reconnecting to Firefox on Mac…');
    expect(whereItPlays(output, 'Paused')).toBe('Reconnecting to Firefox on Mac…');
    // Once it is listed again it is just the device that plays.
    expect(whereItPlays(outputDevice(deviceRows([web, phone], phone, playingOn('web'))))).toBe('Playing on Firefox on Mac');
    expect(whereItPlays(outputDevice(deviceRows([web, phone], phone, { activeDeviceId: 'web', playing: false })), 'Paused')).toBe('Paused on Firefox on Mac');
  });

  it('says it waits for the playing device when this phone never saw it listed', () => {
    const output = outputDevice(deviceRows([phone], phone, { ...playingOn('gone'), away: { id: 'gone', device: null } }));
    expect(output).toMatchObject({ id: 'gone', name: 'Playing device', active: true, canPlay: false });
    expect(whereItPlays(output)).toBe('Reconnecting to the playing device…');
  });

  it('names the active device as the output, or this one when nothing plays', () => {
    expect(outputDevice(deviceRows([web, phone], phone, playingOn('web'))).id).toBe('web');
    expect(outputDevice(deviceRows([web, phone], phone, idle)).id).toBe('phone');
  });
  it('gives this device the icon and name of the output its sound goes to', () => {
    const route = { icon: 'airpods.pro', name: 'Isa’s AirPods Pro' };
    expect(deviceRows([web, phone], phone, { ...playingOn('phone'), route }).map(row => [row.subtitle, row.icon])).toEqual([
      ['Playing · Isa’s AirPods Pro', 'airpods.pro'],
      ['Web browser', 'laptopcomputer'],
    ]);
    expect(deviceRows([web, phone], phone, { ...playingOn('web'), route })[0]!.subtitle).toBe('This device · Isa’s AirPods Pro');
    // The output button names the browser while it plays, whatever the phone's route.
    expect(outputDevice(deviceRows([web, phone], phone, { ...playingOn('web'), route })).icon).toBe('laptopcomputer');
  });

  it('excludes detached devices from transfer targets and duplicate-name disambiguation', () => {
    const now = Date.UTC(2026, 10, 22, 12);
    const attachedSpeaker: DeviceInfo = { id: 'spk-1', name: 'Kitchen', kind: 'speaker', canPlay: true, isActive: false, isCurrent: false, lastSeenAt: now };
    const detachedSpeaker: DeviceInfo = {
      id: 'spk-2', name: 'Kitchen', kind: 'speaker', canPlay: true, isActive: false, isCurrent: false, lastSeenAt: now,
      detached: { playing: true, trackId: 't1', albumId: null },
    };
    const rows = deviceRows([phone, attachedSpeaker, detachedSpeaker], phone, idle, now);
    expect(rows.map(row => row.id)).toEqual(['phone', 'spk-1']);
    // Attached speaker does not get an "ID ..." hint from colliding with the detached speaker.
    expect(rows[1]!.subtitle).toBe('Squirmy speaker');
  });
});

describe('isRemote', () => {
  it('is a remote only while another device plays', () => {
    expect(isRemote({ activeDeviceId: 'web' }, 'phone')).toBe(true);
    expect(isRemote({ activeDeviceId: 'phone' }, 'phone')).toBe(false);
    expect(isRemote({ activeDeviceId: null }, 'phone')).toBe(false);
  });
});

describe('qualityFor', () => {
  const settings = { qualityWifi: 'original', qualityCellular: 'data_saver' } as const;
  it('uses the cellular setting only on cellular', () => {
    expect(qualityFor(settings, 'cellular')).toBe('data_saver');
    expect(qualityFor(settings, 'wifi')).toBe('original');
    expect(qualityFor(settings, 'other')).toBe('original');
  });

  it('asks iOS for the codecs AVPlayer plays', () => {
    expect(codecsFor('ios').split(',')).not.toContain('opus');
    expect(codecsFor('ios').split(',')).toContain('flac');
    expect(codecsFor('android').split(',')).toContain('opus');
  });

  it('asks for fragmented MP4 with the native engine’s own codecs, and today’s profiles otherwise', () => {
    expect(playbackRequestFor('ios', () => ['flac', 'aac', 'opus'])).toEqual({ codecs: 'flac,aac,opus', containers: 'fmp4', engine: 'native' });
    // Without Opus it still says native, or the server would take it for a browser.
    expect(playbackRequestFor('ios', () => ['flac', 'aac'])).toEqual({ codecs: 'flac,aac', containers: 'fmp4', engine: 'native' });
    expect(playbackRequestFor('ios')).toEqual({ codecs: codecsFor('ios') });
  });

  it('advertises Dolby Digital Plus only when the native engine reports it', () => {
    expect(playbackRequestFor('ios', () => ['flac', 'aac', 'eac3'])).toEqual({ codecs: 'flac,aac,eac3', containers: 'fmp4', engine: 'native' });
    expect(playbackRequestFor('ios').codecs?.split(',')).not.toContain('eac3');
  });
});

describe('availability', () => {
  it('never plays catalog-only tracks and prepares on-demand ones', () => {
    expect(isPlayable(track('a', 'none'))).toBe(false);
    expect(isPlayable(track('a', 'on_demand'))).toBe(true);
    expect(seedOf(track('a', 'on_demand'))).toEqual({ trackId: 'a', albumId: 'album-a', durationMs: 200_000, state: 'preparing' });
    expect(seedOf(track('a')).state).toBe('ready');
  });

  it('drops gray tracks and keeps the start on the chosen track', () => {
    const tracks = [track('a'), track('b', 'none'), track('c'), track('d', 'on_demand')];
    const result = playableSeeds(tracks, 2);
    expect(result.seeds.map(seed => seed.trackId)).toEqual(['a', 'c', 'd']);
    expect(result.startIndex).toBe(1);
  });

  it('fills a bounded command from the selected song and uses spare room for previous tracks', () => {
    const songs = [track('a'), track('b'), track('c', 'none'), track('d'), track('e')];
    const middle = playableSeeds(songs, 1, isPlayable, undefined, undefined, 2);
    expect(middle.seeds.map(seed => seed.trackId)).toEqual(['b', 'd']);
    expect(middle.startIndex).toBe(0);
    const last = playableSeeds(songs, 4, isPlayable, undefined, undefined, 2);
    expect(last.seeds.map(seed => seed.trackId)).toEqual(['d', 'e']);
    expect(last.startIndex).toBe(1);
  });

  it('stops checking tracks when the command is full', () => {
    const checked: string[] = [];
    playableSeeds([track('a'), track('b'), track('c'), track('d')], 0, song => {
      checked.push(song.id);
      return true;
    }, undefined, undefined, 2);
    expect(checked).toEqual(['a', 'b']);
  });

  it('starts at the next playable track when the chosen one is gray', () => {
    expect(playableSeeds([track('a'), track('b', 'none'), track('c')], 1).startIndex).toBe(1);
    expect(playableSeeds([track('a', 'none'), track('b', 'none')]).seeds).toEqual([]);
  });

  it('queues only what the rule allows, such as downloads while offline', () => {
    const downloaded = new Set(['b', 'd']);
    const result = playableSeeds([track('a'), track('b'), track('c'), track('d')], 0, item => downloaded.has(item.id));
    expect(result.seeds.map(seed => seed.trackId)).toEqual(['b', 'd']);
    expect(playableSeeds([track('a'), track('b'), track('c'), track('d')], 2, item => downloaded.has(item.id)).startIndex).toBe(1);
  });

});

describe('nextRepeat', () => {
  it('cycles off, all, one', () => {
    expect([nextRepeat('off'), nextRepeat('all'), nextRepeat('one')]).toEqual(['all', 'one', 'off']);
  });
});

describe('nextDownloaded', () => {
  const downloaded = new Set(['b', 'd', 'x']);
  const isDownloaded = (id: string) => downloaded.has(id);

  it('finds the first downloaded entry that is ready, passing over the rest', () => {
    const queue = [entry('a', 'ready'), entry('x', 'preparing'), entry('b', 'ready'), entry('d', 'ready')];
    expect(nextDownloaded({ autoplay: false, manual: [], queue, autoplayQueue: [] }, isDownloaded)?.id).toBe('b');
  });

  it('looks through the songs queued by hand before the rest', () => {
    expect(nextDownloaded({ autoplay: false, manual: [entry('x', 'ready')], queue: [entry('b', 'ready')], autoplayQueue: [] }, isDownloaded)?.id).toBe('x');
  });

  it('goes on to autoplay suggestions only when autoplay is on', () => {
    const session = { manual: [], queue: [entry('a', 'ready')], autoplayQueue: [entry('d', 'ready')] };
    expect(nextDownloaded({ ...session, autoplay: true }, isDownloaded)?.id).toBe('d');
    expect(nextDownloaded({ ...session, autoplay: false }, isDownloaded)).toBeNull();
  });

  it('skips blocked entries when searching for the next downloaded track', () => {
    const queue = [{ ...entry('b', 'ready'), blocked: true }, entry('d', 'ready')];
    expect(nextDownloaded({ autoplay: false, manual: [], queue, autoplayQueue: [] }, isDownloaded)?.id).toBe('d');
  });

  it('copes with a long queue at once', () => {
    const queue = Array.from({ length: 5000 }, (_, index) => entry(`t${index}`, 'ready'));
    queue.push(entry('b', 'ready'));
    expect(nextDownloaded({ autoplay: false, manual: [], queue, autoplayQueue: [] }, isDownloaded)?.id).toBe('b');
  });
});

describe('queueRow', () => {
  const requester = { role: 'member', canAcquire: true } as const;
  const song = track('a', 'on_demand');

  it('shows a waiting or fetching entry like any other', () => {
    expect(queueRow(entry('a', 'preparing'), song, { playable: true, offline: false, viewer: requester })).toEqual({ detail: 'Artist', unavailable: false });
    expect(queueRow(entry('a', 'ready'), song, { playable: true, offline: false, viewer: requester })).toEqual({ detail: 'Artist', unavailable: false });
  });

  it('says "Not available" for a failed entry and "Not downloaded" offline', () => {
    expect(queueRow(entry('a', 'failed'), song, { playable: true, offline: false, viewer: requester })).toEqual({ detail: 'Not available', unavailable: true });
    expect(queueRow(entry('a', 'ready'), song, { playable: false, offline: true, viewer: requester })).toEqual({ detail: 'Not downloaded', unavailable: true });
  });

  it('does not gray an entry whose summary is still loading', () => {
    expect(queueRow(entry('a', 'ready'), undefined, { playable: false, offline: true, viewer: requester })).toEqual({ detail: '', unavailable: false });
  });

  it('says why a blocked queue entry is gray: its artist, else the song itself', () => {
    const blocked = { ...entry('a', 'ready'), blocked: true };
    expect(queueRow(blocked, { ...song, artists: [{ id: 'ar' }] }, { playable: false, offline: false, viewer: { ...requester, blockedArtistIds: ['ar'] } })).toEqual({
      detail: 'Artist blocked', unavailable: true,
    });
    expect(queueRow(blocked, song, { playable: false, offline: false, viewer: requester })).toEqual({ detail: 'Song blocked', unavailable: true });
    // The song's own flag grays it before the session marks the entry.
    expect(queueRow(entry('a', 'ready'), { ...song, blocked: true }, { playable: false, offline: false, viewer: requester })).toEqual({
      detail: 'Song blocked', unavailable: true,
    });
  });
});

describe('pendingQueueRow', () => {
  it('says a missing summary is loading, or offline that it needs a connection', () => {
    expect(pendingQueueRow(false)).toEqual({ title: 'Loading…', detail: '' });
    expect(pendingQueueRow(true)).toEqual({ title: 'Song not loaded', detail: 'Needs a connection' });
  });
});

describe('queued rows', () => {
  const menu = [
    { id: 'play', title: 'Play now' }, { id: 'next', title: 'Play next' }, { id: 'last', title: 'Add to queue' },
    { id: 'like', title: 'Save to library' },
  ];

  it('moves the entry for Play now, Play next and Add to queue, rather than queueing the song again', () => {
    expect(['play', 'next', 'last', 'like', 'radio'].map(queuedEntryCommand)).toEqual(['playEntry', 'promote', 'moveToEnd', null, null]);
  });

  it('adds a suggestion or a song of the context to the end of Next in queue and leaves it where it was', () => {
    const calls: string[] = [];
    const actions = {
      playQueueEntry: (id: string) => calls.push(`play ${id}`),
      promote: (entry: { id: string }, _track: unknown, joins: boolean) => calls.push(`promote ${entry.id} ${joins}`),
      moveInQueue: (id: string, to: number) => calls.push(`move ${id} ${to}`),
      enqueue: (tracks: readonly TrackSummary[], placement: string) => calls.push(`enqueue ${tracks.map(song => song.id).join()} ${placement}`),
    };
    const entry = { id: 'e1', trackId: 's1', albumId: null, durationMs: 1, state: 'ready' } as const;
    for (const list of ['autoplay', 'context'] as const) expect(runQueuedEntry(actions, entry, track('s1'), 'last', { list }, 3)).toBe(true);
    expect(calls).toEqual(['enqueue s1 last', 'enqueue s1 last']);
    calls.length = 0;
    // In Next in queue it moves to the end; Play next still moves a suggestion into Next in queue.
    runQueuedEntry(actions, entry, track('s1'), 'last', { list: 'manual' }, 3);
    runQueuedEntry(actions, entry, track('s1'), 'next', { list: 'autoplay' }, 3);
    runQueuedEntry(actions, entry, track('s1'), 'play', { list: 'autoplay' }, 3);
    expect(calls).toEqual(['move e1 2', 'promote e1 true', 'play e1']);
    // Anything else runs as it does anywhere.
    expect(runQueuedEntry(actions, entry, track('s1'), 'like', { list: 'autoplay' }, 3)).toBe(false);
  });

  it('offers Move to end for an entry of Next in queue, and no move that would leave it in place', () => {
    expect(queuedEntryActions(menu, { index: 2, total: 5, list: 'manual' }).map(action => action.title))
      .toEqual(['Play now', 'Play next', 'Move to end', 'Save to library']);
    expect(queuedEntryActions(menu, { index: 0, total: 5, list: 'manual' }).map(action => action.id)).toEqual(['play', 'last', 'like']);
    expect(queuedEntryActions(menu, { index: 4, total: 5, list: 'manual' }).map(action => action.id)).toEqual(['play', 'next', 'like']);
  });

  it('keeps the usual menu for a song of the context or an autoplay suggestion, which joins Next in queue', () => {
    expect(queuedEntryActions(menu, { index: 0, total: 3, list: 'context' })).toEqual(menu);
    expect(queuedEntryActions(menu, { index: 0, total: 3, list: 'autoplay' })).toEqual(menu);
  });

  it('gates host-only menu actions for Listen Together members according to queue policy', () => {
    const everyone = { control: false, enqueue: true, move: false };
    const hostOnly = { control: false, enqueue: false, move: false };
    // In Next in queue, members cannot play, move to front, or move to end.
    expect(queuedEntryActions(menu, { index: 1, total: 3, list: 'manual' }, everyone).map(a => a.id)).toEqual(['like']);
    // In context/autoplay, members with everyone policy can still Add to queue (`last`), not Play now or Play next (promote).
    expect(queuedEntryActions(menu, { index: 0, total: 3, list: 'context' }, everyone).map(a => a.id)).toEqual(['last', 'like']);
    expect(queuedEntryActions(menu, { index: 0, total: 3, list: 'context' }, hostOnly).map(a => a.id)).toEqual(['like']);
  });
});

describe('hasNextPlayable', () => {
  const base = { repeat: 'off' as const, autoplay: false, manual: [] as QueueEntry[], queue: [] as QueueEntry[], autoplayQueue: [] as QueueEntry[], playedInCycle: [] as QueueEntry[] };

  it('returns false when no playable next entry exists', () => {
    expect(hasNextPlayable(base)).toBe(false);
    expect(hasNextPlayable({ ...base, queue: [entry('a', 'failed'), { ...entry('b', 'ready'), blocked: true }] })).toBe(false);
    // Repeat all with empty playedInCycle would only replay the current failing entry.
    expect(hasNextPlayable({ ...base, repeat: 'all' })).toBe(false);
    // Autoplay off ignores autoplayQueue.
    expect(hasNextPlayable({ ...base, autoplayQueue: [entry('a', 'ready')] })).toBe(false);
  });

  it('returns true when a playable manual, queue, repeat-all cycle, or autoplay entry exists', () => {
    expect(hasNextPlayable({ ...base, manual: [entry('m1', 'ready')] })).toBe(true);
    expect(hasNextPlayable({ ...base, queue: [entry('q1', 'preparing')] })).toBe(true);
    expect(hasNextPlayable({ ...base, repeat: 'all', playedInCycle: [entry('p1', 'ready')] })).toBe(true);
    expect(hasNextPlayable({ ...base, autoplay: true, autoplayQueue: [entry('a1', 'ready')] })).toBe(true);
  });
});

describe('queuePlacementEntries', () => {
  it('offers the moves there is room for, then Remove from queue', () => {
    const titles = (index: number, total: number) => queuePlacementEntries({ index, total }).map(entry => entry.title);
    expect(titles(2, 5)).toEqual(['Move up', 'Move down', 'Remove from queue']);
    expect(titles(0, 5)).toEqual(['Move down', 'Remove from queue']);
    expect(titles(4, 5)).toEqual(['Move up', 'Remove from queue']);
    expect(titles(0, 1)).toEqual(['Remove from queue']);
    expect(queuePlacementEntries({ index: 0, total: 1 })[0]).toEqual({ id: 'queue:remove', title: 'Remove from queue', icon: 'trash', destructive: true });
  });

  it('names its entries apart from a song action', () => {
    expect(queuePlacementEntries({ index: 1, total: 3 }).map(entry => queuePlacement(entry.id))).toEqual(['up', 'down', 'remove']);
    expect(queuePlacement('next')).toBeNull();
    expect(queuePlacement('queue')).toBeNull();
  });
});

describe('currentRowRestart', () => {
  const album = { type: 'album' as const, id: 'a1', title: 'Album' };
  const playing = {
    away: null,
    session: { current: entry('t1', 'ready'), playing: true, context: album, activeDeviceId: 'phone' },
  };
  const jam = (role: 'member' | 'host') => ({
    id: 'j1', hostUserId: 'u1', members: [], queuePolicy: 'everyone' as const, startedAt: 1, role,
  });

  it('restarts the current track when playing in the same context, or when no context is given', () => {
    expect(currentRowRestart(playing, 'phone', 't1', album)).toBe('restart');
    expect(currentRowRestart(playing, 'phone', 't1')).toBe('restart');
    expect(currentRowRestart({ ...playing, session: { ...playing.session, activeDeviceId: 'web' } }, 'phone', 't1', album)).toBe('restart');
    expect(currentRowRestart({ ...playing, session: { ...playing.session, current: entry('t1', 'preparing') } }, 'phone', 't1', album)).toBe('restart');
  });

  it('restarts and plays when paused or when another active device went away', () => {
    expect(currentRowRestart({ ...playing, session: { ...playing.session, playing: false } }, 'phone', 't1', album)).toBe('restart-and-play');
    expect(currentRowRestart({ away: { id: 'web', device: web }, session: { ...playing.session, activeDeviceId: 'web' } }, 'phone', 't1', album)).toBe('restart-and-play');
  });

  it('falls through for another track, a failed entry, another context, or someone else’s jam', () => {
    expect(currentRowRestart(playing, 'phone', 't2', album)).toBeNull();
    expect(currentRowRestart({ ...playing, session: { ...playing.session, current: null } }, 'phone', 't1', album)).toBeNull();
    expect(currentRowRestart({ ...playing, session: { ...playing.session, current: entry('t1', 'failed') } }, 'phone', 't1', album)).toBeNull();
    expect(currentRowRestart(playing, 'phone', 't1', { type: 'liked', id: null, title: null })).toBeNull();
    expect(currentRowRestart({ ...playing, session: { ...playing.session, jam: jam('member') } }, 'phone', 't1', album)).toBeNull();
    expect(currentRowRestart({ ...playing, session: { ...playing.session, jam: jam('host') } }, 'phone', 't1', album)).toBe('restart');
  });
});

describe('matchesCurrentEntry', () => {
  it('never matches when nothing is playing, even if the engine event omits entryId', () => {
    expect(matchesCurrentEntry(null, undefined)).toBe(false);
    expect(matchesCurrentEntry(null, null)).toBe(false);
    expect(matchesCurrentEntry(null, 'e1')).toBe(false);
  });

  it('matches only the active entry id', () => {
    const active = entry('e1', 'ready');
    expect(matchesCurrentEntry(active, 'e1')).toBe(true);
    expect(matchesCurrentEntry(active, 'e2')).toBe(false);
    expect(matchesCurrentEntry(active, undefined)).toBe(false);
    expect(matchesCurrentEntry(active, null)).toBe(false);
  });
});
