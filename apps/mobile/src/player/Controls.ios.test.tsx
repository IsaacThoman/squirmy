// @vitest-environment jsdom
import type { TrackSummary } from '@squirmy/contracts';
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRef } from 'react';
import { DeviceButton, LyricButton, TrackMenuButton } from './Controls.ios';

type Modifier = { $type: string; params?: unknown; handler?: () => void };
type ViewRecord = Record<string, unknown>;

const recordedTexts: { text: string; modifiers: Modifier[] }[] = [];
const recordedVStacks: { modifiers: Modifier[] }[] = [];
const recordedViews: ViewRecord[] = [];
const recordedSymbols: { name: string; size?: number; color?: string }[] = [];

vi.mock('@expo/ui/swift-ui', () => ({
  Button: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  Capsule: () => null,
  Host: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  Image: () => null,
  Menu: () => null,
  Rectangle: () => null,
  VStack: ({ children, modifiers = [] }: { children?: React.ReactNode; modifiers?: Modifier[] }) => {
    recordedVStacks.push({ modifiers });
    return <div>{children}</div>;
  },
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
    onLongPressGesture: (handler: () => void, minimumDuration?: number) => ({
      $type: 'onLongPressGesture',
      params: { minimumDuration },
      handler,
    }),
    onTapGesture: (handler: () => void) => ({ $type: 'onTapGesture', handler }),
    opacity: mod('opacity'),
    padding: mod('padding'),
  };
});
vi.mock('react-native', () => ({
  StyleSheet: { create: <T,>(styles: T) => styles, flatten: (value: unknown) => value },
  View: ({ children, ref, ...rest }: { children?: React.ReactNode; ref?: React.Ref<HTMLDivElement>; [key: string]: unknown }) => {
    recordedViews.push(rest);
    return <div ref={ref}>{children}</div>;
  },
}));
vi.mock('../library/trackActionList', () => ({ trackActionKey: vi.fn(), trackLinks: () => [] }));
vi.mock('../library/trackActions', () => ({ useRunTrackAction: () => vi.fn() }));
vi.mock('../native/Controls', () => ({
  IconButton: () => null,
  Symbol: (props: { name: string; size?: number; color?: string }) => {
    recordedSymbols.push(props);
    return null;
  },
  hitShape: { $type: 'hitShape' },
  plainButton: { $type: 'plainButton' },
}));
vi.mock('../native/ActionMenu', () => ({
  ActionMenu: ({ entries, updatesWhileOpen }: { entries: { id: string }[]; updatesWhileOpen?: boolean }) =>
    <button data-live={updatesWhileOpen}>{entries.map(entry => entry.id).join(' ')}</button>,
}));
vi.mock('./useNowPlayingMenu', () => ({
  useNowPlayingMenu: (track?: TrackSummary) => ({
    entries: [...track ? [{ id: track.id }] : [], { id: 'speed' }, { id: 'timer' }], select: vi.fn(),
  }),
}));
vi.mock('../theme', () => ({ useColors: () => ({ text: '#FFFFFF', quiet: '#888888', grabber: '#666666', accent: '#8B74F2', muted: '#999999' }) }));

beforeEach(() => {
  recordedTexts.length = 0;
  recordedVStacks.length = 0;
  recordedViews.length = 0;
  recordedSymbols.length = 0;
});

afterEach(cleanup);

describe('TrackMenuButton', () => {
  it('keeps the playback controls on the same live menu while the next song loads', () => {
    const menu = (id?: string) => <TrackMenuButton track={id ? { id } as TrackSummary : undefined} onPress={vi.fn()} />;
    const view = render(menu('first'));
    const button = view.getByRole('button');
    expect(button.dataset.live).toBe('true');
    expect(button.textContent).toBe('first speed timer');
    view.rerender(menu());
    expect(view.getByRole('button')).toBe(button);
    expect(button.textContent).toBe('speed timer');
    view.rerender(menu('second'));
    expect(button.textContent).toBe('second speed timer');
  });
});

