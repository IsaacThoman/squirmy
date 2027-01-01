// @vitest-environment jsdom
import { Children, isValidElement, useEffect, useState, type ReactNode } from 'react';
import type { TrackSummary } from '@squirmy/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '../../test/render';
import * as Native from 'react-native';
import { buildTitle, CustomMixForm } from './CustomMixScreen.ios';
import { draftFromSeeds, draftFromTemplate, type MixDraft } from './customMix';

type AlertButton = { text: string; onPress?: () => void };
type Props = { children?: ReactNode; [key: string]: unknown };
type Modifier = { a11y?: string; tag?: string | number; selected?: boolean; disabled?: boolean; height?: number; width?: number; hitShape?: boolean; separator?: number };

const harness = {
  preventRemoveCallback: null as ((args: { repeat: () => void }) => void) | null,
  alertButtons: [] as AlertButton[],
  warn: vi.fn(),
  savedHandler: null as ((mix: unknown, created: boolean) => void) | null,
  push: vi.fn(),
  /** Pages pushed inside the sheet, drawn after the first. */
  pages: [] as string[],
  editor: null as unknown as ReturnType<typeof makeEditor>,
  starter: { artists: [] as { id: string; name: string; artwork: null }[], covers: [], loading: false },
  search: { results: [] as { kind: 'artists' | 'albums' | 'tracks'; id: string; title: string; subtitle: string; artwork: null }[], loading: false },
};

function makeEditor(draft: MixDraft, tracks: TrackSummary[] = []) {
  return {
    draft,
    changed: true,
    saving: false,
    blocker: null as string | null,
    failure: null as string | null,
    canAddSource: true,
    seedNames: new Map<string, string>([['a1', 'Alvvays'], ['a2', 'Beach House']]),
    seedArtworks: new Map(),
    preview: { label: '30 songs, 2 hr', tracks, trackCount: tracks.length, durationMs: 125 * 60_000, loading: false, failed: false },
    save: vi.fn(), applyTemplate: vi.fn(), applySeeds: vi.fn(), setName: vi.fn(), set: vi.fn(), addSource: vi.fn(), removeSource: vi.fn(),
    updateSource: vi.fn(), setWeight: vi.fn(), setDiscoveryBalance: vi.fn(), adjustBlendDivider: vi.fn(), toggleVibe: vi.fn(),
    toggleDecade: vi.fn(), excludeGenre: vi.fn(), addSeed: vi.fn(), removeSeed: vi.fn(), setFilters: vi.fn(), setSchedule: vi.fn(),
    toggleWeekday: vi.fn(), refreshPreview: vi.fn(),
  };
}

const track = (id: string, artist: string): TrackSummary => ({
  id, title: `Song ${id}`, artistCredit: artist, artists: [{ id: `artist-${artist}`, name: artist }], album: null,
} as unknown as TrackSummary);

vi.mock('../accentColor', () => ({ useAccentColor: () => 'purple' }));
vi.mock('../backgroundColor', () => ({ useBackgroundColor: () => ({ color: 'default', overrideBackdrop: false }), useOverridesBackdrop: () => false }));
vi.mock('expo-router/react-navigation', () => ({
  // Mirrors expo-router's dev check (`useWarnOnStalePreventRemoveDev`): warns if `repeat` or
  // `disablePrevention` is called while `preventRemove` remains `true`.
  usePreventRemove: (preventRemove: boolean, callback: (args: { repeat: () => void }) => void) => {
    const [checked, setChecked] = useState(false);
    useEffect(() => {
      if (!checked) return;
      setChecked(false);
      if (preventRemove) harness.warn('stale preventRemove');
    }, [checked, preventRemove]);
    const disablePrevention = () => setChecked(true);
    harness.preventRemoveCallback = args => callback({
      repeat: () => {
        disablePrevention();
        args.repeat();
      },
    });
    return disablePrevention;
  },
}));
vi.mock('../dialog', () => ({
  showAlert: (_title: string, _message: string | undefined, buttons: AlertButton[]) => {
    harness.alertButtons = buttons;
  },
}));

