// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '../test/render';
import { usePhoneScene, type PhoneScene } from './phoneScene';

function setup(hasWindow: boolean) {
  const initial = Promise.withResolvers<boolean>();
  let publish!: (event: { active: boolean }) => void;
  const remove = vi.fn();
  const native: PhoneScene = {
    isActive: () => initial.promise,
    addListener: (_, listener) => {
      publish = listener;
      return { remove };
    },
  };
  const rendered = renderHook(() => usePhoneScene(native, hasWindow));
  return {
    ...rendered, remove,
    resolve: (value: boolean) => act(async () => { initial.resolve(value); }),
    emit: (active: boolean) => act(() => publish({ active })),
  };
}

describe('phone window lifecycle', () => {
  it('leaves a car-only start headless until a phone connects, then preserves the stack on lock', async () => {
    const scene = setup(false);
    await scene.resolve(false);
    expect(scene.result.current).toEqual({ active: false, mounted: false });
    scene.emit(true);
    expect(scene.result.current).toEqual({ active: true, mounted: true });
    scene.emit(false);
    expect(scene.result.current).toEqual({ active: false, mounted: true });
    scene.emit(true);
    expect(scene.result.current.active).toBe(true);
    scene.unmount();
    expect(scene.remove).toHaveBeenCalledOnce();
  });

  it('handles a window attached while the initial state was crossing the bridge', async () => {
    const scene = setup(false);
    scene.emit(true);
    await scene.resolve(false);
    expect(scene.result.current).toEqual({ active: true, mounted: true });
  });

  it('mounts an existing phone window immediately and ignores a stale active reply after lock', async () => {
    const scene = setup(true);
    expect(scene.result.current.mounted).toBe(true);
    scene.emit(false);
    await scene.resolve(true);
    expect(scene.result.current.active).toBe(false);
  });

  it('uses AppState on platforms without the phone module', () => {
    expect(renderHook(() => usePhoneScene(null, false)).result.current).toEqual({ active: undefined, mounted: true });
  });
});
