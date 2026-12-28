import type { EngineEvent, EngineState } from '@squirmy/client-core';
import { describe, expect, it, vi } from 'vitest';
import type { NativeEqualizer, NativeItem, NativeStatus, SquirmyAudio } from '../../../modules/audio-engine';
import { NativeEngine } from './NativeEngine';

type Listener = (payload: never) => void;

/**
 * Stands in for the native module, following the engine contract the Swift engine has its
 * own tests for: loads go `loading` then `playing` or `paused`, `finish` moves to the
 * preload before `ended`. Events go out asynchronously, as the native ones arrive.
 */
class FakeNative implements SquirmyAudio {
  readonly calls: [string, ...unknown[]][] = [];
  loaded: NativeItem | null = null;
  preloaded: NativeItem | null = null;
  status: NativeStatus = { entryId: null, state: 'idle', positionMs: 0, playing: false };
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly pending: (() => void)[] = [];

  async start() {
    this.calls.push(['start']);
  }
  load(item: NativeItem & { autoplay: boolean }) {
    this.calls.push(['load', item]);
    this.loaded = item;
    this.set({ ...this.status, entryId: item.entryId, state: 'loading', positionMs: item.startMs, playing: item.autoplay });
  }
  preload(item: NativeItem | null) {
    this.calls.push(['preload', item]);
    this.preloaded = item;
  }
  play() {
    this.calls.push(['play']);
    if (this.status.state === 'paused') this.set({ ...this.status, state: 'playing', playing: true });
  }
  pause() {
    this.calls.push(['pause']);
    if (this.status.entryId) this.set({ ...this.status, state: 'paused', playing: false });
  }
  seek(positionMs: number) {
    this.calls.push(['seek', positionMs]);
    this.set({ ...this.status, positionMs });
  }
  setGain(gain: number) {
    this.calls.push(['setGain', gain]);
  }
  setRate(rate: number) {
    this.calls.push(['setRate', rate]);
  }
  stop() {
    this.calls.push(['stop']);
    this.loaded = this.preloaded = null;
    this.set({ entryId: null, state: 'idle', positionMs: 0, playing: false });
  }
  holdAudioSession(hold: boolean) {
    this.calls.push(['holdAudioSession', hold]);
  }
  setEqualizer(curve: NativeEqualizer | null) {
    this.calls.push(['setEqualizer', curve]);
  }
  setCrossfade(seconds: number) {
    this.calls.push(['setCrossfade', seconds]);
  }
  setSmartTransitions(on: boolean) {
    this.calls.push(['setSmartTransitions', on]);
  }
  setFade(level: number) {
    this.calls.push(['setFade', level]);
  }
  probeCodecs() {
    return ['flac', 'aac'];
  }
  prefetch(cacheKey: string, url: string) {
    this.calls.push(['prefetch', cacheKey, url]);
  }
  cancelPrefetch(cacheKey: string) {
    this.calls.push(['cancelPrefetch', cacheKey]);
  }
  getStatus() {
    return { ...this.status };
  }
  addListener(event: string, listener: Listener) {
    const set = this.listeners.get(event) ?? new Set();
    set.add(listener);
    this.listeners.set(event, set);
    return { remove: () => set.delete(listener) };
  }

  /** The first frames are queued. */
  ready() {
    this.set({ ...this.status, state: this.status.playing ? 'playing' : 'paused' });
  }
  /** The loaded entry played to its end. */
  finish() {
    const finished = this.status.entryId!;
    if (this.preloaded) {
      this.loaded = this.preloaded;
      this.preloaded = null;
      this.status = { entryId: this.loaded.entryId, state: 'playing', positionMs: 0, playing: true };
    } else {
      this.status = { ...this.status, state: 'ended', playing: false };
    }
    this.send('ended', { entryId: finished });
    this.send('status', { ...this.status });
  }
  send(event: string, payload: unknown) {
    this.pending.push(() => this.listeners.get(event)?.forEach(listener => (listener as (payload: unknown) => void)(payload)));
  }
  /** Delivers what was sent, as the bridge does a moment later. */
  deliver() {
    while (this.pending.length) this.pending.shift()!();
  }
  get listenerCount() {
    return [...this.listeners.values()].reduce((count, set) => count + set.size, 0);
  }

  private set(status: NativeStatus) {
    this.status = status;
    this.send('status', { ...status });
  }
}

