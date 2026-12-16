// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TabAppBar, TabTitle, tabBarEnd } from './MaterialTab';

type Props = { children?: ReactNode; [key: string]: unknown };

const harness = vi.hoisted(() => ({
  user: { id: 'u1', username: 'jsmith', displayName: 'Zoe Smith' as string | null },
  offline: false,
  window: { width: 411, fontScale: 1 },
}));

vi.mock('react-native', () => ({
  Pressable: ({ children, accessibilityLabel, onPress }: Props) => (
    <button type="button" aria-label={accessibilityLabel as string | undefined} onClick={onPress as (() => void) | undefined}>{children}</button>
  ),
  ScrollView: ({ children }: Props) => <div>{children}</div>,
  StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 1 },
  TextInput: () => <input />,
  useWindowDimensions: () => harness.window,
  View: ({ children, style }: Props) => {
    const layout = Object.assign({}, ...[style].flat());
    return <div data-end={layout.paddingEnd} data-top={layout.paddingTop}>{children}</div>;
  },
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
vi.mock('../data/realtime', () => ({ useRealtime: () => ({ offline: harness.offline }) }));
vi.mock('../systemBack', () => ({ SystemBack: () => null }));
vi.mock('../material', () => ({
  AppBarTitle: () => null,
  Chip: ({ label, icon, compact, maxFontSizeMultiplier }: { label: string; icon?: string; compact: boolean; maxFontSizeMultiplier: number }) =>
    <button data-compact={compact} data-scale={maxFontSizeMultiplier} data-icon={icon}>{label}</button>,
  Dialog: () => null,
  DropdownMenu: () => null,
  IconButton: () => null,
  LinearProgress: () => null,
  SearchBar: () => null,
  SectionHeader: () => null,
  Text: ({ children, allowFontScaling }: Props) => <span data-scaling={allowFontScaling}>{children}</span>,
  TopAppBar: ({ trailing, collapseAt }: { trailing?: ReactNode; collapseAt?: number }) => <div data-collapse={collapseAt}>{trailing}</div>,
  appBar: { padding: 4, small: 64 },
  gutter: 16,
  haptics: { segmentTick: vi.fn() },
  minTouchTarget: 48,
  motion: { spatial: { default: {} } },
  state: { pressed: 0.1 },
  useM3Colors: () => ({ primaryContainer: '#222', onPrimaryContainer: '#fff', onSurface: '#fff', onSurfaceVariant: '#aaa' }),
  withAlpha: (c: string) => c,
}));

afterEach(() => {
  cleanup();
  harness.offline = false;
  harness.window = { width: 411, fontScale: 1 };
});

describe('Android tab title and pinned actions', () => {
  it.each([[1, 97], [1.75, 117], [2, 130], [3.2, 131]])('leaves a gap beside the labelled Offline chip at %s×', (fontScale, chipWidth) => {
    harness.window = { width: 411, fontScale };
    harness.offline = true;
    const actions = tabBarEnd(0, true);
    render(<>
      <TabTitle title="Listen now" inline endRoom={actions} />
      <TabAppBar title="Listen now" scrollY={undefined} account={vi.fn()} />
    </>);
    const heading = screen.getByText('Listen now').parentElement!;
    const chip = screen.getByRole('button', { name: 'Offline' });
    expect(heading.dataset.top).toBe('0');
    expect(Number(heading.dataset.end) - actions - chipWidth - 4).toBeGreaterThanOrEqual(8);
    expect(chip.dataset.icon).toBe('wifi.slash');
    expect(chip.dataset.compact).toBe(String(fontScale > 1.3));
    expect(chip.dataset.scale).toBe('2');
    expect(chip.parentElement!.dataset.collapse).toBe('16');
    expect(screen.getByRole('button', { name: 'Account' }).querySelector('span')!.dataset.scaling).toBe('false');
  });

  it('puts the heading below crowded actions and returns it to the inline position when back online', () => {
    harness.window = { width: 320, fontScale: 2 };
    harness.offline = true;
    const actions = ['Downloads', 'Find'].map(label => ({ label, icon: label, onPress: vi.fn() }));
    const bar = () => <>
      <TabTitle title="Library" inline endRoom={tabBarEnd(actions.length, false)} />
      <TabAppBar title="Library" scrollY={undefined} actions={actions} />
    </>;
    const { rerender } = render(bar());
    const heading = screen.getByText('Library').parentElement!;
    expect(heading.dataset.top).toBe('64');
    expect(heading.dataset.end).toBe('16');
    const chip = screen.getByRole('button', { name: 'Offline' });
    expect(chip.dataset.icon).toBeUndefined();
    expect(Number(chip.dataset.scale)).toBeGreaterThanOrEqual(1.75);
    expect(chip.parentElement!.dataset.collapse).toBeUndefined();
    harness.offline = false;
    rerender(bar());
    expect(heading.dataset.top).toBe('0');
    expect(heading.dataset.end).toBe(String(tabBarEnd(actions.length, false)));
    expect(screen.queryByRole('button', { name: 'Offline' })).toBeNull();
  });
});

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
