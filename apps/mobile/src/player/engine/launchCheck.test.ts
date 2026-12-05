import { afterEach, describe, expect, it, vi } from 'vitest';
import { launchCheckFile, runLaunchCheck } from './launchCheck';

const state = vi.hoisted(() => ({
  module: { launchCheck: true, getStatus: () => ({ state: 'idle' }) } as { launchCheck?: boolean; getStatus(): { state: string } } | null,
  started: true,
  written: [] as { name: string; content: string }[],
}));

vi.mock('../../../modules/audio-engine', () => ({ get default() { return state.module; } }));
vi.mock('.', () => ({ startEngine: async () => state.started }));
vi.mock('expo-file-system', () => ({
  Paths: { document: 'documents' },
  File: class {
    constructor(_directory: string, private readonly name: string) {}
    writeSync(content: string) { state.written.push({ name: this.name, content }); }
  },
}));

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

afterEach(() => {
  state.module = { launchCheck: true, getStatus: () => ({ state: 'idle' }) };
  state.started = true;
  state.written = [];
});

describe('launch check', () => {
  it('does nothing in a normal launch', async () => {
    state.module = { launchCheck: false, getStatus: () => { throw new Error('the engine was started'); } };
    runLaunchCheck();
    state.module = null;
    runLaunchCheck();
    await settle();
    expect(state.written).toEqual([]);
  });

  it('starts the native engine and writes what runs', async () => {
    const getStatus = vi.fn(() => ({ state: 'idle' }));
    state.module = { launchCheck: true, getStatus };
    runLaunchCheck();
    expect(state.written).toEqual([]);
    await settle();
    expect(getStatus).toHaveBeenCalled();
    expect(state.written).toEqual([{ name: launchCheckFile, content: JSON.stringify({ engine: 'native', state: 'idle' }) }]);
  });

  it('writes failed when the native engine did not start', async () => {
    state.started = false;
    runLaunchCheck();
    await settle();
    expect(JSON.parse(state.written[0]!.content)).toEqual({ engine: 'failed', state: null });
  });
});
