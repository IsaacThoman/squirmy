import { afterEach, describe, expect, it, vi } from 'vitest';
import { launchCheckFile, runLaunchCheck } from './launchCheck';

const state = vi.hoisted(() => ({
  module: { launchCheck: true, getStatus: () => ({ state: 'idle' }) } as { launchCheck?: boolean; getStatus(): { state: string } } | null,
  engine: 'native' as 'native' | 'classic',
  written: [] as { name: string; content: string }[],
}));

vi.mock('../../../modules/audio-engine', () => ({ get default() { return state.module; } }));
vi.mock('.', () => ({ runningEngine: () => state.engine }));
vi.mock('expo-file-system', () => ({
  Paths: { document: 'documents' },
  File: class {
    constructor(_directory: string, private readonly name: string) {}
    writeSync(content: string) { state.written.push({ name: this.name, content }); }
  },
}));

afterEach(() => {
  state.module = { launchCheck: true, getStatus: () => ({ state: 'idle' }) };
  state.engine = 'native';
  state.written = [];
});

describe('launch check', () => {
  it('does nothing in a normal launch', () => {
    state.module = { launchCheck: false, getStatus: () => { throw new Error('the engine was started'); } };
    runLaunchCheck();
    state.module = null;
    runLaunchCheck();
    expect(state.written).toEqual([]);
  });

  it('starts the native engine and writes what runs', () => {
    const getStatus = vi.fn(() => ({ state: 'idle' }));
    state.module = { launchCheck: true, getStatus };
    runLaunchCheck();
    expect(getStatus).toHaveBeenCalled();
    expect(state.written).toEqual([{ name: launchCheckFile, content: JSON.stringify({ engine: 'native', state: 'idle' }) }]);
  });

  it('writes the classic engine when the native one did not start', () => {
    state.engine = 'classic';
    runLaunchCheck();
    expect(JSON.parse(state.written[0]!.content)).toEqual({ engine: 'classic', state: null });
  });
});
