// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({
  outputs: [{ type: 'BluetoothA2DPOutput', name: 'Isa’s AirPods Pro' }] as { type: string; name: string; uid?: string }[],
  routeListeners: new Set<() => void>(),
  appListeners: new Set<(state: string) => void>(),
  hasSymbol: vi.fn((_name: string) => true),
  addRouteListener: vi.fn((_event: string, listener: () => void) => {
    fake.routeListeners.add(listener);
    return { remove: () => { fake.routeListeners.delete(listener); } };
  }),
  addAppListener: vi.fn((_event: string, listener: (state: string) => void) => {
    fake.appListeners.add(listener);
    return { remove: () => { fake.appListeners.delete(listener); } };
  }),
}));

vi.mock('../../modules/now-playing', () => ({
  default: {
    currentOutputs: () => fake.outputs,
    hasSymbol: (name: string) => fake.hasSymbol(name),
    addListener: (event: string, listener: () => void) => fake.addRouteListener(event, listener),
  },
}));

vi.mock('react-native', () => ({
  AppState: {
    addEventListener: (event: string, listener: (state: string) => void) => fake.addAppListener(event, listener),
  },
  Platform: { isTV: false },
}));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.resetModules();
  fake.outputs = [{ type: 'BluetoothA2DPOutput', name: 'Isa’s AirPods Pro' }];
  fake.routeListeners.clear();
  fake.appListeners.clear();
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useAudioRoute', () => {
  it('switches EQ on a different Bluetooth UID even with the same name, and reads the speaker on return', async () => {
    const { followOutputPort } = await import('./useAudioRoute');
    const apply = vi.fn();
    fake.outputs = [{ type: 'BluetoothA2DPOutput', name: 'Stereo', uid: 'a' }];
    const stop = followOutputPort(apply);
    expect(apply).toHaveBeenLastCalledWith({ uid: 'a', name: 'Stereo', icon: 'headphones' });
    fake.outputs = [{ ...fake.outputs[0], uid: 'b' }];
    for (const listener of fake.routeListeners) listener();
    expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({ uid: 'b' }));
    fake.outputs = [{ type: 'Speaker', name: 'Speaker', uid: 'built-in' }];
    for (const listener of fake.appListeners) listener('active');
    expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({ uid: 'built-in' }));
    fake.outputs = [{ type: 'BluetoothA2DPOutput', name: 'Stereo' }];
    for (const listener of fake.routeListeners) listener();
    expect(apply).toHaveBeenLastCalledWith(null);
    stop();
    expect(fake.routeListeners.size).toBe(0);
  });

  it('shares a single native listener across consumers, caches symbol lookups, and skips unchanged updates', async () => {
    const { useAudioRoute } = await import('./useAudioRoute');
    let rendersA = 0;
    let rendersB = 0;
    let latestA: ReturnType<typeof useAudioRoute> = null;
    let latestB: ReturnType<typeof useAudioRoute> = null;

    function ConsumerA() {
      rendersA++;
      latestA = useAudioRoute();
      return null;
    }
    function ConsumerB() {
      rendersB++;
      latestB = useAudioRoute();
      return null;
    }

    const root = createRoot(document.createElement('div'));
    try {
      await act(async () => root.render(<><ConsumerA /><ConsumerB /></>));
      expect(fake.addRouteListener).toHaveBeenCalledTimes(1);
      expect(fake.addAppListener).toHaveBeenCalledTimes(1);
      expect(latestA).toEqual({ icon: 'airpods.pro', name: 'Isa’s AirPods Pro' });
      expect(latestB).toBe(latestA);
      const symbolCalls = fake.hasSymbol.mock.calls.length;
      expect(symbolCalls).toBeGreaterThan(0);

      // Firing an unchanged route event must not re-render consumers or re-check cached symbols.
      const beforeA = rendersA;
      const beforeB = rendersB;
      await act(async () => {
        for (const listener of fake.routeListeners) listener();
      });
      expect(rendersA).toBe(beforeA);
      expect(rendersB).toBe(beforeB);
      expect(fake.hasSymbol.mock.calls.length).toBe(symbolCalls);

      // Switching to a different output notifies all consumers once.
      fake.outputs = [{ type: 'BluetoothA2DPOutput', name: 'AirPods Max' }];
      await act(async () => {
        for (const listener of fake.routeListeners) listener();
      });
      expect(latestA).toEqual({ icon: 'airpods.max', name: 'AirPods Max' });
      expect(latestB).toBe(latestA);
      expect(rendersA).toBe(beforeA + 1);
      expect(rendersB).toBe(beforeB + 1);
    } finally {
      act(() => root.unmount());
    }
    expect(fake.routeListeners.size).toBe(0);
    expect(fake.appListeners.size).toBe(0);
  });
});