describe('LyricButton', () => {
  it('fixes vertical size on both primary and translation/romanization texts so multi-line lyrics never truncate', () => {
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
    { label: 'default tap + long press', tapAction: 'devices' as const, longPressAction: 'airplay' as const, onPress: vi.fn(), onLongPress: vi.fn() },
    { label: 'swapped tap + long press', tapAction: 'airplay' as const, longPressAction: 'devices' as const, onPress: vi.fn(), onLongPress: vi.fn() },
    { label: 'tap only', tapAction: 'devices' as const, longPressAction: 'none' as const, onPress: vi.fn(), onLongPress: undefined },
    { label: 'long press only', tapAction: 'none' as const, longPressAction: 'airplay' as const, onPress: undefined, onLongPress: vi.fn() },
    { label: 'both disabled', tapAction: 'none' as const, longPressAction: 'none' as const, onPress: undefined, onLongPress: undefined },
  ])('gives its view to the route picker to point at ($label)', ({ tapAction, longPressAction, onPress, onLongPress }) => {
    const anchor = createRef<never>();
    render(<DeviceButton icon="ipad" name="This iPad" highlighted={false}
      tapAction={tapAction} longPressAction={longPressAction}
      onPress={onPress} onLongPress={onLongPress} anchorRef={anchor} />);
    expect(anchor.current).toBeInstanceOf(HTMLDivElement);
  });

  it('wires tap and long-press gestures and accessibility for default (devices / airplay) and swapped (airplay / devices)', () => {
    const onTap = vi.fn();
    const onLongPress = vi.fn();
    render(<DeviceButton icon="headphones" name="WH-1000XM5" highlighted
      tapAction="devices" longPressAction="airplay" onPress={onTap} onLongPress={onLongPress} />);

    const modifiers = recordedVStacks[0]!.modifiers;
    const tapMod = modifiers.find(m => m.$type === 'onTapGesture');
    const longMod = modifiers.find(m => m.$type === 'onLongPressGesture');
    expect(tapMod).toBeDefined();
    expect(longMod).toBeDefined();
    tapMod?.handler?.();
    longMod?.handler?.();
    expect(onTap).toHaveBeenCalledOnce();
    expect(onLongPress).toHaveBeenCalledOnce();

    expect(recordedViews[0]).toMatchObject({
      accessibilityRole: 'button',
      accessibilityLabel: 'Playback device: WH-1000XM5',
      accessibilityHint: 'Opens Playback Device',
      accessibilityActions: [{ name: 'airplay', label: 'AirPlay and Bluetooth' }],
    });

    recordedVStacks.length = 0;
    recordedViews.length = 0;
    const onAirPlay = vi.fn();
    const onDevices = vi.fn();
    render(<DeviceButton icon="headphones" name="WH-1000XM5" highlighted
      tapAction="airplay" longPressAction="devices" onPress={onAirPlay} onLongPress={onDevices} />);

    recordedVStacks[0]!.modifiers.find(m => m.$type === 'onTapGesture')?.handler?.();
    recordedVStacks[0]!.modifiers.find(m => m.$type === 'onLongPressGesture')?.handler?.();
    expect(onAirPlay).toHaveBeenCalledOnce();
    expect(onDevices).toHaveBeenCalledOnce();
    expect(recordedViews[0]).toMatchObject({
      accessibilityRole: 'button',
      accessibilityHint: 'Chooses AirPlay or Bluetooth',
      accessibilityActions: [{ name: 'devices', label: 'Playback Devices' }],
    });
  });

  it('claims holds as a no-op when only tap is enabled so releasing a long press never fires tap', () => {
    const onTap = vi.fn();
    render(<DeviceButton icon="headphones" name="WH-1000XM5" highlighted
      tapAction="devices" longPressAction="none" onPress={onTap} onLongPress={undefined} />);

    const modifiers = recordedVStacks[0]!.modifiers;
    const tapMod = modifiers.find(m => m.$type === 'onTapGesture');
    const longMod = modifiers.find(m => m.$type === 'onLongPressGesture');
    expect(tapMod).toBeDefined();
    expect(longMod).toBeDefined();

    longMod?.handler?.();
    expect(onTap).not.toHaveBeenCalled();
    tapMod?.handler?.();
    expect(onTap).toHaveBeenCalledOnce();

    expect(recordedViews[0]).toMatchObject({
      accessibilityRole: 'button',
      accessibilityHint: 'Opens Playback Device',
      accessibilityActions: undefined,
    });
  });

  it('attaches only long-press when tap is disabled, and exposes touch-and-hold accessibility', () => {
    const onLongPress = vi.fn();
    render(<DeviceButton icon="headphones" name="WH-1000XM5" highlighted
      tapAction="none" longPressAction="airplay" onPress={undefined} onLongPress={onLongPress} />);

    const modifiers = recordedVStacks[0]!.modifiers;
    expect(modifiers.find(m => m.$type === 'onTapGesture')).toBeUndefined();
    const longMod = modifiers.find(m => m.$type === 'onLongPressGesture');
    expect(longMod).toBeDefined();
    longMod?.handler?.();
    expect(onLongPress).toHaveBeenCalledOnce();

    expect(recordedViews[0]).toMatchObject({
      accessibilityRole: 'button',
      accessibilityHint: 'Touch and hold to choose AirPlay or Bluetooth',
      onAccessibilityTap: undefined,
      accessibilityActions: [{ name: 'airplay', label: 'AirPlay and Bluetooth' }],
    });
  });

  it('attaches no gestures or hit shape and uses text role when both gestures are disabled', () => {
    render(<DeviceButton icon="headphones" name="WH-1000XM5" highlighted
      tapAction="none" longPressAction="none" onPress={undefined} onLongPress={undefined} />);

    const modifiers = recordedVStacks[0]!.modifiers;
    expect(modifiers.find(m => m.$type === 'onTapGesture')).toBeUndefined();
    expect(modifiers.find(m => m.$type === 'onLongPressGesture')).toBeUndefined();
    expect(modifiers.find(m => m.$type === 'hitShape')).toBeUndefined();

    expect(recordedViews[0]).toMatchObject({
      accessibilityRole: 'text',
      accessibilityLabel: 'Playback device: WH-1000XM5',
      accessibilityHint: undefined,
      onAccessibilityTap: undefined,
      accessibilityActions: undefined,
    });
  });

  it('uses size 21 by default and forwards larger sizes for iPad transport rows', () => {
    render(<DeviceButton icon="laptopcomputer" name="MacBook Air" highlighted />);
    expect(recordedSymbols).toEqual([{ name: 'laptopcomputer', size: 21, color: '#8B74F2' }]);

    recordedSymbols.length = 0;
    render(<DeviceButton icon="laptopcomputer" name="MacBook Air" highlighted size={25} />);
    expect(recordedSymbols).toEqual([{ name: 'laptopcomputer', size: 25, color: '#8B74F2' }]);
  });
});