// SwiftUI views as plain DOM, so the tests find them by role and name. Modifiers carry what the tests read.
vi.mock('@expo/ui/swift-ui', () => {
  const mods = (props: Props) => (props.modifiers as Modifier[] | undefined) ?? [];
  const a11y = (props: Props) => mods(props).find(item => item.a11y)?.a11y;
  const Pass = (props: Props) => <div aria-label={a11y(props)}
    data-hit-width={mods(props).some(item => item.hitShape) ? mods(props).find(item => item.width)?.width : undefined}
    data-hit-height={mods(props).some(item => item.hitShape) ? mods(props).find(item => item.height)?.height : undefined}
    data-separator={mods(props).find(item => item.separator !== undefined)?.separator}>{props.children}</div>;
  return {
    Button: (props: Props) => <button type="button" aria-label={a11y(props) ?? (props.label as string | undefined)}
      aria-pressed={mods(props).some(item => item.selected) || undefined} disabled={mods(props).some(item => item.disabled)}
      onClick={() => (props.onPress as (() => void) | undefined)?.()}>{props.label as string}{props.children}</button>,
    Divider: () => null,
    Grid: Object.assign(Pass, { Row: Pass }),
    HStack: Pass,
    VStack: Pass,
    ScrollView: Pass,
    Spacer: () => null,
    SwipeActions: Object.assign(Pass, { Actions: Pass }),
    Menu: (props: Props) => <div aria-label={a11y(props)}>{props.label as ReactNode}{props.children}</div>,
    Picker: (props: Props) => <div role="radiogroup" aria-label={a11y(props)}>
      {Children.map(props.children, child => isValidElement<Props>(child)
        ? <button type="button" aria-pressed={mods(child.props).find(item => item.tag !== undefined)?.tag === props.selection}
          onClick={() => (props.onSelectionChange as (value: unknown) => void)(mods(child.props).find(item => item.tag !== undefined)?.tag)}>
          {child.props.children}
        </button>
        : null)}
    </div>,
    ProgressView: () => <span role="progressbar" />,
    Section: (props: Props) => <section aria-label={props.title as string | undefined}>
      {Boolean(props.title) && <h2>{props.title as string}</h2>}{props.children}{props.footer as ReactNode}
    </section>,
    Text: ({ children }: Props) => <span>{children}</span>,
    TextField: (props: Props) => <input aria-label={a11y(props) ?? (props.placeholder as string)}
      onChange={event => (props.onTextChange as (text: string) => void)(event.target.value)} />,
    Toggle: (props: Props) => <label>
      <input type="checkbox" checked={Boolean(props.isOn)} onChange={event => (props.onIsOnChange as (on: boolean) => void)(event.target.checked)} />
      {props.children}
    </label>,
    useNativeState: (value: unknown) => ({ value }),
  };
});
vi.mock('@expo/ui/swift-ui/modifiers', () => {
  const mod = () => ({});
  return {
    accessibilityAddTraits: (traits: string[]) => ({ selected: traits.includes('isSelected') }),
    accessibilityHidden: mod, accessibilityLabel: (a11y: string) => ({ a11y }), background: mod, disabled: (disabled?: boolean) => ({ disabled }),
    alignmentGuide: (guide: string, value: number) => guide === 'listRowSeparatorLeading' ? { separator: value } : {},
    frame: (size: { width?: number; height?: number; minHeight?: number }) => ({ width: size.width, height: size.height ?? size.minHeight }),
    fixedSize: mod, font: mod, foregroundStyle: mod, keyboardType: mod, lineLimit: mod, listRowBackground: mod, listRowInsets: mod, listSectionMargins: mod, menuIndicator: mod,
    strokeBorder: mod,
    minimumScaleFactor: mod, monospacedDigit: mod, multilineTextAlignment: mod, padding: mod, pickerStyle: mod, tag: (tag: string | number) => ({ tag }),
    shapes: { capsule: mod, circle: mod, roundedRectangle: mod },
  };
});
vi.mock('../data/queries', () => ({ useGenres: () => ({ data: [{ name: 'Indie' }] }) }));
vi.mock('../native/Controls', () => ({
  IconButton: ({ label, onPress }: { label: string; onPress: () => void }) => <button type="button" aria-label={label} onClick={onPress} />,
  NativeCover: () => null, Symbol: () => null, TrackCover: () => null, hitShape: { hitShape: true }, plainButton: {},
}));
vi.mock('../SheetStack', () => ({
  SheetLink: ({ page, title }: { page: string; title: string }) => <button type="button" onClick={() => harness.push(page)}>{title}</button>,
  SheetPage: ({ title, children }: { title: string; children?: ReactNode }) => <div role="region" aria-label={title}>{children}</div>,
  SheetStack: ({ children, pages }: { children?: ReactNode; pages?: (page: string) => ReactNode }) => <>
    {children}
    {harness.pages.map(page => <div key={page}>{pages?.(page)}</div>)}
  </>,
  useProminentTint: () => '#6A50C4',
  useSheetNavigation: () => ({ path: harness.pages, push: harness.push, pop: vi.fn() }),
}));
vi.mock('../SheetUI', () => ({
  SheetAction: ({ title, confirms, onPress }: { title: string; confirms?: boolean; onPress: () => void }) => confirms
    ? null : <button type="button" onClick={onPress}>{title}</button>,
  SheetPickerRow: ({ label, value, options, onChange }: { label: string; value: unknown; options: { value: unknown; label: string }[]; onChange: (value: unknown) => void }) =>
    <div role="group" aria-label={label}>
      {options.map(option => <button key={String(option.value)} type="button" aria-pressed={option.value === value} onClick={() => onChange(option.value)}>{option.label}</button>)}
    </div>,
}));
vi.mock('../theme', () => ({
  iosSheetColors: { background: { dark: '#1C1C1E', light: '#F2F2F7' }, row: { dark: '#2C2C2E', light: '#FFFFFF' } },
  radii: { largeCover: 9, rowCover: 5, card: 12, row: 10, tile: 8 },
  useAppearance: () => 'dark',
  useColors: () => ({ text: '#fff', muted: '#888', quiet: '#666', accent: '#8B74F2', danger: '#f00', chip: '#333', selection: '#222', stroke: '#444' }),
}));
vi.mock('./CustomMixStudio.ios', () => ({
  MadeCoverPicture: ({ made }: { made: { name: string } }) => <div aria-label={`Cover: ${made.name}`} />,
  SeedBubble: () => null,
  BlendBar: ({ segments, onAdjust }: { segments: { label: string; percent: number }[]; onAdjust: (divider: number, delta: number) => void }) =>
    <button type="button" aria-label={`Blend: ${segments.map(segment => `${segment.label} ${segment.percent}%`).join(', ')}`} onClick={() => onAdjust(0, 5)} />,
  RangeSlider: ({ label, onChange }: { label: string; onChange: (low: number | null, high: number | null) => void }) =>
    <button type="button" aria-label={`Range: ${label}`} onClick={() => onChange(20, null)} />,
}));
vi.mock('./useCustomMixEditor', () => ({
  useCustomMixEditor: ({ onSaved }: { onSaved: (mix: unknown, created: boolean) => void }) => {
    harness.savedHandler = onSaved;
    return harness.editor;
  },
  useMixStarterData: () => harness.starter,
  useSeedName: (_kind: string, id: string, known?: string) => known ?? id,
  useSeedSearch: (query: string) => (query ? harness.search : { results: [], loading: false }),
}));

