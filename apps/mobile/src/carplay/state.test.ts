import { expect, it, vi } from 'vitest';
import { getCarPlayState, subscribeCarPlay, type CarPlayState } from './state';

it('publishes bridge startup to early subscribers and ignores a stale async snapshot', async () => {
  const initial = getCarPlayState();
  expect(initial.maximumImageRowItems).toBe(0);
  const focus = vi.fn();
  const unsubscribe = subscribeCarPlay(() => focus(getCarPlayState().active));
  const remove = vi.fn();
  const snapshot = Promise.withResolvers<CarPlayState>();
  const connected = { ...initial, connected: true, active: true, generation: 1 };
  let emit!: (state: CarPlayState) => void;
  const native = {
    getInitialState: () => connected,
    getState: () => snapshot.promise,
    addListener: vi.fn((_name: string, listener: typeof emit) => {
      emit = listener;
      return { remove };
    }),
  };
  vi.doMock('expo', () => ({ requireOptionalNativeModule: () => native }));
  try {
    await import('./bridge');
    expect(native.addListener).toHaveBeenCalledExactlyOnceWith('onStateChange', expect.any(Function));
    emit({ ...connected });
    expect(focus).toHaveBeenCalledExactlyOnceWith(true);
    emit({ ...connected, maximumHeaderActions: 2 });
    expect(focus).toHaveBeenCalledTimes(2);
    snapshot.resolve(initial);
    await snapshot.promise;
    expect(getCarPlayState()).toEqual({ ...connected, maximumHeaderActions: 2 });
  } finally {
    unsubscribe();
    vi.doUnmock('expo');
  }
  expect(remove).toHaveBeenCalledOnce();
});
