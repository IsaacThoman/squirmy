import { beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({
  stored: 'native' as 'native' | 'classic',
  native: {
    start: vi.fn(async () => {}),
    getStatus: vi.fn(() => ({ entryId: null, state: 'idle', playing: false, positionMs: 0 })),
    probeCodecs: vi.fn(() => ['flac', 'aac']),
    addListener: () => ({ remove: () => undefined }),
  },
  module: null as object | null,
}));

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
vi.mock('expo-audio', () => ({ createAudioPlayer: vi.fn(), setAudioModeAsync: vi.fn(async () => {}) }));
vi.mock('../../../modules/now-playing', () => ({ default: null }));
vi.mock('./setting', () => ({ storedEngine: () => fake.stored }));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  fake.stored = 'native';
  fake.module = fake.native;
  fake.native.start.mockImplementation(async () => {});
  vi.doMock('../../../modules/audio-engine', () => ({ default: fake.module }));
});

describe('starting the engine', () => {
  it('starts the native engine off the JavaScript thread, without a synchronous call', async () => {
    const { runningEngine, startEngine, createPlayerEngine, NativeEngine } = await import('./index');
    expect(runningEngine()).toBe('native');
    expect(fake.native.start).toHaveBeenCalledOnce();
    expect(fake.native.getStatus).not.toHaveBeenCalled();
    await expect(startEngine()).resolves.toBe('native');
    expect(fake.native.start).toHaveBeenCalledOnce();
    expect(createPlayerEngine({}, await startEngine())).toBeInstanceOf(NativeEngine);
  });

  it('plays with the classic engine when the native one fails to start', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    fake.native.start.mockImplementation(async () => { throw new Error('no engine'); });
    const { runningEngine, startEngine, createPlayerEngine, ExpoAudioEngine, playbackRequest } = await import('./index');
    await expect(startEngine()).resolves.toBe('classic');
    expect(runningEngine()).toBe('classic');
    expect(createPlayerEngine({}, await startEngine())).toBeInstanceOf(ExpoAudioEngine);
    expect(playbackRequest().engine).toBeUndefined();
    expect(fake.native.probeCodecs).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it('asks the server for the classic engine once a native start that was under way fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let fail: (error: Error) => void = () => undefined;
    fake.native.start.mockImplementation(() => new Promise<void>((_, reject) => { fail = reject; }));
    const { runningEngine, startEngine, playbackRequest } = await import('./index');
    expect(runningEngine()).toBe('native');
    expect(playbackRequest().engine).toBe('native');
    fail(new Error('no engine'));
    await expect(startEngine()).resolves.toBe('classic');
    expect(playbackRequest().engine).toBeUndefined();
    warn.mockRestore();
  });

  it('falls back when the start throws at once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    fake.native.start.mockImplementation(() => { throw new Error('missing'); });
    const { startEngine } = await import('./index');
    await expect(startEngine()).resolves.toBe('classic');
    warn.mockRestore();
  });

  it('never starts the native engine for the classic setting or a build without it', async () => {
    fake.stored = 'classic';
    let engine = await import('./index');
    await expect(engine.startEngine()).resolves.toBe('classic');
    vi.resetModules();
    fake.stored = 'native';
    fake.module = null;
    vi.doMock('../../../modules/audio-engine', () => ({ default: fake.module }));
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    engine = await import('./index');
    expect(engine.runningEngine()).toBe('classic');
    await expect(engine.startEngine()).resolves.toBe('classic');
    expect(fake.native.start).not.toHaveBeenCalled();
    info.mockRestore();
  });
});
