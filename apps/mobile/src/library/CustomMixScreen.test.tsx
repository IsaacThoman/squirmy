// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { forwardRef, useEffect, useImperativeHandle, type PropsWithChildren, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addSource, draftFromSeeds, draftFromTemplate, type MixDraft } from './customMix';
import { CustomMixForm } from './CustomMixScreen';
import {
  blueprintsFirst, buildLabel, dividerOffsets, dockStep, initialSteps, moveRangeEnd, rangeLimits, rangeValueAt, stepTitle, togglePick,
} from './CustomMixStudio.android';

type Responder = {
  onPanResponderGrant?: (event: { nativeEvent: { locationX: number } }) => void;
  onPanResponderMove?: (event: unknown, gesture: { dx: number }) => void;
  onPanResponderRelease?: () => void;
};

const alert = vi.hoisted(() => vi.fn<typeof import('../dialog').showAlert>());
vi.mock('../dialog', () => ({ showAlert: alert }));

const harness = {
  alert,
  back: [] as (() => void)[],
  responders: [] as Responder[],
  editor: null as ReturnType<typeof fakeEditor> | null,
  artists: [] as { id: string; name: string; artwork: null }[],
};

vi.mock('react-native', () => {
  type ViewProps = PropsWithChildren<{
    accessibilityLabel?: string; accessibilityRole?: string;
    onLayout?: (event: { nativeEvent: { layout: { width: number; height: number } } }) => void;
  }>;
  const View = ({ children, accessibilityLabel, accessibilityRole, onLayout }: ViewProps) => {
    // Every view lays out 300 dp wide, so the sliders and the blend bar draw.
    useEffect(() => onLayout?.({ nativeEvent: { layout: { width: 300, height: 48 } } }), []);
    return <div aria-label={accessibilityLabel} data-role={accessibilityRole}>{children}</div>;
  };
  const ScrollView = forwardRef<{ scrollTo: () => void }, PropsWithChildren>(({ children }, ref) => {
    useImperativeHandle(ref, () => ({ scrollTo: () => {} }));
    return <div>{children}</div>;
  });
  return {
    View,
    ScrollView,
    Platform: { OS: 'android' },
    StyleSheet: { create: <T,>(styles: T) => styles },
    useWindowDimensions: () => ({ width: 360, height: 800, fontScale: 1, scale: 3 }),
    PanResponder: {
      create: (config: Responder) => {
        harness.responders.push(config);
        return { panHandlers: {} };
      },
    },
  };
});
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock('../systemBack', () => ({
  SystemBack: ({ enabled, onBack }: { enabled: boolean; onBack: () => void }) => {
    useEffect(() => {
      if (!enabled) return;
      harness.back.push(onBack);
      return () => { harness.back = harness.back.filter(item => item !== onBack); };
    }, [enabled, onBack]);
    return null;
  },
}));