function setup() {
  const native = new FakeNative();
  const onInterrupted = vi.fn();
  const onResumed = vi.fn();
  const log = vi.fn();
  const engine = new NativeEngine({ native, onInterrupted, onResumed, log });
  const events: EngineEvent[] = [];
  engine.subscribe(event => events.push(event));
  const states = () => events.flatMap(event => event.type === 'status' ? [event.status.state] : []);
  return { native, engine, events, states, onInterrupted, onResumed, log };
}

const load = { entryId: 'a', url: 'https://music.test/stream/a', startMs: 0, autoplay: true, gain: 1 };

describe('NativeEngine', () => {
  it('crossfades, never into a preload that continues the album, and fades everything for the sleep timer', () => {
    const { native, engine } = setup();
    expect(engine.crossfade).toBe(true);
    engine.setCrossfade(6);
    engine.preload({ entryId: 'b', url: 'https://music.test/stream/b', gain: 1, continuesAlbum: true });
    expect(native.preloaded).toMatchObject({ entryId: 'b', albumRun: true });
    engine.preload({ entryId: 'c', url: 'https://music.test/stream/c', gain: 1 });
    expect(native.preloaded).toMatchObject({ entryId: 'c', albumRun: false });
    engine.setFade(0.25);
    engine.setFade(Number.NaN);
    expect(native.calls.filter(([name]) => name === 'setCrossfade' || name === 'setFade')).toEqual([['setCrossfade', 6], ['setFade', 0.25], ['setFade', 1]]);
  });

  it('hands over the songs\' timing and Smart transitions', () => {
    const { native, engine } = setup();
    engine.setSmartTransitions(true);
    expect(native.calls.at(-1)).toEqual(['setSmartTransitions', true]);
    const timing = { bpm: 120, beatOffsetMs: 40, audibleStartMs: 300, audibleEndMs: 179_000, introEndMs: 2000, outroStartMs: 170_000 };
    engine.preload({ entryId: 'b', url: 'https://music.test/stream/b', gain: 1, media: { transcoded: false, timing } });
    expect(native.preloaded).toMatchObject({ timing: { audibleStartMs: 300, audibleEndMs: 179_000, introEndMs: 2000, outroStartMs: 170_000 } });
    engine.preload({ entryId: 'c', url: 'https://music.test/stream/c', gain: 1 });
    expect(native.preloaded).toMatchObject({ timing: null });
  });

  it('ignores native errors without a playback entry while the queue is empty', () => {
    const { native, events } = setup();
    native.send('error', { message: 'Unrelated bridge error' });
    native.deliver();
    expect(events).toEqual([]);
  });

  it('hands the equalizer to the native engine', () => {
    const { native, engine } = setup();
    expect(engine.equalizer).toBe(true);
    engine.setEqualizer({ bandsDb: [6, 0, 0, 0, 0, 0, 0, 0, 0, 0], preampDb: -6 });
    const parametric = {
      bandsDb: [],
      preampDb: -5.8,
      filters: [
        { type: 'lowshelf' as const, frequencyHz: 105, gainDb: 5.5, q: 0.71 },
        { type: 'peaking' as const, frequencyHz: 1403, gainDb: -2.8, q: 1.83 },
      ],
    };
    engine.setEqualizer(parametric);
    engine.setEqualizer(null);
    expect(native.calls).toEqual([
      ['setEqualizer', { bandsDb: [6, 0, 0, 0, 0, 0, 0, 0, 0, 0], preampDb: -6 }],
      ['setEqualizer', parametric],
      ['setEqualizer', null],
    ]);
  });

  it('loads originals through the file reader and transcodes through the stream decoder', () => {
    const { native, engine } = setup();
    engine.load({ ...load, startMs: 42_000, gain: 0.5, media: { transcoded: false } });
    expect(native.calls.at(-1)).toEqual(['load', {
      entryId: 'a', url: 'https://music.test/stream/a', startMs: 42_000, gain: 0.5, autoplay: true,
      cacheKey: null, gapless: null, decoder: 'file', albumRun: false, timing: null,
    }]);
    const gapless = { sampleRate: 48_000, primingFrames: 312, frames: 9_600_000 };
    engine.preload({ entryId: 'b', url: 'https://music.test/stream/b', gain: 1, media: { transcoded: true, gapless } });
    expect(native.preloaded).toMatchObject({ entryId: 'b', decoder: 'stream', startMs: 0, gapless });
    engine.preload(null);
    expect(native.preloaded).toBeNull();
    // From a client that does not say: the file reader, which reads today's transcodes too.
    engine.load({ ...load, entryId: 'c' });
    expect(native.loaded).toMatchObject({ entryId: 'c', decoder: 'file' });
  });

  it('gives the engine the key the streaming cache keeps each stream under', () => {
    const { native, engine } = setup();
    engine.load({ ...load, media: { transcoded: false, cacheKey: 'file-a:original' } });
    expect(native.loaded).toMatchObject({ entryId: 'a', cacheKey: 'file-a:original' });
    engine.preload({ entryId: 'b', url: 'https://music.test/stream/b', gain: 1, media: { transcoded: true, cacheKey: 'file-b:opus_mp4_192' } });
    expect(native.preloaded).toMatchObject({ entryId: 'b', cacheKey: 'file-b:opus_mp4_192' });
  });

  it('loads and preloads original E-AC-3 with the native file decoder', () => {
    const { native, engine } = setup();
    const media = { profile: 'original', mime: 'audio/mp4', codec: 'eac3', transcoded: false } as const;
    engine.load({ ...load, media });
    expect(native.loaded).toMatchObject({ entryId: 'a', decoder: 'file' });
    engine.preload({ entryId: 'b', url: 'https://music.test/stream/b', gain: 1, media });
    expect(native.preloaded).toMatchObject({ entryId: 'b', decoder: 'file' });
  });

  it('loads and autoplays, reporting loading at once, then playing', () => {
    const { native, engine, states } = setup();
    engine.load(load);
    expect(states()).toEqual(['loading']);
    expect(engine.getStatus()).toEqual({ entryId: 'a', state: 'loading', positionMs: 0 });
    native.ready();
    native.deliver();
    expect(states()).toEqual(['loading', 'loading', 'playing']);
    expect(engine.getStatus().state).toBe('playing');
  });

  it('reports a load without a synchronous read, with the route the engine last said', () => {
    const { native, engine, events } = setup();
    native.status = { ...native.status, airPlay: true };
    engine.getStatus();
    const reads = vi.spyOn(native, 'getStatus');
    engine.load({ ...load, startMs: -20 });
    engine.load({ ...load, entryId: 'b', startMs: 4000 });
    expect(reads).not.toHaveBeenCalled();
    expect(events).toEqual([
      { type: 'status', status: { entryId: 'a', state: 'loading', positionMs: 0, airPlay: true } },
      { type: 'status', status: { entryId: 'b', state: 'loading', positionMs: 4000, airPlay: true } },
    ]);
    // As the engine says it once it has the load.
    expect(engine.getStatus()).toEqual(events[1]!.type === 'status' && events[1]!.status);
  });

  it('answers with the last status when the engine cannot be asked in time', () => {
    const logs: string[] = [];
    const native = new FakeNative();
    const engine = new NativeEngine({ native, log: message => logs.push(message) });
    const events: EngineEvent[] = [];
    engine.subscribe(event => events.push(event));
    engine.load(load);
    native.ready();
    expect(engine.getStatus().state).toBe('playing');
    // Android's main thread was busy for 4 seconds: the read throws instead of answering.
    vi.spyOn(native, 'getStatus').mockImplementation(() => { throw new Error('Call to function SquirmyAudioEngine.getStatus has been rejected: timeout'); });
    expect(engine.getStatus()).toEqual({ entryId: 'a', state: 'playing', positionMs: 0 });
    expect(engine.isTryingToPlay()).toBe(false);
    // A status event still reaches the client, checked against the last entry it heard of.
    expect(() => native.deliver()).not.toThrow();
    expect(events.at(-1)).toEqual({ type: 'status', status: { entryId: 'a', state: 'playing', positionMs: 0 } });
    expect(logs[0]).toMatch(/getStatus failed/);
  });

  it('advances the cached status past loading when getStatus times out as playing arrives', () => {
    const logs: string[] = [];
    const native = new FakeNative();
    const engine = new NativeEngine({ native, log: message => logs.push(message) });
    engine.load(load);
    native.ready();
    vi.spyOn(native, 'getStatus').mockImplementation(() => { throw new Error('timeout'); });
    native.deliver();
    expect(engine.getStatus()).toEqual({ entryId: 'a', state: 'playing', positionMs: 0 });
    expect(engine.isTryingToPlay()).toBe(false);
    expect(logs.length).toBeGreaterThan(0);
  });

  it('drops a status for an entry a newer load replaced', () => {
    const { native, engine, events } = setup();
    engine.load(load);
    native.ready();
    engine.load({ ...load, entryId: 'b' });
    native.deliver();
    expect(events.map(event => event.type === 'status' && `${event.status.entryId} ${event.status.state}`)).toEqual(['a loading', 'b loading', 'b loading']);
  });

  it('starts the preload before emitting ended, then reports the new entry', () => {
    const { native, engine, events } = setup();
    engine.load(load);
    engine.preload({ entryId: 'b', url: 'https://music.test/stream/b', gain: 1 });
    native.ready();
    native.deliver();
    events.length = 0;
    let statusAtEnded: string | null = null;
    engine.subscribe(event => {
      if (event.type === 'ended') statusAtEnded = engine.getStatus().entryId;
    });
    native.finish();
    native.deliver();
    expect(events.map(event => event.type)).toEqual(['ended', 'status']);
    expect(events[0]).toEqual({ type: 'ended', entryId: 'a' });
    expect(statusAtEnded).toBe('b');
    expect(engine.getStatus()).toEqual({ entryId: 'b', state: 'playing', positionMs: 0 });
  });

  it('stays on an entry that ended with nothing after it', () => {
    const { native, engine } = setup();
    engine.load(load);
    native.ready();
    native.finish();
    native.deliver();
    expect(engine.getStatus().state).toBe('ended');
  });

  it('says why a stream failed in the words the app uses', () => {
    const { native, engine, events } = setup();
    engine.load(load);
    native.send('error', { entryId: 'a', message: 'Could not connect to the server. (NSURLErrorDomain error -1004.)' });
    native.send('error', { entryId: 'a', message: 'The server answered HTTP 404' });
    native.send('error', { entryId: 'a', message: 'This file’s format can’t be decoded (\'fmt?\')' });
    native.deliver();
    expect(events.flatMap(event => event.type === 'error' ? [event.message] : [])).toEqual([
      'Couldn’t reach the server to play this track.',
      'The server couldn’t find this track.',
      'This track’s file can’t be played.',
    ]);
  });

  it('passes on what the system did, for the app to turn into session commands', () => {
    const { native, onInterrupted, onResumed, log } = setup();
    native.send('interrupted', { entryId: 'a' });
    native.send('resumed', { entryId: 'a' });
    native.send('log', { message: 'a buffering at 1200 ms' });
    native.deliver();
    expect(onInterrupted).toHaveBeenCalledWith('a');
    expect(onResumed).toHaveBeenCalledWith('a');
    expect(log).toHaveBeenCalledWith('a buffering at 1200 ms');
  });

  it('is trying to play only while asked to play and not sounding yet', () => {
    const { native, engine } = setup();
    engine.load({ ...load, autoplay: false });
    expect(engine.isTryingToPlay()).toBe(false);
    engine.load(load);
    expect(engine.isTryingToPlay()).toBe(true);
    native.ready();
    expect(engine.isTryingToPlay()).toBe(false);
    native.status = { ...native.status, state: 'buffering' };
    expect(engine.isTryingToPlay()).toBe(true);
    engine.pause();
    expect(engine.isTryingToPlay()).toBe(false);
  });

  it('forwards transport, gain and holding the session, and keeps gains finite', () => {
    const { native, engine } = setup();
    engine.load(load);
    engine.seek(1_000);
    engine.setGain(Number.NaN);
    engine.setGain(1.4);
    engine.pause();
    engine.play();
    engine.holdAudioSession(true);
    engine.stop();
    expect(native.calls.slice(1)).toEqual([
      ['seek', 1_000], ['setGain', 1], ['setGain', 1.4], ['pause'], ['play'], ['holdAudioSession', true], ['stop'],
    ]);
    expect(engine.getStatus()).toEqual({ entryId: null, state: 'idle' satisfies EngineState, positionMs: 0 });
  });

  it('boosts, behind the engine\'s limiter', () => {
    const { engine } = setup();
    expect(engine.canBoost).toBe(true);
    expect(engine.limiter).toBe(true);
  });

  it('stops listening when disposed', () => {
    const { native, engine, events } = setup();
    expect(native.listenerCount).toBe(6);
    engine.dispose();
    expect(native.listenerCount).toBe(0);
    native.send('ended', { entryId: 'a' });
    native.deliver();
    expect(events).toEqual([]);
  });

  it('forwards playback rate from status events and preserves it across loads', () => {
    const { native, engine, events } = setup();
    native.status = { ...native.status, rate: 1.5 };
    expect(engine.getStatus()).toEqual({ entryId: null, state: 'idle', positionMs: 0, rate: 1.5 });
    engine.load(load);
    expect(events.at(-1)).toEqual({ type: 'status', status: { entryId: 'a', state: 'loading', positionMs: 0, rate: 1.5 } });
    native.status = { entryId: 'a', state: 'playing', positionMs: 500, playing: true, rate: 1.5 };
    native.send('status', native.status);
    native.deliver();
    expect(events.at(-1)).toEqual({ type: 'status', status: { entryId: 'a', state: 'playing', positionMs: 500, rate: 1.5 } });
  });

  it('reads native getStatus once per status event across all synchronous subscribers', () => {
    const { native, engine } = setup();
    engine.load(load);
    native.deliver();

    const reads = vi.spyOn(native, 'getStatus');
    const seen: unknown[] = [];
    engine.subscribe(() => { seen.push(engine.getStatus()); });
    engine.subscribe(() => {
      seen.push(engine.getStatus());
      engine.holdAudioSession(true);
      seen.push(engine.getStatus());
    });
    engine.subscribe(() => { seen.push(engine.isTryingToPlay()); });
    engine.subscribe(() => { seen.push(engine.getStatus()); });

    native.status = { entryId: 'a', state: 'playing', positionMs: 1200, playing: true, airPlay: false, rate: 1 };
    native.send('status', { entryId: 'a', state: 'playing', positionMs: 1000, playing: true, airPlay: false, rate: 1 });
    native.deliver();

    expect(reads).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([
      { entryId: 'a', state: 'playing', positionMs: 1200, airPlay: false, rate: 1 },
      { entryId: 'a', state: 'playing', positionMs: 1200, airPlay: false, rate: 1 },
      { entryId: 'a', state: 'playing', positionMs: 1200, airPlay: false, rate: 1 },
      false,
      { entryId: 'a', state: 'playing', positionMs: 1200, airPlay: false, rate: 1 },
    ]);

    // After the event finishes, reading status asks native again.
    native.status = { ...native.status, positionMs: 1800 };
    expect(engine.getStatus().positionMs).toBe(1800);
    expect(reads).toHaveBeenCalledTimes(2);
  });

  it('reuses the synthetic loading snapshot across load subscribers without reading native getStatus', () => {
    const { native, engine } = setup();
    const reads = vi.spyOn(native, 'getStatus');
    const statuses: unknown[] = [];
    engine.subscribe(() => {
      statuses.push(engine.getStatus());
      statuses.push(engine.isTryingToPlay());
    });
    engine.subscribe(() => { statuses.push(engine.getStatus()); });

    engine.load({ ...load, startMs: 2500 });

    expect(reads).not.toHaveBeenCalled();
    expect(statuses).toEqual([
      { entryId: 'a', state: 'loading', positionMs: 2500 },
      true,
      { entryId: 'a', state: 'loading', positionMs: 2500 },
    ]);
  });

  it('reads native getStatus once across subscribers of an ended event and invalidates after commands', () => {
    const { native, engine } = setup();
    engine.load(load);
    engine.preload({ entryId: 'b', url: 'https://music.test/stream/b', gain: 1 });
    native.ready();
    native.deliver();

    const reads = vi.spyOn(native, 'getStatus');
    const seen: string[] = [];
    engine.subscribe(event => {
      if (event.type !== 'ended') return;
      seen.push(`first:${engine.getStatus().entryId}:${engine.getStatus().state}`);
    });
    engine.subscribe(event => {
      if (event.type !== 'ended') return;
      seen.push(`second:${engine.getStatus().entryId}:${engine.isTryingToPlay()}`);
    });

    native.finish();
    native.deliver();
    // 1 read for the ended event + 1 read for the trailing status event from finish().
    expect(reads).toHaveBeenCalledTimes(2);
    expect(seen).toEqual(['first:b:playing', 'second:b:false']);

    // If a subscriber mutates engine state mid-event, later subscribers read fresh status.
    reads.mockClear();
    const afterMutation: string[] = [];
    engine.subscribe(event => {
      if (event.type === 'status' && event.status.state === 'playing' && event.status.positionMs === 500) {
        afterMutation.push(`before:${engine.getStatus().state}`);
        engine.pause();
      }
    });
    engine.subscribe(event => {
      if (event.type === 'status' && event.status.state === 'playing' && event.status.positionMs === 500) {
        afterMutation.push(`after:${engine.getStatus().state}`);
      }
    });
    native.status = { entryId: 'b', state: 'playing', positionMs: 500, playing: true };
    native.send('status', native.status);
    native.deliver();

    expect(afterMutation).toEqual(['before:playing', 'after:paused']);
    // 1 initial read for status + 1 fresh read after pause() invalidated the snapshot + 1 read for pause's status event.
    expect(reads).toHaveBeenCalledTimes(3);
  });
});
