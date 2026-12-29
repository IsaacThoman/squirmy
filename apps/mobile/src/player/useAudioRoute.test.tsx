// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({
  outputs: [{ type: 'BluetoothA2DPOutput', name: 'Isa’s AirPods Pro' }] as { type: string; name: string; uid?: string }[],
  outputsAsync: null as (() => Promise<{ type: string; name: string; uid?: string }[]>) | null,
  isTV: false,
  storage: new Map<string, unknown>(),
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

vi.mock('../data/accountStorage', () => ({
  accountItem: (name: string, account: string) => ({
    read: () => fake.storage.get(name + account) ?? null,
    writeAsync: (value: unknown) => fake.storage.set(name + account, value),
  }),
}));

vi.mock('../../modules/now-playing', () => ({
  default: {
    currentOutputs: () => fake.outputs,
    get currentOutputsAsync() {
      return fake.outputsAsync ?? undefined;
    },
    hasSymbol: (name: string) => fake.hasSymbol(name),
    addListener: (event: string, listener: () => void) => fake.addRouteListener(event, listener),
  },
}));

vi.mock('react-native', () => ({
  AppState: {
    addEventListener: (event: string, listener: (state: string) => void) => fake.addAppListener(event, listener),
  },
  Platform: {
    OS: 'ios',
    get isTV() {
      return fake.isTV;
    },
  },
}));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.resetModules();
  fake.outputs = [{ type: 'BluetoothA2DPOutput', name: 'Isa’s AirPods Pro' }];
  fake.outputsAsync = null;
  fake.isTV = false;
  fake.storage.clear();
  fake.routeListeners.clear();
  fake.appListeners.clear();
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useAudioRoute', () => {
  it.each(['resolved', 'rejected'])('reads the final CarPlay port after a burst during a %s request', async result => {
    const { followOutputPort, useAudioRoute } = await import('./useAudioRoute');
    const first = Promise.withResolvers<typeof fake.outputs>();
    const car = [{ type: 'CarAudio', name: 'Stereo', uid: 'car' }];
    const read = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue(car);
    fake.outputsAsync = read;
    const apply = vi.fn();
    const stop = followOutputPort(apply);
    let route: ReturnType<typeof useAudioRoute> = null;
    function Consumer() {
      route = useAudioRoute();
      return null;
    }
    const root = createRoot(document.createElement('div'));
    try {
      await act(async () => root.render(<Consumer />));
      for (const listener of fake.routeListeners) {
        listener();
        listener();
      }
      expect(read).toHaveBeenCalledTimes(1);
      await act(async () => {
        if (result === 'rejected') first.reject(new Error('route unavailable'));
        else first.resolve([{ type: 'BluetoothA2DPOutput', name: 'Stereo', uid: 'bt' }]);
      });
      expect(read).toHaveBeenCalledTimes(2);
      expect(apply).toHaveBeenCalledTimes(1);
      expect(apply).toHaveBeenCalledWith({ uid: 'car', name: 'Stereo', icon: 'car.fill' });
      expect(route).toEqual({ name: 'Stereo', icon: 'car.fill' });
    } finally {
      act(() => root.unmount());
      stop();
    }
  });

  it('ignores a late route from an old subscription and delivers an unchanged port on resubscribe', async () => {
    const { followOutputPort } = await import('./useAudioRoute');
    const stale = Promise.withResolvers<typeof fake.outputs>();
    const car = [{ type: 'CarAudio', name: 'Stereo', uid: 'car' }];
    fake.outputsAsync = vi.fn().mockReturnValueOnce(stale.promise).mockResolvedValue(car);
    const old = vi.fn();
    followOutputPort(old)();
    const apply = vi.fn();
    const stop = followOutputPort(apply);
    await act(async () => {});
    await act(async () => stale.resolve(fake.outputs));
    expect(old).not.toHaveBeenCalled();
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith(expect.objectContaining({ uid: 'car' }));
    stop();
    const stopAgain = followOutputPort(apply);
    await act(async () => {});
    expect(apply).toHaveBeenCalledTimes(2);
    stopAgain();
  });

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

  it('overlays a saved output custom icon and name, updates reactively on save/forget, and skips unrelated EQ changes', async () => {
    const { useAudioRoute } = await import('./useAudioRoute');
    const { connectEqualizer, forgetOutput, saveOutput } = await import('./engine/equalizerStore');
    const { chooseEqualizer, defaultEqualizer } = await import('./engine/equalizer');

    fake.outputs = [{ type: 'AirPlay', name: 'Kitchen', uid: 'airplay-1' }];
    connectEqualizer('user-a');

    let renders = 0;
    let latest: ReturnType<typeof useAudioRoute> = null;
    function Consumer() {
      renders++;
      latest = useAudioRoute();
      return null;
    }

    const root = createRoot(document.createElement('div'));
    try {
      await act(async () => root.render(<Consumer />));
      expect(latest).toEqual({ icon: 'airplay.audio', name: 'Kitchen' });

      // Saving a custom speaker icon and name updates consumers immediately without a route change.
      const beforeSave = renders;
      await act(async () => {
        saveOutput({
          uid: 'airplay-1',
          icon: 'hifispeaker.fill',
          name: 'Living Room Speaker',
          color: '#7052BE',
          setting: defaultEqualizer,
        });
      });
      expect(latest).toEqual({ icon: 'hifispeaker.fill', name: 'Living Room Speaker' });
      expect(renders).toBe(beforeSave + 1);
      const savedRef = latest;

      // Changing only the EQ preset or color (or editing another device) keeps the snapshot reference and skips re-renders.
      const beforeNoop = renders;
      await act(async () => {
        saveOutput({
          uid: 'airplay-1',
          icon: 'hifispeaker.fill',
          name: 'Living Room Speaker',
          color: '#138370',
          setting: chooseEqualizer(defaultEqualizer, 'vocal'),
        });
        saveOutput({
          uid: 'other-device',
          icon: 'car.fill',
          name: 'Car',
          color: '#BE406C',
          setting: defaultEqualizer,
        });
      });
      expect(latest).toBe(savedRef);
      expect(renders).toBe(beforeNoop);

      // Blank saved name/icon falls back to the OS route's name/icon.
      await act(async () => {
        saveOutput({
          uid: 'airplay-1',
          icon: 'hifispeaker.2.fill',
          name: '   ',
          color: '#138370',
          setting: defaultEqualizer,
        });
      });
      expect(latest).toEqual({ icon: 'hifispeaker.2.fill', name: 'Kitchen' });

      // Switching accounts reflects the other account's saved outputs (none -> OS route).
      await act(async () => connectEqualizer('user-b'));
      expect(latest).toEqual({ icon: 'airplay.audio', name: 'Kitchen' });
      await act(async () => connectEqualizer('user-a'));
      expect(latest).toEqual({ icon: 'hifispeaker.2.fill', name: 'Kitchen' });

      // Forgetting the saved output restores the OS route icon and name reactively.
      await act(async () => forgetOutput('airplay-1'));
      expect(latest).toEqual({ icon: 'airplay.audio', name: 'Kitchen' });
    } finally {
      act(() => root.unmount());
    }
    expect(fake.routeListeners.size).toBe(0);
    expect(fake.appListeners.size).toBe(0);
  });

  it('keeps useAudioRoute null on the built-in speaker even if saved in equalizerStore', async () => {
    const { useAudioRoute } = await import('./useAudioRoute');
    const { connectEqualizer, forgetOutput, saveOutput } = await import('./engine/equalizerStore');
    const { defaultEqualizer } = await import('./engine/equalizer');

    fake.outputs = [{ type: 'Speaker', name: 'Speaker', uid: 'built-in' }];
    connectEqualizer('speaker-user');
    saveOutput({
      uid: 'built-in',
      icon: 'hifispeaker.fill',
      name: 'My Phone',
      color: '#7052BE',
      setting: defaultEqualizer,
    });

    let renders = 0;
    let latest: ReturnType<typeof useAudioRoute> = null;
    function Consumer() {
      renders++;
      latest = useAudioRoute();
      return null;
    }

    const root = createRoot(document.createElement('div'));
    try {
      await act(async () => root.render(<Consumer />));
      expect(latest).toBeNull();
      const before = renders;

      await act(async () => {
        saveOutput({
          uid: 'built-in',
          icon: 'radio.fill',
          name: 'Desk Phone',
          color: '#276CC6',
          setting: defaultEqualizer,
        });
        forgetOutput('built-in');
      });
      expect(latest).toBeNull();
      expect(renders).toBe(before);
    } finally {
      act(() => root.unmount());
    }
  });

  it('keeps followOutputPort reporting the raw OS route icon and name without looping on equalizer updates', async () => {
    const { followOutputPort, useAudioRoute } = await import('./useAudioRoute');
    const { connectEqualizer, saveOutput, setOutputPort } = await import('./engine/equalizerStore');
    const { defaultEqualizer } = await import('./engine/equalizer');

    fake.outputs = [{ type: 'AirPlay', name: 'Kitchen', uid: 'airplay-1' }];
    connectEqualizer('port-user');

    const apply = vi.fn((port) => setOutputPort(port));
    const stop = followOutputPort(apply);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenLastCalledWith({ uid: 'airplay-1', icon: 'airplay.audio', name: 'Kitchen' });

    let latest: ReturnType<typeof useAudioRoute> = null;
    function Consumer() {
      latest = useAudioRoute();
      return null;
    }

    const root = createRoot(document.createElement('div'));
    try {
      await act(async () => root.render(<Consumer />));
      expect(latest).toEqual({ icon: 'airplay.audio', name: 'Kitchen' });

      await act(async () => {
        saveOutput({
          uid: 'airplay-1',
          icon: 'hifispeaker.fill',
          name: 'Kitchen Speaker',
          color: '#7052BE',
          setting: defaultEqualizer,
        });
      });

      // Consumers see the custom icon and name, while followOutputPort never re-fires with the custom values.
      expect(latest).toEqual({ icon: 'hifispeaker.fill', name: 'Kitchen Speaker' });
      expect(apply).toHaveBeenCalledTimes(1);

      // Switching to another AirPlay UID updates both followOutputPort (raw OS port) and useAudioRoute (unsaved OS route).
      fake.outputs = [{ type: 'AirPlay', name: 'Kitchen', uid: 'airplay-2' }];
      await act(async () => {
        for (const listener of fake.routeListeners) listener();
      });
      expect(apply).toHaveBeenCalledTimes(2);
      expect(apply).toHaveBeenLastCalledWith({ uid: 'airplay-2', icon: 'airplay.audio', name: 'Kitchen' });
      expect(latest).toEqual({ icon: 'airplay.audio', name: 'Kitchen' });
    } finally {
      act(() => root.unmount());
      stop();
    }
    expect(fake.routeListeners.size).toBe(0);
    expect(fake.appListeners.size).toBe(0);
  });

  it.each(['route change', 'app activation'])('refreshes a shared Apple TV read after %s', async event => {
    fake.isTV = true;
    const initial = Promise.withResolvers<typeof fake.outputs>();
    fake.outputsAsync = vi.fn<() => Promise<typeof fake.outputs>>()
      .mockReturnValueOnce(initial.promise)
      .mockResolvedValue([{ type: 'AirPlay', name: 'Kitchen' }]);
    const { useAudioRoute } = await import('./useAudioRoute');
    function Consumer() {
      return <span>{useAudioRoute()?.name}</span>;
    }

    const host = document.createElement('div');
    const root = createRoot(host);
    const names = () => Array.from(host.children, child => child.textContent);
    try {
      await act(async () => root.render(<><Consumer /><Consumer /></>));
      expect(fake.outputsAsync).toHaveBeenCalledTimes(1);
      await act(async () => {
        if (event === 'route change') {
          for (const listener of fake.routeListeners) listener();
        } else {
          for (const listener of fake.appListeners) listener('active');
        }
      });
      expect(fake.outputsAsync).toHaveBeenCalledTimes(1);
      await act(async () => initial.resolve([{ type: 'HDMI', name: 'TV' }]));
      expect(fake.outputsAsync).toHaveBeenCalledTimes(2);
      expect(names()).toEqual(['Kitchen', 'Kitchen']);
    } finally {
      act(() => root.unmount());
    }
  });

  it('resolves saved output customizations through currentOutputsAsync and ignores saved outputs on Apple TV', async () => {
    const { useAudioRoute } = await import('./useAudioRoute');
    const { connectEqualizer, saveOutput } = await import('./engine/equalizerStore');
    const { defaultEqualizer } = await import('./engine/equalizer');

    connectEqualizer('async-user');
    saveOutput({
      uid: 'airplay-1',
      icon: 'hifispeaker.fill',
      name: 'Studio Monitors',
      color: '#7052BE',
      setting: defaultEqualizer,
    });

    let resolveOutputs!: (outputs: { type: string; name: string; uid?: string }[]) => void;
    fake.outputsAsync = () => new Promise(resolve => { resolveOutputs = resolve; });

    let latest: ReturnType<typeof useAudioRoute> = null;
    function Consumer() {
      latest = useAudioRoute();
      return null;
    }

    const root = createRoot(document.createElement('div'));
    try {
      await act(async () => root.render(<Consumer />));
      expect(latest).toBeNull();

      await act(async () => {
        resolveOutputs([{ type: 'AirPlay', name: 'Kitchen', uid: 'airplay-1' }]);
      });
      expect(latest).toEqual({ icon: 'hifispeaker.fill', name: 'Studio Monitors' });
    } finally {
      act(() => root.unmount());
    }

    // On Apple TV there is no port UID, so saved outputs never override the TV audio route.
    vi.resetModules();
    fake.isTV = true;
    fake.outputsAsync = null;
    fake.outputs = [{ type: 'AirPlay', name: 'Kitchen', uid: 'airplay-1' }];
    const tvRoute = await import('./useAudioRoute');
    const tvEq = await import('./engine/equalizerStore');
    tvEq.connectEqualizer('async-user');

    let tvLatest: ReturnType<typeof tvRoute.useAudioRoute> = null;
    function TvConsumer() {
      tvLatest = tvRoute.useAudioRoute();
      return null;
    }

    const tvRoot = createRoot(document.createElement('div'));
    try {
      await act(async () => tvRoot.render(<TvConsumer />));
      expect(tvLatest).toEqual({ icon: 'airplay.audio', name: 'Kitchen' });
    } finally {
      act(() => tvRoot.unmount());
    }
  });
});