vi.mock('../material', () => {
  type Press = { onPress?: () => void };
  const colors = new Proxy({}, { get: () => '#000000' });
  return {
    Button: ({ label, onPress, disabled }: Press & { label: string; disabled?: boolean }) => <button disabled={disabled} onClick={onPress}>{label}</button>,
    IconButton: ({ accessibilityLabel, onPress }: Press & { accessibilityLabel: string }) => <button aria-label={accessibilityLabel} onClick={onPress} />,
    Card: ({ children }: PropsWithChildren) => <section>{children}</section>,
    Chip: ({ label, selected, onPress, accessibilityLabel }: Press & { label: string; selected?: boolean; accessibilityLabel?: string }) =>
      <button aria-label={accessibilityLabel ?? label} aria-pressed={Boolean(selected)} onClick={onPress}>{label}</button>,
    ChoiceDialog: () => null,
    ConnectedButtonGroup: ({ options, value, onChange }: { options: { key: string; label: string }[]; value: string | null; onChange: (key: string) => void }) =>
      <div>{options.map(option => <button key={option.key} aria-pressed={value === option.key} onClick={() => onChange(option.key)}>{option.label}</button>)}</div>,
    DropdownMenu: () => null,
    MenuAnchor: ({ children }: PropsWithChildren) => <>{children}</>,
    ListGroup: ({ children }: PropsWithChildren) => <div>{children}</div>,
    ListItem: ({ headline, supporting, trailing, onPress, accessibilityLabel }: Press & {
      headline: string; supporting?: string; trailing?: ReactNode; accessibilityLabel?: string;
    }) => <div role="button" aria-label={accessibilityLabel ?? headline} onClick={onPress}>{headline}{supporting ? ` ${supporting}` : ''}{trailing}</div>,
    LoadingIndicator: () => null,
    SectionHeader: ({ title }: { title: string }) => <h2>{title}</h2>,
    Text: ({ children }: PropsWithChildren) => <span>{children}</span>,
    TextField: ({ label, value, onChangeText }: { label: string; value: string; onChangeText: (text: string) => void }) =>
      <input aria-label={label} value={value} onChange={event => onChangeText(event.target.value)} />,
    Touchable: ({ children, onPress, accessibilityLabel, accessibilityState }: Press & PropsWithChildren<{
      accessibilityLabel?: string; accessibilityState?: { checked?: boolean };
    }>) => <div role="button" aria-label={accessibilityLabel} aria-pressed={accessibilityState?.checked} onClick={onPress}>{children}</div>,
    gutter: 16,
    haptics: new Proxy({}, { get: () => () => {} }),
    list: { padding: 16, segmentOuter: 16, segmentInner: 4 },
    shape: { small: 8, medium: 12, large: 16, extraLarge: 28, full: 999 },
    useKeyboardInset: () => 0,
    useM3Colors: () => colors,
  };
});
vi.mock('../ui', () => ({ Icon: () => null, Cover: () => null }));
vi.mock('../account/SettingsList', () => ({
  ChoiceItem: ({ headline }: { headline: string }) => <div>{headline}</div>,
  Note: ({ children }: PropsWithChildren) => <p>{children}</p>,
  SettingsSection: ({ title, children }: PropsWithChildren<{ title?: string }>) => <section>{title ? <h3>{title}</h3> : null}{children}</section>,
  SwitchItem: ({ headline }: { headline: string }) => <div>{headline}</div>,
}));
vi.mock('../data/queries', () => ({ useGenres: () => ({ data: [{ name: 'Rock' }], isError: false }) }));
vi.mock('./MadeCover', () => ({ MadeCover: () => null }));
vi.mock('./CustomMixChrome', () => ({
  CustomMixHeader: ({ title, onClose, action, iconLabel }: { title: string; onClose: () => void; action?: ReactNode; iconLabel: string }) =>
    <header><button aria-label={iconLabel} onClick={onClose} /><h1>{title}</h1>{action}</header>,
}));
vi.mock('./useCustomMixEditor', () => ({
  useCustomMixEditor: () => harness.editor,
  useMixStarterData: () => ({ artists: harness.artists, covers: [], loading: false }),
  useSeedSearch: () => ({ results: [], loading: false }),
  useSeedName: (_kind: string, id: string, known?: string) => known ?? id,
}));

function fakeEditor(draft: MixDraft) {
  return {
    draft,
    editing: false,
    changed: false,
    applyTemplate: vi.fn(),
    applySeeds: vi.fn(),
    canAddSource: true,
    setName: vi.fn(),
    addSource: vi.fn(),
    removeSource: vi.fn(),
    updateSource: vi.fn(),
    setWeight: vi.fn(),
    setDiscoveryBalance: vi.fn(),
    adjustBlendDivider: vi.fn(),
    toggleVibe: vi.fn(),
    toggleDecade: vi.fn(),
    excludeGenre: vi.fn(),
    addSeed: vi.fn(),
    removeSeed: vi.fn(),
    seedNames: new Map<string, string>(),
    seedArtworks: new Map(),
    setFilters: vi.fn(),
    setSchedule: vi.fn(),
    toggleWeekday: vi.fn(),
    set: vi.fn(),
    refreshPreview: vi.fn(),
    preview: { label: '30 songs · 2 hr', tracks: [], trackCount: 30, durationMs: 7_200_000, loading: false, failed: false },
    blocker: null as string | null,
    saving: false,
    failure: null as string | null,
    save: vi.fn(),
  };
}

const artists = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `a${index}`, name: `Artist ${index}`, artwork: null }));
// Seeds are UUIDs, or the recipe doesn't pass the contract.
const seedId = '6f1c1e2a-3b4d-4c5e-8f60-718293a4b5c6';
const mix = { id: 'm1', name: 'Mine' } as unknown as Parameters<typeof CustomMixForm>[0]['mix'];
const title = () => screen.getByRole('heading', { level: 1 }).textContent;
const pressBack = () => act(() => {
  harness.back[harness.back.length - 1]?.();
});

