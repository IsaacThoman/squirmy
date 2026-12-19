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
  Text: ({ children, accessibilityLabel }: { children?: ReactNode; accessibilityLabel?: string }) => <span aria-label={accessibilityLabel}>{children}</span>,
  Pressable: ({ children, hitSlop }: { children?: ReactNode; hitSlop: { top: number; bottom: number } }) => {
    metrics.slop = hitSlop.top + hitSlop.bottom;
    return <button type="button">{children}</button>;
  },
}));
vi.mock('../MenuSheet', () => ({ useMenuSheet: () => ({ sheet: null }) }));
vi.mock('../theme', () => ({ createThemedStyles: (make: (colors: object) => unknown) => () => make({}), useColors: () => ({}) }));
vi.mock('../ui', () => ({
  Icon: ({ style }: { style: { transform: [{ translateY: number }] } }) => {
    metrics.lift = -style.transform[0].translateY;
    return null;
  },
}));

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
