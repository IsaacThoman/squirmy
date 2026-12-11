import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

// Only tests that opt into jsdom import this. Native views keep their children and accessible names.
vi.mock('react-native', () => ({
  Platform: { OS: 'ios', isTV: false },
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
  AccessibilityInfo: { announceForAccessibility: vi.fn() },
  Keyboard: { dismiss: vi.fn() },
  StyleSheet: { create: <T,>(styles: T) => styles },
  useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 3 }),
  View: ({ children, accessibilityLabel }: import('react-native').ViewProps) => <div aria-label={accessibilityLabel}>{children}</div>,
  Text: ({ children }: import('react-native').TextProps) => <span>{children}</span>,
}));

afterEach(cleanup);

export { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