beforeEach(() => {
  harness.alert.mockClear();
  harness.back = [];
  harness.responders = [];
  harness.artists = artists(6);
  harness.editor = fakeEditor(draftFromSeeds([{ kind: 'artists', id: seedId, name: 'Artist 1' }], [], 'UTC'));
});
afterEach(cleanup);

describe('studio helpers', () => {
  it('opens a new mix on the start canvas and an edited or blueprint mix in the studio', () => {
    expect(initialSteps(false, false)).toEqual(['start']);
    expect(initialSteps(true, false)).toEqual(['studio']);
    expect(initialSteps(false, true)).toEqual(['studio']);
  });

  it('titles each step in sentence case', () => {
    expect(stepTitle('start', false)).toBe('New mix');
    expect(stepTitle('studio', true)).toBe('Edit mix');
    expect(stepTitle('sound', false)).toBe('Sound & filters');
    expect(stepTitle('schedule', false)).toBe('Refresh & order');
    expect(stepTitle('preview', true)).toBe('Preview mix');
  });

  it('opens Refresh & order from Refresh and Order, Sound & filters from Sound and Filters', () => {
    expect(['schedule', 'order', 'sound', 'filters'].map(id => dockStep(id as never))).toEqual(['schedule', 'schedule', 'sound', 'sound']);
  });

  it('names the build action by what was picked', () => {
    expect(buildLabel([{ kind: 'artists' }])).toBe('Build mix with 1 artist');
    expect(buildLabel([{ kind: 'artists' }, { kind: 'artists' }])).toBe('Build mix with 2 artists');
    expect(buildLabel([{ kind: 'artists' }, { kind: 'albums' }])).toBe('Build mix');
  });

  it('leads with blueprints under four artists', () => {
    expect(blueprintsFirst(3)).toBe(true);
    expect(blueprintsFirst(4)).toBe(false);
  });

  it('toggles a pick and holds each kind to ten', () => {
    const seed = (id: string) => ({ kind: 'artists' as const, id, name: id });
    const one = togglePick([], seed('x'));
    expect(one).toEqual([seed('x')]);
    expect(togglePick(one, seed('x'))).toEqual([]);
    const ten = Array.from({ length: 10 }, (_, index) => seed(`s${index}`));
    expect(togglePick(ten, seed('eleven'))).toHaveLength(10);
    expect(togglePick(ten, { kind: 'albums', id: 'al', name: 'al' })).toHaveLength(11);
  });

  it('reads a slider position in whole steps within its ends', () => {
    expect(rangeValueAt(150, 300, 0, 100)).toBe(50);
    expect(rangeValueAt(-20, 300, 30, 260)).toBe(30);
    expect(rangeValueAt(400, 300, 30, 260)).toBe(260);
    expect(rangeValueAt(100, 300, 0, 100, 5)).toBe(35);
    expect(rangeValueAt(10, 0, 30, 260)).toBe(30);
  });

  it('keeps a range’s ends from crossing and leaves an end at the track’s end unlimited', () => {
    expect(moveRangeEnd([20, 60], 0, 80)).toEqual([60, 60]);
    expect(moveRangeEnd([20, 60], 1, 10)).toEqual([20, 20]);
    expect(rangeLimits([0, 100], 0, 100)).toEqual([null, null]);
    expect(rangeLimits([40, 260], 30, 260)).toEqual([40, null]);
  });

  it('places the blend dividers at the running share', () => {
    expect(dividerOffsets([60, 40], 300)).toEqual([180]);
    expect(dividerOffsets([25, 25, 50], 200)).toEqual([50, 100]);
    expect(dividerOffsets([100], 300)).toEqual([]);
  });
});

