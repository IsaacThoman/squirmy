// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '../test/render';

vi.mock('./theme', () => ({ createThemedStyles: (create: (colors: { text: string }) => object) => () => create({ text: '#fff' }) }));
vi.mock('./player/design', () => ({ selectionFeedback: vi.fn() }));
const native = await import('react-native');
vi.doMock('react-native', () => ({
  ...native,
  View: ({ children, style }: { children: ReactNode; style: object[] }) => <div style={Object.assign({}, ...style)}>{children}</div>,
  Pressable: ({ children, style, onPress, accessibilityLabel, hitSlop }: {
    children: ReactNode; style: (state: { pressed: boolean }) => object[]; onPress: () => void; accessibilityLabel: string; hitSlop?: number;
  }) => <button aria-label={accessibilityLabel} onClick={onPress} data-slop={hitSlop}
    style={Object.assign({}, ...style({ pressed: false }))}>{children}</button>,
}));

const { FormatPill } = await import('./FormatPill');
const format = { label: 'FLAC', accessibilityLabel: 'FLAC, lossless' };

describe('the iOS format pill', () => {
  it('centres the compact badge in a full button without extending into the scrubber', () => {
    const onPress = vi.fn();
    render(<FormatPill format={format} onPress={onPress} />);
    const target = screen.getByRole('button', { name: format.accessibilityLabel });
    expect(target.style.minWidth).toBe('44px');
    expect(target.style.minHeight).toBe('44px');
    expect(target.style.alignItems).toBe('center');
    expect(target.style.justifyContent).toBe('center');
    expect(target.hasAttribute('data-slop')).toBe(false);
    expect(screen.getByText('FLAC').parentElement).not.toBe(target);
    fireEvent.click(target);
    expect(onPress).toHaveBeenCalledOnce();
  });

  it('leaves a display-only badge compact', () => {
    render(<FormatPill format={format} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('FLAC').parentElement?.style.minHeight).toBe('');
  });
});
