// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '../../test/render';
import type { SearchFieldViewProps } from '../../modules/lists/controls';

const keyboardDismiss = vi.fn();
let latestProps: SearchFieldViewProps | null = null;

vi.mock('react-native', () => ({
  Keyboard: { dismiss: keyboardDismiss },
  Platform: { OS: 'ios', isTV: false },
  StyleSheet: { create: <T,>(styles: T) => styles },
  useWindowDimensions: () => ({ width: 834, height: 1194, fontScale: 1, scale: 2 }),
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  Pressable: ({ children }: { children?: ReactNode }) => <button>{children}</button>,
}));

vi.mock('@expo/ui/swift-ui', () => ({
  Host: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Button: () => null, Divider: () => null, HStack: () => null, Image: () => null, RNHostView: () => null, Spacer: () => null, Text: () => null, VStack: () => null,
}));
vi.mock('@expo/ui/swift-ui/modifiers', () => ({
  accessibilityLabel: () => null, disabled: () => null, font: () => null, foregroundStyle: () => null, frame: () => null, lineLimit: () => null,
  menuIndicator: () => null, padding: () => null, truncationMode: () => null,
}));
vi.mock('expo-glass-effect', () => ({ isLiquidGlassAvailable: () => false }));
vi.mock('expo-image', () => ({ Image: {} }));
vi.mock('../../modules/now-playing', () => ({ default: null }));
vi.mock('../../modules/lists/controls', () => ({
  SearchFieldView: (props: SearchFieldViewProps) => {
    latestProps = props;
    return null;
  },
  BrowseButtonView: null, GenreGridView: null, SortMenuView: null, TitleMenuView: null,
}));
vi.mock('../data/artwork', () => ({ useArtworkSources: () => () => undefined }));
vi.mock('../native/ActionMenu', () => ({ ActionMenu: () => null }));
vi.mock('../native/Controls', () => ({ Symbol: () => null, hitShape: null, plainButton: null }));
vi.mock('../theme', () => ({
  radii: { row: 10, card: 12 }, unavailableOpacity: 0.4,
  useColors: () => ({ surface: '#111', text: '#fff', muted: '#999', accent: '#f00', onAccent: '#fff' }),
}));
vi.mock('./NavGroup', () => ({ NavGroup: () => null }));
vi.mock('./ZoomLink', () => ({ ZoomLink: () => null, ZoomSource: () => null }));

const { dismissKeyboard } = await import('../keyboard');
const { SearchField } = await import('./BrowseControls.ios');

describe('SearchField (iOS) keyboard dismissal', () => {
  beforeEach(() => {
    latestProps = null;
    keyboardDismiss.mockClear();
  });

  it('increments blurRequest when dismissKeyboard runs while focused, and skips it when unfocused', () => {
    const onFocusChange = vi.fn();
    render(<SearchField value="" onChange={vi.fn()} placeholder="Search" onFocusChange={onFocusChange} cancels />);
    expect(latestProps?.blurRequest).toBe(0);

    // Unfocused: dismissing the keyboard does not force an unnecessary blur update.
    act(() => { dismissKeyboard(); });
    expect(latestProps?.blurRequest).toBe(0);

    // Focus the SwiftUI field: dismissKeyboard now requests a blur.
    act(() => { latestProps?.onFocusChange?.({ nativeEvent: { focused: true } }); });
    expect(onFocusChange).toHaveBeenCalledWith(true);

    act(() => { dismissKeyboard(); });
    expect(latestProps?.blurRequest).toBe(1);

    // Once blurred, subsequent dismissals are no-ops until focused again.
    act(() => { latestProps?.onFocusChange?.({ nativeEvent: { focused: false } }); });
    expect(onFocusChange).toHaveBeenCalledWith(false);

    act(() => { dismissKeyboard(); });
    expect(latestProps?.blurRequest).toBe(1);
  });

  it('tracks initial focus when autoFocus is set (Library inline search)', () => {
    render(<SearchField value="" onChange={vi.fn()} placeholder="Find in your library" autoFocus />);
    expect(latestProps?.blurRequest).toBe(0);

    act(() => { dismissKeyboard(); });
    expect(latestProps?.blurRequest).toBe(1);
  });
});
