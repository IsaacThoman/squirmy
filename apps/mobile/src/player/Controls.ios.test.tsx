// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { render } from '../../test/render';
import { createRef } from 'react';
import { DeviceButton, LyricButton } from './Controls.ios';

type Modifier = { $type: string; params?: unknown };

const recordedTexts: { text: string; modifiers: Modifier[] }[] = [];

vi.mock('@expo/ui/swift-ui', () => ({
  Button: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  Capsule: () => null,
  Host: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  Image: () => null,
  Menu: () => null,
  Rectangle: () => null,
  VStack: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  Text: ({ children, modifiers = [] }: { children?: React.ReactNode; modifiers?: Modifier[] }) => {
    recordedTexts.push({ text: String(children), modifiers });
    return <span>{children}</span>;
  },
}));
vi.mock('@expo/ui/swift-ui/modifiers', () => {
  const mod = (name: string) => (params?: unknown) => ({ $type: name, params });
  return {
    accessibilityAddTraits: mod('accessibilityAddTraits'),
    accessibilityHint: mod('accessibilityHint'),
    accessibilityLabel: mod('accessibilityLabel'),
    animation: mod('animation'),
    Animation: { easeInOut: mod('easeInOut'), easeOut: mod('easeOut') },
    blur: mod('blur'),
    dynamicTypeSize: mod('dynamicTypeSize'),
    fixedSize: mod('fixedSize'),
    font: mod('font'),
    foregroundStyle: mod('foregroundStyle'),
    frame: mod('frame'),
    lineLimit: mod('lineLimit'),
    menuIndicator: mod('menuIndicator'),
    menuOrder: mod('menuOrder'),
    minimumScaleFactor: mod('minimumScaleFactor'),
    onLongPressGesture: mod('onLongPressGesture'),
    onTapGesture: mod('onTapGesture'),
    opacity: mod('opacity'),
    padding: mod('padding'),
  };
});
vi.mock('react-native', () => ({
  StyleSheet: { create: <T,>(styles: T) => styles, flatten: (value: unknown) => value },
  View: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../library/trackActionList', () => ({ trackActionKey: vi.fn(), trackLinks: () => [] }));
vi.mock('../library/trackActions', () => ({ useRunTrackAction: () => vi.fn() }));
vi.mock('../native/Controls', () => ({ IconButton: () => null, Symbol: () => null, hitShape: { $type: 'hitShape' }, plainButton: { $type: 'plainButton' } }));
vi.mock('../native/ActionMenu', () => ({ ActionMenu: () => null }));
vi.mock('./destination', () => ({ playbackDestinationAccessibility: () => ({}) }));
vi.mock('./useNowPlayingMenu', () => ({ useNowPlayingMenu: () => ({ entries: [], select: vi.fn() }) }));
vi.mock('../theme', () => ({ useColors: () => ({ text: '#FFFFFF', quiet: '#888888', grabber: '#666666' }) }));

describe('LyricButton', () => {
  it('fixes vertical size on both primary and translation/romanization texts so multi-line lyrics never truncate', () => {
    recordedTexts.length = 0;
    render(<LyricButton
      line="ネオンの光がアスファルトに溶ける"
      translation={'Neon no hikari ga asufaruto ni tokeru\nThe neon lights melt into the asphalt'}
      active
      onPress={vi.fn()}
    />);
    expect(recordedTexts).toHaveLength(2);
    for (const entry of recordedTexts) {
      expect(entry.modifiers).toContainEqual({ $type: 'fixedSize', params: { horizontal: false, vertical: true } });
    }
  });
});

describe('DeviceButton', () => {
  it.each([
    { label: 'with a long press', onLongPress: vi.fn() },
    { label: 'without a long press', onLongPress: undefined },
  ])('gives its view to the route picker to point at ($label)', ({ onLongPress }) => {
    const anchor = createRef<never>();
    render(<DeviceButton icon="airplay.audio" name="This iPad" highlighted={false} opensRoutePicker
      onPress={vi.fn()} onLongPress={onLongPress} anchorRef={anchor} />);
    expect(anchor.current).toBeInstanceOf(HTMLDivElement);
  });
});
