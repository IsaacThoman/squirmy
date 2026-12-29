// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { SheetStack } from './SheetStack';
import { contrastRatio } from './faded';
import { AppBackground, iosSheetColors, useAppearance, useColors } from './theme';

const device = vi.hoisted(() => ({ appearance: 'light' as 'light' | 'dark' }));
vi.mock('react-native', () => ({
  Platform: { OS: 'ios', isTV: false },
  useColorScheme: () => device.appearance,
  StyleSheet: { create: (styles: unknown) => styles },
  KeyboardAvoidingView: ({ children }: { children: ReactNode }) => children,
  AccessibilityInfo: {
    isDarkerSystemColorsEnabled: async () => false,
    isReduceTransparencyEnabled: async () => false,
    addEventListener: vi.fn(),
  },
}));
vi.mock('@expo/ui/swift-ui', () => {
  const Wrapper = ({ children }: { children: ReactNode }) => children;
  return { Host: Wrapper, NavigationStack: Wrapper };
});
vi.mock('@expo/ui/swift-ui/modifiers', () => ({}));
vi.mock('./native/Controls', () => ({}));
vi.mock('./accentColor', () => ({ useAccentColor: () => 'purple' }));

afterEach(cleanup);

it.each([
  ['light', '#0D1526', 'dark'],
  ['dark', '#FFFFFF', 'light'],
] as const)('keeps grouped sheet text readable in %s mode with a %s page', (system, color, page) => {
  device.appearance = system;
  function Readout({ sheet = false }: { sheet?: boolean }) {
    const colors = useColors();
    const appearance = useAppearance();
    expect(appearance).toBe(sheet ? system : page);
    const surface = sheet ? iosSheetColors.row[system] : color;
    expect(contrastRatio(colors.text, surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(colors.muted, surface)).toBeGreaterThanOrEqual(4.5);
    return <span>{sheet ? 'Settings' : 'Library'}</span>;
  }

  const view = render(<AppBackground value={color}>
    <Readout />
    <SheetStack><Readout sheet /></SheetStack>
  </AppBackground>);
  expect(view.getByText('Settings')).toBeTruthy();
});