const seedDraft = () => draftFromSeeds([
  { kind: 'artists', id: 'a1', name: 'Alvvays' }, { kind: 'artists', id: 'a2', name: 'Beach House' },
], [], 'UTC');
const artists = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `s${index}`, name: `Artist ${index}`, artwork: null }));

beforeEach(() => {
  harness.preventRemoveCallback = null;
  harness.alertButtons = [];
  harness.warn.mockReset();
  harness.savedHandler = null;
  harness.push = vi.fn();
  harness.pages = [];
  harness.editor = makeEditor(draftFromTemplate('blank', 'UTC'));
  harness.starter = { artists: artists(6), covers: [], loading: false };
  harness.search = { results: [], loading: false };
});

describe('CustomMixForm preventRemove sync', () => {
  it('sets preventRemove to false when discarding changes so repeat() does not warn', () => {
    const repeat = vi.fn();
    render(<CustomMixForm template="blank" onClose={vi.fn()} onSaved={vi.fn()} />);
    act(() => {
      harness.preventRemoveCallback?.({ repeat });
    });
    const discard = harness.alertButtons.find(button => button.text === 'Discard Changes');
    expect(discard).toBeDefined();
    expect(harness.alertButtons.find(button => button.text === 'Keep Editing')).toBeDefined();
    act(() => {
      discard?.onPress?.();
    });
    expect(repeat).toHaveBeenCalledTimes(1);
    expect(harness.warn).not.toHaveBeenCalled();
  });

  it('sets preventRemove to false when saving so disablePrevention() does not warn', () => {
    const onSaved = vi.fn();
    render(<CustomMixForm template="blank" onClose={vi.fn()} onSaved={onSaved} />);
    act(() => {
      harness.savedHandler?.({ id: 'm1' }, true);
    });
    expect(onSaved).toHaveBeenCalledWith({ id: 'm1' }, true);
    expect(harness.warn).not.toHaveBeenCalled();
  });
});

