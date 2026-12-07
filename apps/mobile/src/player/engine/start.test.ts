import { beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({
  native: {
    start: vi.fn(async () => {}),
    getStatus: vi.fn(() => ({ entryId: null, state: 'idle', playing: false, positionMs: 0 })),
    probeCodecs: vi.fn(() => ['flac', 'aac', 'eac3']),
    addListener: () => ({ remove: () => undefined }),
  },
  module: null as object | null,
}));

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
vi.mock('../../../modules/now-playing', () => ({ default: null }));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  fake.module = fake.native;
  fake.native.start.mockImplementation(async () => {});
  vi.doMock('../../../modules/audio-engine', () => ({ default: fake.module }));
});

describe('starting the engine', () => {
  it('starts the native engine off the JavaScript thread, without a synchronous call', async () => {
    const { startEngine, createPlayerEngine, NativeEngine, playbackRequest, supportedCodecs } = await import('./index');
    await expect(startEngine()).resolves.toBe(true);
    expect(fake.native.start).toHaveBeenCalledOnce();
    expect(fake.native.getStatus).not.toHaveBeenCalled();
    expect(createPlayerEngine()).toBeInstanceOf(NativeEngine);
    expect(playbackRequest()).toEqual({ codecs: 'flac,aac,eac3', containers: 'fmp4', engine: 'native' });
    expect([...supportedCodecs()]).toEqual(['flac', 'aac', 'eac3']);
  });

  it('reports failure when the native engine fails to start', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    fake.native.start.mockImplementation(async () => { throw new Error('no engine'); });
    const { startEngine } = await import('./index');
    await expect(startEngine()).resolves.toBe(false);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it('reports failure when start throws synchronously', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    fake.native.start.mockImplementation(() => { throw new Error('missing'); });
    const { startEngine } = await import('./index');
    await expect(startEngine()).resolves.toBe(false);
    warn.mockRestore();
  });

  it('handles a build without the native module', async () => {
    fake.module = null;
    vi.doMock('../../../modules/audio-engine', () => ({ default: fake.module }));
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const engine = await import('./index');
    await expect(engine.startEngine()).resolves.toBe(false);
    expect(() => engine.createPlayerEngine()).toThrow(/native audio engine is not available/i);
    expect(fake.native.start).not.toHaveBeenCalled();
    info.mockRestore();
  });
});
