// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { RadioItem, SwitchItem } from './SettingsList';

vi.mock('react-native', () => ({
  StyleSheet: { create: (styles: unknown) => styles },
  Text: ({ children }: PropsWithChildren) => <span>{children}</span>,
  View: ({ children }: PropsWithChildren) => <div>{children}</div>,
  Pressable: ({ children, accessibilityLabel, accessibilityRole, accessibilityState, onPress }: PropsWithChildren<{
    accessibilityLabel: string; accessibilityRole: string; accessibilityState: { checked: boolean; disabled: boolean }; onPress: () => void;
  }>) => <button role={accessibilityRole} aria-label={accessibilityLabel} aria-checked={accessibilityState.checked}
    aria-disabled={accessibilityState.disabled} onClick={onPress}>{children}</button>,
}));
vi.mock('react-native-reanimated', () => ({ default: {} }));
vi.mock('react-native-safe-area-context', () => ({}));
vi.mock('../ui', () => ({ Icon: () => null }));
vi.mock('../material/MaterialTheme', () => ({ useM3Colors: () => ({ onSurface: '#000000' }) }));
vi.mock('../material/haptics', () => ({ haptics: {} }));
vi.mock('../material', async () => ({
  ListItem: (await import('../material/components/ListItem')).ListItem,
  Switch: () => null,
  useM3Colors: () => ({}),
  haptics: { toggleOn: vi.fn(), toggleOff: vi.fn() },
  gutter: 16,
}));

afterEach(cleanup);

it.each([true, false])('exposes the checked state of a disabled switch set to %s without allowing a toggle', value => {
  const onChange = vi.fn();
  const row = (disabled: boolean) => <SwitchItem headline="Allow explicit content" value={value} disabled={disabled} onChange={onChange} />;
  const view = render(row(true));
  const control = () => screen.getByRole('switch', { name: 'Allow explicit content', checked: value });
  expect(control().getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(control());
  expect(onChange).not.toHaveBeenCalled();
  view.rerender(row(false));
  expect(control().getAttribute('aria-disabled')).toBe('false');
  fireEvent.click(control());
  expect(onChange).toHaveBeenCalledWith(!value);
});

it.each([true, false])('exposes the checked state of a radio option when selected is %s', selected => {
  render(<RadioItem headline="Automatic" selected={selected} onPress={vi.fn()} />);
  expect(screen.getByRole('radio', { name: 'Automatic' }).getAttribute('aria-checked')).toBe(String(selected));
});