describe('Start canvas', () => {
  it('names what the build button starts from', () => {
    expect(buildTitle([{ kind: 'artists' }])).toBe('Build Mix with 1 Artist');
    expect(buildTitle([{ kind: 'artists' }, { kind: 'artists' }])).toBe('Build Mix with 2 Artists');
    expect(buildTitle([{ kind: 'artists' }, { kind: 'albums' }])).toBe('Build Mix');
  });

  it('builds a mix from the artist bubbles picked', () => {
    render(<CustomMixForm onClose={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.queryByText(/Build Mix/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Artist 0' }));
    fireEvent.click(screen.getByRole('button', { name: 'Artist 2' }));
    expect(screen.getByRole('button', { name: 'Artist 0' }).getAttribute('aria-pressed')).toBe('true');
    // A second tap takes a pick off again.
    fireEvent.click(screen.getByRole('button', { name: 'Artist 2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Artist 3' }));
    fireEvent.click(screen.getByRole('button', { name: 'Build Mix with 2 Artists' }));
    expect(harness.editor.applySeeds).toHaveBeenCalledWith([
      { kind: 'artists', id: 's0', name: 'Artist 0', artwork: null },
      { kind: 'artists', id: 's3', name: 'Artist 3', artwork: null },
    ], []);
    expect(harness.push).toHaveBeenCalledWith('edit');
  });

  it('adds what the search finds to the picks', () => {
    harness.search = { results: [{ kind: 'albums', id: 'al1', title: 'Bloom', subtitle: 'Album · Beach House', artwork: null }], loading: false };
    render(<CustomMixForm onClose={vi.fn()} onSaved={vi.fn()} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Artists, Albums or Songs' }), { target: { value: 'bloom' } });
    fireEvent.click(screen.getByRole('button', { name: 'Bloom, Album · Beach House' }));
    // The pick joins the bubbles, and with an album in it the button just builds.
    expect(screen.getByRole('button', { name: 'Bloom' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Build Mix' }));
    expect(harness.editor.applySeeds).toHaveBeenCalledWith([{ kind: 'albums', id: 'al1', name: 'Bloom', artwork: null }], []);
  });

  it('starts from a blueprint, and leads with them when there are few artists', () => {
    harness.starter = { artists: artists(2), covers: [], loading: false };
    render(<CustomMixForm onClose={vi.fn()} onSaved={vi.fn()} />);
    const headings = screen.getAllByRole('heading').map(heading => heading.textContent);
    expect(headings.indexOf('Or Start From a Blueprint')).toBeLessThan(headings.indexOf('Spark From Your Library'));
    fireEvent.click(screen.getByRole('button', { name: 'Wind Down, Low energy · Private' }));
    expect(harness.editor.applyTemplate).toHaveBeenCalledWith('wind-down');
    expect(harness.push).toHaveBeenCalledWith('edit');
    fireEvent.click(screen.getByRole('button', { name: 'From Scratch, Choose the sources yourself' }));
    expect(harness.editor.applyTemplate).toHaveBeenCalledWith('blank');
  });

  it('leads with the artists when there are enough of them', () => {
    render(<CustomMixForm onClose={vi.fn()} onSaved={vi.fn()} />);
    const headings = screen.getAllByRole('heading').map(heading => heading.textContent);
    expect(headings.indexOf('Spark From Your Library')).toBeLessThan(headings.indexOf('Or Start From a Blueprint'));
  });
});

describe('Studio', () => {
  it('gives the refresh, add and vibe buttons at least 44 points of touch height', () => {
    harness.editor = makeEditor(seedDraft());
    render(<CustomMixForm template="blank" onClose={vi.fn()} onSaved={vi.fn()} />);
    for (const name of ['Refresh Preview', 'Add Artists, Albums or Songs', 'Upbeat']) {
      const label = screen.getByRole('button', { name }).firstElementChild;
      expect(Number(label?.getAttribute('data-hit-height'))).toBeGreaterThanOrEqual(44);
    }
  });

  it('shows a seed-led mix as its seeds and reach, and opens the blend', () => {
    harness.editor = makeEditor(seedDraft());
    render(<CustomMixForm template="blank" onClose={vi.fn()} onSaved={vi.fn()} />);
    const basedOn = screen.getByRole('region', { name: 'Based On' });
    expect(within(basedOn).getByText('Alvvays')).toBeTruthy();
    fireEvent.click(within(basedOn).getByRole('button', { name: 'Remove Beach House' }));
    expect(harness.editor.removeSeed).toHaveBeenCalledWith(harness.editor.draft.sources[0]!.key, 'artists', 'a2');

    const reach = screen.getByRole('radiogroup', { name: 'Mix In' });
    expect(within(reach).getByRole('button', { name: 'Balanced' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(within(reach).getByRole('button', { name: 'All New' }));
    expect(harness.editor.setDiscoveryBalance).toHaveBeenCalledWith('discover');

    expect(screen.queryByRole('button', { name: /^Blend:/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Blend' }));
    fireEvent.click(screen.getByRole('button', { name: 'Blend: Artists, Albums & Genres 60%, Discover 40%' }));
    expect(harness.editor.adjustBlendDivider).toHaveBeenCalledWith(0, 5);
  });

  it('adds seeds from the chips’ search', () => {
    harness.editor = makeEditor(seedDraft());
    harness.search = { results: [{ kind: 'tracks', id: 't1', title: 'Archie', subtitle: 'Song · Alvvays', artwork: null }], loading: false };
    render(<CustomMixForm template="blank" onClose={vi.fn()} onSaved={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add Artists, Albums or Songs' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Add Artists, Albums or Songs' }), { target: { value: 'arch' } });
    fireEvent.click(screen.getByRole('button', { name: 'Archie, Song · Alvvays' }));
    expect(harness.editor.addSeed).toHaveBeenCalledWith(harness.editor.draft.sources[0]!.key, 'tracks', 't1', 'Archie', null);
  });

  it('shows a blueprint’s blend straight away', () => {
    harness.editor = makeEditor(draftFromTemplate('daily-library', 'UTC'));
    render(<CustomMixForm template="daily-library" onClose={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.queryByRole('radiogroup', { name: 'Mix In' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Blend: Library 45%, Library 35%, Listening History 20%' })).toBeTruthy();
  });

  it('shows the live cover, the name and the preview', () => {
    harness.editor = makeEditor(seedDraft(), ['1', '2', '3', '4', '5'].map(id => track(id, `Artist ${id}`)));
    render(<CustomMixForm template="blank" onClose={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.getByLabelText('Cover: Alvvays & Beach House Mix')).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Rainy Day' } });
    expect(harness.editor.setName).toHaveBeenCalledWith('Rainy Day');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh Preview' }));
    expect(harness.editor.refreshPreview).toHaveBeenCalled();
    const preview = screen.getByRole('region', { name: 'Preview' });
    expect(within(preview).getByText('Song 4')).toBeTruthy();
    expect(within(preview).getByLabelText('Song 4, Artist 4').getAttribute('data-separator')).toBe('0');
    expect(within(preview).getByLabelText('Song 3, Artist 3').hasAttribute('data-separator')).toBe(false);
    expect(within(preview).queryByText('Song 5')).toBeNull();
    fireEvent.click(within(preview).getByRole('button', { name: 'See All 5' }));
    expect(harness.push).toHaveBeenCalledWith('preview');
  });

  it('toggles vibes and opens the dock’s pages', () => {
    harness.editor = makeEditor(draftFromTemplate('wind-down', 'UTC'));
    render(<CustomMixForm template="wind-down" onClose={vi.fn()} onSaved={vi.fn()} />);
    const vibes = screen.getByRole('region', { name: 'Vibe' });
    expect(within(vibes).getByRole('button', { name: 'Low Energy' }).getAttribute('aria-pressed')).toBe('true');
    expect(within(vibes).getByRole('button', { name: 'Private' }).getAttribute('aria-pressed')).toBe('true');
    expect(within(vibes).getByRole('button', { name: 'Upbeat' }).getAttribute('aria-pressed')).toBeNull();
    fireEvent.click(within(vibes).getByRole('button', { name: 'Deep Cuts' }));
    expect(harness.editor.toggleVibe).toHaveBeenCalledWith('deepCuts');

    fireEvent.click(screen.getByRole('button', { name: /^Refresh, Every Week/ }));
    expect(harness.push).toHaveBeenLastCalledWith('schedule');
    fireEvent.click(screen.getByRole('button', { name: /^Order, / }));
    expect(harness.push).toHaveBeenLastCalledWith('schedule');
    fireEvent.click(screen.getByRole('button', { name: /^Sound, / }));
    expect(harness.push).toHaveBeenLastCalledWith('sound');
    fireEvent.click(screen.getByRole('button', { name: /^Filters, / }));
    expect(harness.push).toHaveBeenLastCalledWith('sound');
  });
});

describe('Pushed pages', () => {
  it('sets sound ranges, decades and filters', () => {
    harness.pages = ['sound'];
    render(<CustomMixForm template="blank" onClose={vi.fn()} onSaved={vi.fn()} />);
    const page = screen.getByRole('region', { name: 'Sound & Filters' });
    fireEvent.click(within(page).getByRole('button', { name: 'Range: Energy' }));
    expect(harness.editor.setFilters).toHaveBeenLastCalledWith({ energyMin: 0.2, energyMax: null });
    fireEvent.click(within(page).getByRole('button', { name: 'Range: Tempo' }));
    expect(harness.editor.setFilters).toHaveBeenLastCalledWith({ bpmMin: 20, bpmMax: null });
    fireEvent.click(within(page).getByRole('button', { name: 'Range: Danceability' }));
    expect(harness.editor.setFilters).toHaveBeenLastCalledWith({ danceabilityMin: 0.2, danceabilityMax: null });
    fireEvent.click(within(page).getByRole('button', { name: '1990s' }));
    expect(harness.editor.toggleDecade).toHaveBeenCalledWith('90s');
    fireEvent.click(within(page).getByRole('checkbox', { name: 'Lossless Only' }));
    expect(harness.editor.setFilters).toHaveBeenLastCalledWith({ losslessOnly: true });
    fireEvent.click(within(page).getByRole('checkbox', { name: 'Keep Out of My Taste' }));
    expect(harness.editor.set).toHaveBeenLastCalledWith({ excludeFromTaste: true });
  });

  it('keeps all seven weekdays tappable when the window narrows or text grows', () => {
    harness.editor = makeEditor(seedDraft());
    harness.pages = ['schedule'];
    const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    const form = () => <CustomMixForm template="blank" onClose={vi.fn()} onSaved={vi.fn()} />;
    const view = render(form());
    for (const day of days) {
      const label = screen.getByRole('button', { name: day }).firstElementChild;
      expect(Number(label?.getAttribute('data-hit-width'))).toBeGreaterThanOrEqual(44);
      expect(Number(label?.getAttribute('data-hit-height'))).toBeGreaterThanOrEqual(44);
    }
    const dimensions = vi.spyOn(Native, 'useWindowDimensions');
    try {
      for (const [width, fontScale] of [[320, 1], [951, 1.786]] as const) {
        dimensions.mockReturnValue({ width, height: 669, scale: 3, fontScale });
        view.rerender(form());
        for (const day of days) expect(screen.getByRole('checkbox', { name: day })).toBeTruthy();
        fireEvent.click(screen.getByRole('checkbox', { name: 'Sunday' }));
        expect(harness.editor.toggleWeekday).toHaveBeenLastCalledWith(0);
      }
    } finally {
      dimensions.mockRestore();
    }
  });

  it('sets the refresh, its days and the song count', () => {
    harness.editor = makeEditor(seedDraft());
    harness.pages = ['schedule'];
    render(<CustomMixForm template="blank" onClose={vi.fn()} onSaved={vi.fn()} />);
    const page = screen.getByRole('region', { name: 'Refresh & Order' });
    const cadence = within(page).getByRole('radiogroup', { name: 'Refresh' });
    expect(within(cadence).getByRole('button', { name: 'Weekly' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(within(cadence).getByRole('button', { name: 'Daily' }));
    expect(harness.editor.setSchedule).toHaveBeenCalledWith({ cadence: 'daily' });
    expect(within(page).getByRole('button', { name: 'Monday' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(within(page).getByRole('button', { name: 'Wednesday' }));
    expect(harness.editor.toggleWeekday).toHaveBeenCalledWith(3);
    // The quick counts come before the Songs row's full list.
    const pills = (name: string) => within(page).getAllByRole('button', { name })[0]!;
    expect(pills('30 Songs').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(pills('50 Songs'));
    expect(harness.editor.set).toHaveBeenCalledWith({ trackCount: 50 });
    expect(within(page).getByRole('checkbox', { name: 'Pause Refreshing' })).toBeTruthy();
  });

  it('previews the whole mix with its numbers', () => {
    harness.editor = makeEditor(seedDraft(), [track('1', 'A'), track('2', 'A'), track('3', 'B')]);
    harness.pages = ['preview'];
    render(<CustomMixForm template="blank" onClose={vi.fn()} onSaved={vi.fn()} />);
    const page = screen.getByRole('region', { name: 'Preview Mix' });
    expect(within(page).getByLabelText('Songs, 3')).toBeTruthy();
    expect(within(page).getByLabelText('Duration, 2 hr 5 min')).toBeTruthy();
    expect(within(page).getByLabelText('Artists, 2')).toBeTruthy();
    expect(within(page).getByText('Song 3')).toBeTruthy();
    fireEvent.click(within(page).getByRole('button', { name: 'Refresh Sample' }));
    expect(harness.editor.refreshPreview).toHaveBeenCalled();
  });

  it('shows save failures on pushed secondary pages (Sound, Schedule, Preview)', () => {
    harness.editor = { ...makeEditor(seedDraft()), failure: 'Couldn’t save this mix.' };
    harness.pages = ['sound', 'schedule', 'preview'];
    render(<CustomMixForm template="blank" onClose={vi.fn()} onSaved={vi.fn()} />);
    for (const region of ['Sound & Filters', 'Refresh & Order', 'Preview Mix']) {
      const page = screen.getByRole('region', { name: region });
      expect(within(page).getByText('Couldn’t save this mix.')).toBeTruthy();
    }
  });
});
