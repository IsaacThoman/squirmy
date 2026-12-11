// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '../test/render';

type Props = { children?: ReactNode; modifiers?: { a11y?: string }[] };

vi.mock('@expo/ui/swift-ui', () => ({
  Button: () => null,
  HStack: ({ children }: Props) => <div data-swiftui="HStack">{children}</div>,
  Menu: () => null,
  ProgressView: ({ modifiers }: Props) => (
    <span data-swiftui="ProgressView" role="progressbar" aria-label={modifiers?.find(m => m.a11y)?.a11y} />
  ),
  RNHostView: () => null,
  Section: ({ children }: Props) => <section data-swiftui="Section">{children}</section>,
  Slider: () => null,
  Spacer: () => null,
  Text: ({ children }: Props) => <span>{children}</span>,
  TextField: () => null,
  VStack: ({ children }: Props) => <div>{children}</div>,
  useNativeState: (value: unknown) => ({ value }),
}));
vi.mock('@expo/ui/swift-ui/modifiers', () => {
  const mod = () => ({});
  return {
    accessibilityAddTraits: mod,
    accessibilityHint: mod,
    accessibilityLabel: (a11y: string) => ({ a11y }),
    autocorrectionDisabled: mod,
    buttonStyle: mod,
    disabled: mod,
    font: mod,
    foregroundStyle: mod,
    frame: mod,
    keyboardType: mod,
    lineLimit: mod,
    listRowBackground: mod,
    listRowInsets: mod,
    menuIndicator: mod,
    minimumScaleFactor: mod,
    multilineTextAlignment: mod,
    onSubmit: mod,
    submitLabel: mod,
    textInputAutocapitalization: mod,
    tint: mod,
    truncationMode: mod,
  };
});
vi.mock('../modules/now-playing', () => ({ SystemVolumeSlider: null }));
vi.mock('./BrandMark', () => ({ BrandMark: () => null }));
vi.mock('./native/Controls', () => ({ NativeCover: () => null, Symbol: () => null, TrackCover: () => null, hitShape: {}, plainButton: {} }));
vi.mock('./SheetStack', () => ({
  ConfirmSlot: { Provider: ({ children }: Props) => children },
  SheetPage: ({ children }: Props) => <div>{children}</div>,
  SheetRowLabel: () => null,
  SheetStack: ({ children }: Props) => <div>{children}</div>,
  useProminentTint: () => '#6A50C4',
}));
vi.mock('./theme', () => ({ radii: { largeCover: 8 }, useColors: () => new Proxy({}, { get: () => '#000' }) }));

import { SheetLoading } from './SheetUI.ios';

describe('SheetUI.ios SheetLoading', () => {
  it('renders a SwiftUI ProgressView inside a SwiftUI Section', () => {
    const { container } = render(<SheetLoading label="Loading mix" />);
    const progress = screen.getByRole('progressbar', { name: 'Loading mix' });
    expect(progress.getAttribute('data-swiftui')).toBe('ProgressView');
    expect(container.querySelector('section[data-swiftui="Section"]')?.contains(progress)).toBe(true);
  });
});
