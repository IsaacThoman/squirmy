// @vitest-environment jsdom
import type { PropsWithChildren } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '../../test/render';

vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock('../material', () => ({
  Button: ({ label, variant, onPress }: { label: string; variant?: string; onPress?: () => void }) => (
    <button type="button" data-variant={variant ?? 'filled'} onClick={onPress}>{label}</button>
  ),
  IconButton: ({ accessibilityLabel, onPress }: { accessibilityLabel: string; onPress?: () => void }) => (
    <button type="button" aria-label={accessibilityLabel} onClick={onPress} />
  ),
  LoadingIndicator: () => <div role="progressbar" aria-label="Loading" />,
  Text: ({ children }: PropsWithChildren) => <span>{children}</span>,
  gutter: 16,
  useM3Colors: () => new Proxy({}, { get: () => '#000' }),
}));

import { CustomMixPlaceholder } from './CustomMixChrome';

describe('CustomMixPlaceholder', () => {
  it('renders LoadingIndicator while loading', () => {
    render(<CustomMixPlaceholder title="Edit mix" onClose={vi.fn()} />);
    expect(screen.getByRole('progressbar', { name: 'Loading' })).toBeTruthy();
  });

  it('renders error with Try again and Close when retryable', () => {
    const onClose = vi.fn();
    const onRetry = vi.fn();
    render(<CustomMixPlaceholder title="Edit mix" error="Couldn’t load this mix." onClose={onClose} onRetry={onRetry} />);

    expect(screen.getByText('Couldn’t load this mix.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[1]!);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('omits Try again and emphasizes Close when not retryable', () => {
    const onClose = vi.fn();
    render(<CustomMixPlaceholder title="Edit mix" error="Only mixes you made can be edited." onClose={onClose} />);

    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    const closeButtons = screen.getAllByRole('button', { name: 'Close' });
    const bodyClose = closeButtons[1]!;
    expect(bodyClose.getAttribute('data-variant')).toBe('filled');
    fireEvent.click(bodyClose);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
