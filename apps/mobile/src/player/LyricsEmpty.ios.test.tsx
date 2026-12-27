// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import LyricsEmpty, { NoSongLyrics } from './LyricsEmpty.ios';

type Content = { children?: ReactNode; title?: string; actions?: ReactNode; label?: string; onPress?: () => void };
vi.mock('react-native', () => ({
  ActivityIndicator: () => <div role="progressbar" />,
  Platform: { isTV: false },
  StyleSheet: { create: (styles: unknown) => styles },
  View: ({ children }: Content) => <div>{children}</div>,
}));
vi.mock('expo-glass-effect', () => ({ isLiquidGlassAvailable: () => true }));
vi.mock('@expo/ui/swift-ui', () => ({
  Host: ({ children }: Content) => <div>{children}</div>,
  ContentUnavailableView: ({ title, actions }: Content) => <div>{title}{actions}</div>,
  Button: ({ label, onPress }: Content) => <button onClick={onPress}>{label}</button>,
}));
vi.mock('@expo/ui/swift-ui/modifiers', () => ({ buttonStyle: vi.fn(), controlSize: vi.fn(), tint: vi.fn() }));
vi.mock('../theme', () => ({ createThemedStyles: () => () => ({}), useColors: () => ({}) }));
vi.mock('../ui', () => ({ Icon: () => null }));
vi.mock('./design', () => ({ selectionFeedback: vi.fn() }));

afterEach(cleanup);

it('lets the listener search from lyrics with an empty queue', () => {
  const find = vi.fn();
  render(<NoSongLyrics onFindMusic={find} />);
  expect(screen.getByText('Not Playing')).toBeTruthy();
  expect(screen.queryByRole('progressbar')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Search Music' }));
  expect(find).toHaveBeenCalledOnce();
});

it('keeps a pending song loading and retries a failed request in place', () => {
  const refetch = vi.fn();
  const pending = { isPending: true, isError: false, error: null, fetchStatus: 'idle', refetch };
  const { rerender } = render(<LyricsEmpty track={undefined} lyrics={pending} />);
  expect(screen.getByRole('progressbar')).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
  rerender(<LyricsEmpty track={undefined} lyrics={{ ...pending, isError: true, isPending: false, error: new Error() }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
  expect(refetch).toHaveBeenCalledOnce();
});
