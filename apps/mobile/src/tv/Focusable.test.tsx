// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { createElement, type ReactNode, type Ref } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

const layout = vi.hoisted(() => ({ measure: (_event: { nativeEvent: { lines: unknown[] } }) => {} }));

vi.mock('react-native', () => {
  type Children = { children?: ReactNode };
  const view = ({ children }: Children) => createElement('div', null, children);
  return {
    Animated: {
      Value: class { stopAnimation() {} },
      View: view,
      spring: () => ({ start() {} }),
    },
    StyleSheet: { create: <T,>(styles: T) => styles },
    View: view,
    Text: ({ children, onTextLayout, numberOfLines }: Children & { onTextLayout?: typeof layout.measure; numberOfLines?: number }) => {
      if (onTextLayout) {
        if (!numberOfLines) layout.measure = onTextLayout;
        return null;
      }
      return createElement('span', null, children);
    },
    Pressable: ({ children, ref, focusable, hasTVPreferredFocus, onFocus, onPress }: Children & {
      ref?: Ref<HTMLButtonElement>; focusable?: boolean; hasTVPreferredFocus?: boolean; onFocus?: () => void; onPress?: () => void;
    }) => createElement('button', { ref, tabIndex: focusable ? 0 : -1, 'data-preferred': hasTVPreferredFocus, onFocus, onClick: onPress }, children),
    Modal: ({ children, onRequestClose }: Children & { onRequestClose: () => void }) =>
      createElement('div', { role: 'dialog', onKeyDown: onRequestClose }, children),
    TVTextScrollView: ({ children }: Children) => createElement('div', { role: 'region' }, children),
  };
});

vi.mock('../../modules/tv-menu', () => ({ nativeTVButton: () => null }));
vi.mock('../ui', () => ({ Icon: () => null }));

import { Button } from './Button';
import { Focusable, focusMemory } from './Focusable';
import { TextCard } from './TextCard';

afterEach(() => {
  cleanup();
  focusMemory.last = null;
  focusMemory.restoring = null;
});

it('removes a disabled button from preferred and directional focus', () => {
  const screen = render(createElement(Button, { label: 'Server', hasTVPreferredFocus: true, disabled: true, onPress: vi.fn() }));
  const button = screen.getByRole('button');
  expect(button.tabIndex).toBe(-1);
  expect(button.dataset.preferred).toBe('false');
});

it('drops focus and sidebar memory if a focused control becomes disabled without a blur event', () => {
  const control = (disabled: boolean) => <Focusable disabled={disabled} scale={1}>
    {({ focused }) => focused ? 'Focused' : 'Resting'}
  </Focusable>;
  const screen = render(control(false));
  const button = screen.getByRole('button');
  fireEvent.focus(button);
  expect(button.textContent).toBe('Focused');
  expect(focusMemory.last).toBe(button);
  focusMemory.restoring = focusMemory.last;
  screen.rerender(control(true));
  expect(button.tabIndex).toBe(-1);
  expect(focusMemory.last).toBeNull();
  expect(focusMemory.restoring).toBeNull();
  screen.rerender(control(false));
  expect(button.textContent).toBe('Resting');
});

it('forgets a removed focus target without losing the next target or clearing it on a redraw', () => {
  const rows = (showFirst: boolean) => <>
    {showFirst && <Focusable scale={1}>First</Focusable>}
    <Focusable scale={1}>Second</Focusable>
  </>;
  const screen = render(rows(true));
  fireEvent.focus(screen.getByRole('button', { name: 'First' }));
  focusMemory.restoring = focusMemory.last;
  const second = screen.getByRole('button', { name: 'Second' });
  fireEvent.focus(second);
  screen.rerender(rows(false));
  expect(focusMemory.last).toBe(second);
  expect(focusMemory.restoring).toBeNull();
  screen.unmount();
  expect(focusMemory.last).toBeNull();
});

it('offers a scrollable reader only when the text exceeds the preview', () => {
  const screen = render(createElement(TextCard, { label: 'About', text: 'Biography', lines: 4 }));
  const measure = (lines: number) => act(() => layout.measure({ nativeEvent: { lines: Array(lines) } }));
  measure(4);
  expect(screen.queryByRole('button')).toBeNull();
  measure(5);
  fireEvent.click(screen.getByText('More'));
  expect(screen.getByRole('region').textContent).toBe('Biography');
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  measure(3);
  expect(screen.queryByRole('button')).toBeNull();
});
