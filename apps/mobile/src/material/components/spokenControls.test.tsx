// @vitest-environment jsdom
import type { PropsWithChildren } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { ConnectedButtonGroup } from './ButtonGroup';
import { QuickActions } from './QuickActions';

vi.mock('react-native', () => ({
  View: ({ children }: PropsWithChildren) => <div>{children}</div>,
  Pressable: ({ children, accessibilityLabel, accessibilityState }: PropsWithChildren<{
    accessibilityLabel: string; accessibilityState: { checked?: boolean; selected?: boolean };
  }>) => <button aria-label={accessibilityLabel} aria-checked={accessibilityState.checked}
    aria-selected={accessibilityState.selected}>{children}</button>,
  StyleSheet: { create: (styles: unknown) => styles },
  useWindowDimensions: () => ({ fontScale: 1 }),
}));
vi.mock('react-native-reanimated', () => ({
  default: { View: ({ children }: PropsWithChildren) => <div>{children}</div> },
  useSharedValue: (value: number) => ({ value }), useAnimatedStyle: () => ({}),
}));
vi.mock('../../ui', () => ({ Icon: () => null }));
vi.mock('../haptics', () => ({ haptics: {} }));
vi.mock('../MaterialTheme', () => ({ useM3Scheme: () => ({ colors: {} }), useM3Colors: () => ({}) }));
vi.mock('../scheme', () => ({ withAlpha: () => '#000' }));
vi.mock('./Text', () => ({ Text: ({ children }: PropsWithChildren) => <span>{children}</span> }));

it('uses the visible quick-action labels for speech even when the full names are abbreviated', () => {
  const root = document.createElement('div');
  const titles = ['Play', 'Add to queue', 'Add to playlist', 'Similar songs'];
  root.innerHTML = renderToStaticMarkup(<QuickActions actions={titles.map(title => ({ key: title, title, icon: 'circle', onPress: vi.fn() }))} />);
  const buttons = Array.from(root.querySelectorAll('button'));
  expect(buttons.map(button => button.textContent)).toEqual(['Play', 'Queue', 'Playlist', 'Similar']);
  expect(buttons.every(button => button.getAttribute('aria-label') === button.textContent)).toBe(true);
});

it.each([true, false])('gives Autoplay one state when checked is %s', checked => {
  const root = document.createElement('div');
  root.innerHTML = renderToStaticMarkup(<ConnectedButtonGroup multiple options={[{ key: 'autoplay', label: 'Autoplay' }]}
    value={checked ? ['autoplay'] : []} onChange={vi.fn()} />);
  const button = root.querySelector('button')!;
  expect(button.getAttribute('aria-checked')).toBe(String(checked));
  expect(button.hasAttribute('aria-selected')).toBe(false);
});
