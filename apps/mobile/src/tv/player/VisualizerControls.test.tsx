// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { Animated } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';
import { VisualizerControls } from './VisualizerControls';

type Remote = (event: { eventType: string; eventKeyAction?: number }) => void;
const state = vi.hoisted(() => ({ step: vi.fn(), remote: null as Remote | null }));

vi.mock('react-native', () => {
  const Box = ({ children }: { children: ReactNode }) => <div>{children}</div>;
  return {
    View: Box, Text: Box, TVFocusGuideView: Box, Animated: { View: Box }, StyleSheet: { create: (s: unknown) => s },
    useTVEventHandler: (callback: Remote) => { state.remote = callback; },
  };
});
vi.mock('../../ui', () => ({ Icon: () => null }));
vi.mock('../../player/Visualizer', () => ({ ScopeLegend: () => <span>Signal details</span> }));
vi.mock('../../player/visualizerSettings', () => ({ stepVisualizer: state.step }));
vi.mock('../Focusable', () => ({
  Focusable: ({ onFocusChange, onPress, children }: {
    onFocusChange: (on: boolean) => void; onPress: () => void; children: (focus: { focused: boolean }) => ReactNode;
  }) => <button onFocus={() => onFocusChange(true)} onBlur={() => onFocusChange(false)} onClick={onPress}>
    {children({ focused: true })}
  </button>,
}));

afterEach(cleanup);

it('changes mode once per press or swipe, only when the selector is focused and the controls are awake', () => {
  let awake = true;
  const props = { track: undefined, mode: 2, lyrics: false, awake: () => awake, opacity: {} as Animated.Value };
  const view = render(<VisualizerControls {...props} live />);
  const selector = view.getByRole('button', { name: 'Studio Scope' });
  expect(view.getByText('Signal details')).toBeTruthy();
  state.remote?.({ eventType: 'right' });
  fireEvent.focus(selector);
  state.remote?.({ eventType: 'right', eventKeyAction: 0 });
  state.remote?.({ eventType: 'right', eventKeyAction: 1 });
  state.remote?.({ eventType: 'swipeLeft' });
  fireEvent.click(selector);
  awake = false;
  state.remote?.({ eventType: 'left' });
  awake = true;
  view.rerender(<VisualizerControls {...props} live={false} />);
  state.remote?.({ eventType: 'left' });
  view.rerender(<VisualizerControls {...props} live />);
  fireEvent.blur(selector);
  state.remote?.({ eventType: 'left' });
  expect(state.step.mock.calls).toEqual([[1], [-1], [1]]);
});
