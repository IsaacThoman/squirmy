import { expect, it, vi } from 'vitest';
import { nativeVisualizer } from './index';

const platform = vi.hoisted(() => ({ OS: 'ios', isTV: false }));
const requireView = vi.hoisted(() => vi.fn(() => () => null));
vi.mock('react-native', () => ({ Platform: platform }));
vi.mock('expo', () => ({
  requireOptionalNativeModule: () => ({ readVisualizer: vi.fn() }),
  requireNativeView: requireView,
}));

it('only offers the visualizer on Apple TV, even with the renderer installed on phones', () => {
  for (const os of ['ios', 'android']) {
    platform.OS = os;
    expect(nativeVisualizer()).toBeNull();
  }
  expect(requireView).not.toHaveBeenCalled();
  platform.OS = 'ios';
  platform.isTV = true;
  expect(nativeVisualizer()).toBeTypeOf('function');
  expect(requireView).toHaveBeenCalledWith('SquirmyAudioEngine', 'VisualizerView');
});
