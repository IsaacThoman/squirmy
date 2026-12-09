// @vitest-environment jsdom
import { act, createElement, StrictMode, type Ref } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useTalkBackFocus } from './useTalkBackFocus';

const accessibility = vi.hoisted(() => ({
  isScreenReaderEnabled: vi.fn<() => Promise<boolean>>(),
  sendAccessibilityEvent: vi.fn(),
}));
vi.mock('react-native', () => ({ AccessibilityInfo: accessibility, Platform: { OS: 'android' } }));

function Control({ visible, focusOnMount }: { visible: boolean; focusOnMount: boolean }) {
  const ref = useTalkBackFocus(visible, focusOnMount);
  return createElement('button', { ref: ref as unknown as Ref<HTMLButtonElement> });
}

const host = document.createElement('div');
let root: ReturnType<typeof createRoot>;
const show = (visible: boolean, focusOnMount = true) => act(async () => {
  root.render(createElement(StrictMode, {}, createElement(Control, { visible, focusOnMount })));
});

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  accessibility.isScreenReaderEnabled.mockResolvedValue(true);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it('focuses the opened heading once, including under Strict Mode', async () => {
  await show(true);
  await show(true);
  expect(accessibility.sendAccessibilityEvent.mock.calls).toEqual([[host.firstChild, 'focus']]);
});

it('restores the mini-player on collapse without taking focus on startup', async () => {
  await show(true, false);
  expect(accessibility.sendAccessibilityEvent).not.toHaveBeenCalled();
  await show(false, false);
  await show(true, false);
  expect(accessibility.sendAccessibilityEvent.mock.calls).toEqual([[host.firstChild, 'focus']]);
});

it('ignores a late screen-reader response after a sheet closes', async () => {
  const reader = Promise.withResolvers<boolean>();
  accessibility.isScreenReaderEnabled.mockReturnValue(reader.promise);
  await show(true);
  await show(false);
  reader.resolve(true);
  await reader.promise;
  expect(accessibility.sendAccessibilityEvent).not.toHaveBeenCalled();
});
