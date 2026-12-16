// @vitest-environment jsdom
import type { PropsWithChildren } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { ConnectedButtonGroup } from './ButtonGroup';
import { Chip } from './Chip';
import { QuickActions } from './QuickActions';

const windowSize = vi.hoisted(() => vi.fn(() => ({ fontScale: 1, width: 390 })));
vi.mock('react-native', () => ({
  View: ({ children, style }: PropsWithChildren<{ style?: unknown }>) =>
    <div style={{ height: Array.isArray(style) ? style[1]?.height : undefined }}>{children}</div>,
  Pressable: ({ children, accessibilityLabel, accessibilityState, style }: PropsWithChildren<{
    accessibilityLabel: string; accessibilityState: { checked?: boolean; selected?: boolean }; style?: unknown;
  }>) => {
    const { height, minHeight } = Object.assign({}, ...[style].flat());
    return <button aria-label={accessibilityLabel} aria-checked={accessibilityState.checked}
      aria-selected={accessibilityState.selected} style={{ height, minHeight }}>{children}</button>;
  },
  StyleSheet: { create: (styles: unknown) => styles },
  useWindowDimensions: windowSize,
}));
vi.mock('react-native-reanimated', () => ({
  default: { View: ({ children }: PropsWithChildren) => <div>{children}</div> },
  useSharedValue: (value: number) => ({ value }), useAnimatedStyle: () => ({}),
}));
vi.mock('../../ui', () => ({ Icon: () => null }));
vi.mock('../haptics', () => ({ haptics: {} }));
vi.mock('../MaterialTheme', () => ({ useM3Scheme: () => ({ colors: {} }), useM3Colors: () => ({}) }));
vi.mock('../scheme', () => ({ withAlpha: () => '#000' }));
vi.mock('./Text', () => ({
  Text: ({ children, maxFontSizeMultiplier }: PropsWithChildren<{ maxFontSizeMultiplier?: number }>) =>
    <span data-scale={maxFontSizeMultiplier}>{children}</span>,
}));

it('uses the visible quick-action labels for speech even when the full names are abbreviated', () => {
  const root = document.createElement('div');
  const titles = ['Play', 'Add to queue', 'Add to playlist', 'Similar songs'];
  root.innerHTML = renderToStaticMarkup(<QuickActions actions={titles.map(title => ({ key: title, title, icon: 'circle', onPress: vi.fn() }))} />);
  const buttons = Array.from(root.querySelectorAll('button'));
  expect(buttons.map(button => button.textContent)).toEqual(['Play', 'Add to queue', 'Playlist', 'Similar']);
  expect(buttons.every(button => button.getAttribute('aria-label') === button.textContent)).toBe(true);
});

it.each([[1, 390, 16], [1, 320, 32], [1.75, 411, 56], [2, 411, 64]])(
  'leaves space for Android line spacing at %sx and %s dp', (fontScale, width, height) => {
    windowSize.mockReturnValueOnce({ fontScale, width });
    const root = document.createElement('div');
    const actions = ['Play', 'Shuffle', 'Play next', 'Add to queue'].map(title => ({ key: title, title, icon: 'circle', onPress: vi.fn() }));
    root.innerHTML = renderToStaticMarkup(<QuickActions actions={actions} />);
    expect(Array.from(root.querySelectorAll('button span'), label => label.parentElement?.style.height)).toEqual(Array(4).fill(`${height}px`));
  },
);

it('lets chips grow beyond 32 dp and only caps the label when the bar asks for it', () => {
  const root = document.createElement('div');
  root.innerHTML = renderToStaticMarkup(<><Chip kind="assist" label="Offline" maxFontSizeMultiplier={2} /><Chip label="Playlists" /></>);
  const buttons = Array.from(root.querySelectorAll('button'));
  expect(buttons.map(button => [button.style.minHeight, button.style.height])).toEqual([['32px', ''], ['32px', '']]);
  expect(buttons.map(button => button.querySelector('span')!.dataset.scale)).toEqual(['2', undefined]);
});

it.each([true, false])('announces the filter’s checked state once when selected is %s', selected => {
  const root = document.createElement('div');
  root.innerHTML = renderToStaticMarkup(<Chip label="Playlists" selected={selected} />);
  const button = root.querySelector('button')!;
  expect(button.getAttribute('aria-checked')).toBe(String(selected));
  expect(button.hasAttribute('aria-selected')).toBe(false);
});

it.each([true, false])('gives Autoplay one state when checked is %s', checked => {
  const root = document.createElement('div');
  root.innerHTML = renderToStaticMarkup(<ConnectedButtonGroup multiple options={[{ key: 'autoplay', label: 'Autoplay' }]}
    value={checked ? ['autoplay'] : []} onChange={vi.fn()} />);
  const button = root.querySelector('button')!;
  expect(button.getAttribute('aria-checked')).toBe(String(checked));
  expect(button.hasAttribute('aria-selected')).toBe(false);
});
