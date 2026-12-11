// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TabAppBar } from './MaterialTab';

type Props = { children?: ReactNode; [key: string]: unknown };

const harness = vi.hoisted(() => ({
  user: { id: 'u1', username: 'jsmith', displayName: 'Zoe Smith' as string | null },
}));

vi.mock('react-native', () => ({
  Pressable: ({ children, accessibilityLabel, onPress }: Props) => (
    <button type="button" aria-label={accessibilityLabel as string | undefined} onClick={onPress as (() => void) | undefined}>{children}</button>
  ),
  ScrollView: ({ children }: Props) => <div>{children}</div>,
  StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 1 },
  TextInput: () => <input />,
  View: ({ children }: Props) => <div>{children}</div>,
}));
vi.mock('react-native-reanimated', () => ({
  default: { View: ({ children }: Props) => <div>{children}</div> },
  interpolate: () => 0,
  interpolateColor: () => '#000',
  useAnimatedStyle: () => ({}),
  useSharedValue: (v: number) => ({ value: v }),
  withSpring: (v: number) => v,
}));
vi.mock('expo-router', () => ({ useIsFocused: () => true, useRouter: () => ({ push: vi.fn() }) }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock('../account/AccountProvider', () => ({
  useAccount: () => ({ state: { status: 'signedIn', user: harness.user } }),
}));
vi.mock('../data/realtime', () => ({ useRealtime: () => ({ offline: false }) }));
vi.mock('../systemBack', () => ({ SystemBack: () => null }));
vi.mock('../material', () => ({
  AppBarTitle: () => null,
  Chip: () => null,
  Dialog: () => null,
  DropdownMenu: () => null,
  IconButton: () => null,
  LinearProgress: () => null,
  SearchBar: () => null,
  SectionHeader: () => null,
  Text: ({ children }: Props) => <span>{children}</span>,
  TopAppBar: ({ trailing }: { trailing?: ReactNode }) => <div>{trailing}</div>,
  appBar: { padding: 4, small: 64 },
  gutter: 16,
  haptics: { segmentTick: vi.fn() },
  minTouchTarget: 48,
  motion: { spatial: { default: {} } },
  state: { pressed: 0.1 },
  useM3Colors: () => ({ primaryContainer: '#222', onPrimaryContainer: '#fff', onSurface: '#fff', onSurfaceVariant: '#aaa' }),
  withAlpha: (c: string) => c,
}));

afterEach(cleanup);

describe('MaterialTab AccountButton initial', () => {
  it('uses displayName initial when set, and falls back to username when displayName is null or blank', () => {
    harness.user = { id: 'u1', username: 'jsmith', displayName: '  Zoe Smith' };
    const first = render(<TabAppBar title="Home" scrollY={undefined} account={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Account' }).textContent).toBe('Z');
    first.unmount();

    harness.user = { id: 'u1', username: 'jsmith', displayName: null };
    const second = render(<TabAppBar title="Home" scrollY={undefined} account={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Account' }).textContent).toBe('J');
    second.unmount();

    harness.user = { id: 'u1', username: 'jsmith', displayName: '   ' };
    render(<TabAppBar title="Home" scrollY={undefined} account={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Account' }).textContent).toBe('J');
  });
});
