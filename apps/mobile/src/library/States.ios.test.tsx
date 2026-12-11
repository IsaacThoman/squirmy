// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EmptyState } from './States.ios';

type Modifier = { kind: string; value: unknown };
type Props = { children?: ReactNode; label?: string; modifiers?: Modifier[]; actions?: ReactNode };

vi.mock('react-native', () => ({
  ActivityIndicator: () => null,
  Platform: { OS: 'ios', isTV: false },
  StyleSheet: { create: <T,>(styles: T) => styles },
  Text: ({ children }: Props) => <span>{children}</span>,
  View: ({ children }: Props) => <div>{children}</div>,
}));
vi.mock('expo-glass-effect', () => ({ isLiquidGlassAvailable: () => true }));
vi.mock('@expo/ui/swift-ui', () => ({
  // Mirrors SwiftUI Button behavior: when `label` is passed, children are ignored.
  Button: ({ label, children, modifiers = [] }: Props) => {
    const tint = modifiers.find(m => m.kind === 'tint')?.value as string | undefined;
    const a11y = modifiers.find(m => m.kind === 'a11y')?.value as string | undefined;
    return <button type="button" data-tint={tint} aria-label={a11y ?? label}>{label !== undefined ? label : children}</button>;
  },
  ContentUnavailableView: ({ actions }: Props) => <div>{actions}</div>,
  Host: ({ children }: Props) => <div>{children}</div>,
  ProgressView: () => <span role="progressbar" />,
  VStack: ({ children }: Props) => <div>{children}</div>,
}));
vi.mock('@expo/ui/swift-ui/modifiers', () => ({
  accessibilityLabel: (value: string) => ({ kind: 'a11y', value }),
  buttonStyle: (value: string) => ({ kind: 'buttonStyle', value }),
  controlSize: (value: string) => ({ kind: 'controlSize', value }),
  disabled: (value: boolean) => ({ kind: 'disabled', value }),
  tint: (value: string) => ({ kind: 'tint', value }),
}));
vi.mock('../SheetStack', () => ({ useProminentTint: () => '#6A50C4' }));
vi.mock('../theme', () => ({
  createThemedStyles: (fn: (c: Record<string, string>) => unknown) => () => fn({ text: '#fff', muted: '#888', accent: '#B38DFF' }),
  useColors: () => ({ text: '#fff', muted: '#888', accent: '#B38DFF' }),
}));
vi.mock('../ui', () => ({ Icon: () => null }));
vi.mock('./BrowseControls', () => ({ BrowseButton: () => null }));

afterEach(cleanup);

describe('States.ios EmptyState', () => {
  it('omits label when busy so SwiftUI renders ProgressView, and uses prominentTint only for the first button', () => {
    render(
      <EmptyState
        icon="music.note"
        title="No songs"
        description="Nothing here yet."
        actions={[
          { title: 'Check again', onPress: vi.fn(), busy: true },
          { title: 'Browse', onPress: vi.fn(), busy: false },
        ]}
      />,
    );

    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(2);
    // First button is busy: ProgressView renders inside it (label omitted) and tint is prominentTint (#6A50C4).
    expect(buttons[0]!.querySelector('[role="progressbar"]')).not.toBeNull();
    expect(buttons[0]!.getAttribute('data-tint')).toBe('#6A50C4');
    // Second button is borderless: renders its label and uses colors.accent (#B38DFF).
    expect(buttons[1]!.textContent).toBe('Browse');
    expect(buttons[1]!.getAttribute('data-tint')).toBe('#B38DFF');
  });
});