describe('CustomMixForm on Android', () => {
  it('asks before closing a changed mix, but lets inner pages go back to the editor', () => {
    const onClose = vi.fn();
    harness.editor!.changed = true;
    render(<CustomMixForm mix={mix} onClose={onClose} onSaved={vi.fn()} />);
    fireEvent.click(screen.getByLabelText(/^Sound, /));
    pressBack();
    expect(title()).toBe('Edit mix');
    expect(harness.alert).not.toHaveBeenCalled();

    pressBack();
    expect(harness.alert).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
    expect(harness.alert.mock.calls[0]![2]).toContainEqual({ text: 'Keep editing', style: 'cancel' });

    fireEvent.click(screen.getByLabelText('Close'));
    expect(harness.alert).toHaveBeenCalledTimes(2);
    expect(onClose).not.toHaveBeenCalled();
    act(() => harness.alert.mock.calls[1]![2]?.find(button => button.style === 'destructive')?.onPress?.());
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('discards a new draft only after confirmation, then leaves the starting page normally', () => {
    const onClose = vi.fn();
    render(<CustomMixForm onClose={onClose} onSaved={vi.fn()} />);
    harness.editor!.changed = true;
    fireEvent.click(screen.getByText('From scratch'));
    fireEvent.click(screen.getByLabelText('Back'));
    expect(screen.getByText('Create')).toBeTruthy();
    expect(harness.alert).toHaveBeenCalledOnce();
    act(() => harness.alert.mock.calls[0]![2]?.find(button => button.style === 'destructive')?.onPress?.());
    expect(screen.getByText('From scratch')).toBeTruthy();
    expect(harness.back).toHaveLength(0);
    fireEvent.click(screen.getByLabelText('Close'));
    expect(onClose).toHaveBeenCalledOnce();
    expect(harness.alert).toHaveBeenCalledOnce();
  });

  it('builds a new mix from picked artists, then steps back to the start canvas', () => {
    render(<CustomMixForm onClose={vi.fn()} onSaved={vi.fn()} />);
    expect(title()).toBe('New mix');
    expect(screen.getByLabelText('Close')).toBeTruthy();
    // Six artists: the bubbles lead, the blueprints follow.
    const headings = screen.getAllByRole('heading', { level: 2 }).map(heading => heading.textContent);
    expect(headings.indexOf('Spark from your library')).toBeLessThan(headings.indexOf('Or start from a blueprint'));
    expect(screen.queryByText(/^Build mix/)).toBeNull();

    fireEvent.click(screen.getByLabelText('Artist 2'));
    expect(screen.getByLabelText('Artist 2').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByText('Build mix with 1 artist'));
    expect(harness.editor!.applySeeds).toHaveBeenCalledWith([{ kind: 'artists', id: 'a2', name: 'Artist 2', artwork: null }], []);
    expect(screen.getByLabelText('Back')).toBeTruthy();
    expect(screen.getByText('Create')).toBeTruthy();

    pressBack();
    expect(title()).toBe('New mix');
    expect(screen.getByLabelText('Close')).toBeTruthy();
    // The picks stay for another go.
    expect(screen.getByText('Build mix with 1 artist')).toBeTruthy();
  });

  it('leads with blueprints when there are few artists, and starts from one', () => {
    harness.artists = artists(2);
    render(<CustomMixForm onClose={vi.fn()} onSaved={vi.fn()} />);
    const headings = screen.getAllByRole('heading', { level: 2 }).map(heading => heading.textContent);
    expect(headings.indexOf('Or start from a blueprint')).toBeLessThan(headings.indexOf('Spark from your library'));
    fireEvent.click(screen.getByText('From scratch'));
    expect(harness.editor!.applyTemplate).toHaveBeenCalledWith('blank');
    expect(screen.getByLabelText('Back')).toBeTruthy();
  });

  it('opens an edited mix in the studio, pushes the dock’s views and pops them one at a time', () => {
    const onClose = vi.fn();
    render(<CustomMixForm mix={mix} onClose={onClose} onSaved={vi.fn()} />);
    expect(title()).toBe('Edit mix');
    expect(screen.getByText('Save')).toBeTruthy();
    expect(harness.back).toHaveLength(0);

    fireEvent.click(screen.getByLabelText(/^Sound, /));
    expect(title()).toBe('Sound & filters');
    expect(screen.getByText('Energy')).toBeTruthy();
    pressBack();
    expect(title()).toBe('Edit mix');

    fireEvent.click(screen.getByLabelText(/^Order, /));
    expect(title()).toBe('Refresh & order');
    fireEvent.click(screen.getByLabelText('Back'));
    expect(title()).toBe('Edit mix');

    fireEvent.click(screen.getByLabelText('Close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('holds Save while the mix can’t be saved', () => {
    harness.editor = { ...fakeEditor(harness.editor!.draft), blocker: 'Name the mix' };
    render(<CustomMixForm mix={mix} onClose={vi.fn()} onSaved={vi.fn()} />);
    expect((screen.getByText('Save') as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows a seed mix’s seeds and discovery balance, and its vibe chips in step with the filters', () => {
    const draft = harness.editor!.draft;
    harness.editor = fakeEditor({ ...draft, excludeFromTaste: true });
    harness.editor.seedNames.set(seedId, 'Artist 1');
    render(<CustomMixForm mix={mix} onClose={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.getByText('Artist 1')).toBeTruthy();
    expect(screen.getByText('Balanced').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByText('All new'));
    expect(harness.editor.setDiscoveryBalance).toHaveBeenCalledWith('discover');

    expect(screen.getByLabelText('Private').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByLabelText('Upbeat').getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(screen.getByLabelText('Upbeat'));
    expect(harness.editor.toggleVibe).toHaveBeenCalledWith('upbeat');

    fireEvent.click(screen.getByText('Edit blend'));
    expect(screen.getByText('Add source')).toBeTruthy();
    expect(screen.getByText('Simple view')).toBeTruthy();
  });

  it('shares a blend between sources by dragging a divider', () => {
    const blended = addSource(draftFromTemplate('daily-library', 'UTC'), 'releases');
    harness.editor = fakeEditor(blended);
    render(<CustomMixForm mix={mix} onClose={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.queryByText('Simple view')).toBeNull();
    const divider = harness.responders[0]!;
    act(() => {
      divider.onPanResponderGrant?.({ nativeEvent: { locationX: 0 } });
      divider.onPanResponderMove?.({}, { dx: 30 });
      divider.onPanResponderMove?.({}, { dx: 45 });
      divider.onPanResponderRelease?.();
    });
    // 300 dp wide: 30 dp is 10%, then 5% more.
    expect(harness.editor.adjustBlendDivider.mock.calls).toEqual([[0, 10], [0, 5]]);
  });

  it('sets a range as the finger lifts from the slider', () => {
    render(<CustomMixForm mix={mix} onClose={vi.fn()} onSaved={vi.fn()} />);
    harness.responders = [];
    fireEvent.click(screen.getByLabelText(/^Filters, /));
    expect(title()).toBe('Sound & filters');
    const [energy, tempo] = harness.responders;
    act(() => {
      energy!.onPanResponderGrant?.({ nativeEvent: { locationX: 240 } });
      energy!.onPanResponderMove?.({}, { dx: -90 });
      energy!.onPanResponderRelease?.();
    });
    expect(harness.editor!.setFilters).toHaveBeenLastCalledWith({ energyMin: null, energyMax: 0.5 });
    act(() => {
      tempo!.onPanResponderGrant?.({ nativeEvent: { locationX: 30 } });
      tempo!.onPanResponderRelease?.();
    });
    expect(harness.editor!.setFilters).toHaveBeenLastCalledWith({ bpmMin: 53, bpmMax: null });
  });

  it('shows the preview’s songs, length and artists, and refreshes its sample', () => {
    const tracks = [
      { id: 't1', title: 'One', artistCredit: 'A', artists: [{ id: 'x' }], album: null },
      { id: 't2', title: 'Two', artistCredit: 'B', artists: [{ id: 'y' }], album: null },
      { id: 't3', title: 'Three', artistCredit: 'A', artists: [{ id: 'x' }], album: null },
    ];
    const editor = fakeEditor(harness.editor!.draft);
    harness.editor = { ...editor, preview: { ...editor.preview, tracks: tracks as never, trackCount: 3 } };
    render(<CustomMixForm mix={mix} onClose={vi.fn()} onSaved={vi.fn()} />);
    fireEvent.click(screen.getByText('See all 3'));
    expect(title()).toBe('Preview mix');
    expect(screen.getByLabelText('Songs, 3')).toBeTruthy();
    expect(screen.getByLabelText('Duration, 2 hr')).toBeTruthy();
    expect(screen.getByLabelText('Artists, 2')).toBeTruthy();
    expect(screen.getByText('Three A')).toBeTruthy();
    fireEvent.click(screen.getByText('Refresh sample'));
    expect(harness.editor.refreshPreview).toHaveBeenCalled();
    expect(screen.getByText('Save')).toBeTruthy();
  });
});
