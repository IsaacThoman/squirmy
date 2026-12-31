// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import { AlbumMetadata } from './AlbumMetadata';
import { render, screen } from '../../test/render';

const metrics = vi.hoisted(() => ({ fontScale: 1, slop: 0, lift: 0 }));

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  PixelRatio: { roundToNearestPixel: (pt: number) => Math.round(pt * 3) / 3 },
  StyleSheet: { create: <T,>(styles: T) => styles },
  useWindowDimensions: () => ({ fontScale: metrics.fontScale }),
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Text: ({ children, accessibilityLabel, style }: { children?: ReactNode; accessibilityLabel?: string; style?: { color?: string } | object[] }) => {
    const { color } = Array.isArray(style) ? Object.assign({}, ...style) : style ?? {};
    return <span aria-label={accessibilityLabel} style={{ color }}>{children}</span>;
  },
  Pressable: ({ children, accessibilityLabel, hitSlop }: { children?: ReactNode; accessibilityLabel?: string; hitSlop?: { top: number; bottom: number } }) => {
    if (hitSlop) metrics.slop = hitSlop.top + hitSlop.bottom;
    return <button type="button" aria-label={accessibilityLabel}>{children}</button>;
  },
}));
vi.mock('../MenuSheet', () => ({ useMenuSheet: () => ({ sheet: null }) }));
vi.mock('../theme', () => ({ createThemedStyles: (make: (colors: object) => unknown) => () => make({ text: 'white', accent: 'purple' }), useColors: () => ({}) }));
vi.mock('../ui', () => ({
  Icon: ({ style }: { style?: { transform: [{ translateY: number }] } }) => {
    if (style) metrics.lift = -style.transform[0].translateY;
    return null;
  },
}));

it('uses the title color for a linked artist on iOS', () => {
  render(<AlbumMetadata beside title="Night Tides" info="2019" artist="Neon Harbor" artistLinks={[{ name: 'Neon Harbor', open: vi.fn() }]} />);
  expect(screen.getByText('Night Tides').style.color).toBe('white');
  expect(screen.getByText('Neon Harbor').style.color).toBe('white');
});

it.each([0.823, 1, 1.6])('keeps a single artist line tappable and its chevron centered at scale %f', scale => {
  metrics.fontScale = scale;
  render(<AlbumMetadata beside info="2019" artist="Neon Harbor" artistLinks={[{ name: 'Neon Harbor', open: vi.fn() }]} />);
  expect(23 * scale + metrics.slop).toBeGreaterThanOrEqual(44);
  expect(Math.abs(23 * scale / 2 - 2.76 - Math.round(12 * scale) / 2 - metrics.lift)).toBeLessThan(0.2);
});

it('keeps the bitrate with its codec and preserves the spoken format', () => {
  render(<AlbumMetadata beside info="Hip-Hop · 2024" details={[{ role: 'fact', text: 'MP3 128kbps', spoken: 'MP3, 128 kilobits per second' }]} />);
  expect(screen.getByLabelText('Hip-Hop · 2024, MP3, 128 kilobits per second').textContent).toContain('MP3\u00a0128kbps');
});

it('renders an inline info menu in place of static facts text', () => {
  render(<AlbumMetadata beside info="Mix" infoMenu={{
    prefix: 'Mix',
    value: 'Last 90 Days',
    label: 'Time range, Last 90 Days',
    heading: 'Time Range',
    icon: 'clock',
    choices: [{ id: '90d', title: 'Last 90 Days', checked: true, onPress: vi.fn() }],
  }} />);
  const trigger = screen.getByRole('button', { name: 'Time range, Last 90 Days' });
  expect(trigger.textContent).toContain('Mix\u00a0· Last 90 Days');
});
