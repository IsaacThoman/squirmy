// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parametricResponseDb, type ExternalAccount } from '@squirmy/client-core';
import { accountPage } from './AccountPages';
import { closeSheet } from '../closeSheet';
import { connectEqualizer, equalizerState, playingEqualizer, saveOutput, setEqualizerProfiles, setOutputPort, storedEqualizer } from '../player/engine/equalizerStore';
import { chooseEqualizer, defaultEqualizer } from '../player/engine/equalizer';
import { AudioFormatScreen as IosAudioFormatScreen } from './AudioFormatScreen.ios';
import {
  AudioFormatPage, InterfaceSettingsPage, LibrarySettingsPage, NormalizationPage, PasskeysPage, PrivacyPage, ScrobblingPage, SettingsPage,
  StreamingQualityPage, WatchPage,
} from './SettingsPage';
import { SettingsSectionScreen as IosSettingsSectionScreen } from './SettingsSectionScreen.ios';
import { privacySummary, resetSettingsErrorsForTest, scrobblingSummary, streamingQualitySummary } from './settings';
import { sentenceCase } from '../dialogButtons';
import { PasskeysSection as IosPasskeysSection } from './PasskeysSection.ios';
import { PasskeysSection as AndroidPasskeysSection } from './PasskeysSection';

type Props = { children?: ReactNode; [key: string]: unknown };

const harness = vi.hoisted(() => ({
  fontScale: 1,
  passkeysAvailable: false,
  supportsPasskeys: false,
  external: undefined as ExternalAccount | undefined,
  equalizerAvailable: false,
  createProfile: vi.fn(),
  updateProfile: vi.fn(),
  copy: vi.fn(),
  push: vi.fn(),
  pop: vi.fn(),
  crossfadeAvailable: false,
  backdropStyleAvailable: false,
  outputButtonActionsAvailable: false,
  outputButtonActions: { tap: 'devices' as 'devices' | 'airplay' | 'none', longPress: 'airplay' as 'devices' | 'airplay' | 'none' },
  setOutputButtonActions: vi.fn(),
  setAccentColor: vi.fn(),
  backgroundColor: { color: 'default' as string, overrideBackdrop: false },
  setBackgroundColor: vi.fn(),
  tabBarMinimizeAvailable: false,
  mediaSuggestionsAvailable: false,
  watchPaired: false,
  settingsScreen: {
    isAdmin: false,
    settings: null as Record<string, unknown> | null,
    settingsFailure: null as { connection: boolean; description: string; retry: (() => void) | null } | null,
    scrobblingLoaded: true,
    scrobblingFailure: null as { connection: boolean; description: string; retry: (() => void) | null } | null,
    update: vi.fn(),
    setLibraryIncludesServerMusic: vi.fn(),
    setShareActivity: vi.fn(),
    setShareNowPlaying: vi.fn(),
    setShowRatings: vi.fn(),
    explicitRestricted: false,
    allowExplicit: true,
    setAllowExplicit: vi.fn(),
    listenBrainz: undefined as Record<string, unknown> | undefined,
    lastFm: undefined as Record<string, unknown> | undefined,
    scrobbleEnabled: () => false,
    setScrobbling: vi.fn(),
    connectListenBrainz: vi.fn(),
    connectingListenBrainz: false,
    connectLastFm: vi.fn(),
    disconnect: vi.fn(),
    errors: {} as Partial<Record<string, string>>,
  },
  securityQuery: {
    data: undefined as unknown,
    isPending: false,
    isLoading: false,
    isError: false,
    fetchStatus: 'idle' as 'idle' | 'fetching' | 'paused',
    error: null as unknown,
    refetch: vi.fn(),
  },
}));

vi.mock('react-native', () => ({
  Alert: { alert: vi.fn() },
  Platform: { OS: 'ios', isTV: false },
  StyleSheet: { create: <T,>(styles: T) => styles },
  View: ({ children }: Props) => <div>{children}</div>,
  useWindowDimensions: () => ({ width: 390, height: 844, fontScale: harness.fontScale, scale: 3 }),
}));
vi.mock('@expo/ui/swift-ui', () => {
  const Pass = ({ children }: Props) => <div>{children}</div>;
  return {
    Button: ({ label, children, onPress, systemImage, modifiers }: Props) => {
      const mods = modifiers as { label?: string; selected?: boolean }[] | undefined;
      return (
        <button type="button" data-icon={systemImage as string} data-label={mods?.find(m => m.label)?.label}
          data-selected={mods?.some(m => m.selected) ? 'true' : undefined}
          onClick={onPress as (() => void) | undefined}>{label as string}{children}</button>
      );
    },
    Divider: () => <hr />,
    ColorPicker: ({ label, selection, onSelectionChange }: Props) => (
      <label>{label as string}<input type="color" aria-label={label as string} value={(selection as string) ?? '#000000'}
        onChange={event => (onSelectionChange as ((v: string) => void) | undefined)?.(event.target.value)} /></label>
    ),
    ContentUnavailableView: ({ title, description, actions }: Props) => <div>{title as string}{description as string}{actions as ReactNode}</div>,
    HStack: ({ children }: Props) => <div data-stack="horizontal">{children}</div>,
    List: Object.assign(Pass, { ForEach: () => null }),
    ProgressView: () => <span role="progressbar" />,
    Section: ({ title, children, footer }: Props) => <section aria-label={title as string | undefined}>{children}{footer as ReactNode}</section>,
    SecureField: () => <input />,
    Slider: ({ value, min, max, modifiers, onValueChange }: Props) => <input type="range" value={value as number}
      min={min as number} max={max as number} aria-label={(modifiers as { label?: string }[]).find(m => m.label)?.label}
      onChange={event => (onValueChange as (next: number) => void)(Number(event.target.value))} />,
    Spacer: () => null,
    Text: ({ children }: Props) => <span>{children}</span>,
    TextField: ({ placeholder, onTextChange, text, axis, modifiers }: Props) => {
      const Field = axis === 'vertical' ? 'textarea' : 'input';
      return <Field placeholder={placeholder as string} defaultValue={(text as { value?: string })?.value}
        data-alignment={(modifiers as { alignment?: string }[])?.find(m => m.alignment)?.alignment}
        onChange={event => (onTextChange as (name: string) => void)?.(event.target.value)} />;
    },
    Toggle: ({ children, isOn, onIsOnChange }: Props) => <button role="switch" aria-checked={Boolean(isOn)}
      onClick={() => (onIsOnChange as (next: boolean) => void)(!isOn)}>{children}</button>,
    VStack: ({ children }: Props) => <div data-stack="vertical">{children}</div>,
    useNativeState: (value: unknown) => ({ value }),
  };
});
vi.mock('@expo/ui/swift-ui/modifiers', () => {
  const mod = () => ({});
  return {
    accessibilityAddTraits: (traits: string[]) => ({ selected: traits.includes('isSelected') }), accessibilityElement: mod, accessibilityLabel: (label: string) => ({ label }), accessibilityValue: mod, keyboardType: mod, lineLimit: mod,
    autocorrectionDisabled: mod, buttonStyle: mod, disabled: mod, font: mod, foregroundStyle: mod, frame: mod,
    listRowBackground: mod, listRowInsets: mod, monospacedDigit: mod, onSubmit: mod, padding: mod, submitLabel: mod, textInputAutocapitalization: mod, tint: mod,
    background: mod, shapes: { circle: mod }, multilineTextAlignment: (alignment: string) => ({ alignment }),
  };
});
vi.mock('../../modules/audio-engine', () => ({
  nativeVisualizer: () => true,
  nativeEqualizerPlot: () => ({ points, compact }: Props) => <span data-testid={compact ? 'thumbnail' : 'plot'} data-points={JSON.stringify(points)} />,
}));
vi.mock('expo-clipboard', () => ({ setStringAsync: harness.copy }));
vi.mock('../data/accountStorage', () => ({ accountItem: () => ({ read: () => null, writeAsync: vi.fn() }) }));
vi.mock('../../modules/passkeys', () => ({
  createPasskey: vi.fn(),
  PasskeyError: class extends Error {},
  supportsPasskeys: () => harness.supportsPasskeys,
}));
vi.mock('expo-web-browser', () => ({ openBrowserAsync: vi.fn() }));
vi.mock('expo-haptics', () => ({ selectionAsync: vi.fn() }));
vi.mock('expo-linking', () => ({ createURL: () => 'squirmy://settings' }));
vi.mock('../thisDevice', () => ({ deviceNoun: () => 'iPhone' }));
vi.mock('expo-router', () => ({
  useLocalSearchParams: () => ({}),
  useRouter: () => ({ back: vi.fn(), canGoBack: () => true, replace: vi.fn() }),
}));
vi.mock('../closeSheet', () => ({ closeSheet: vi.fn() }));
vi.mock('../backdropStyle', () => ({
  backdropBlurLabel: 'Blur', backdropStyleAvailable: () => harness.backdropStyleAvailable, backdropStyleNote: () => '',
  backdropVibrantLabel: 'Vibrant', setBackdropStyle: vi.fn(), useBackdropStyle: () => ({ blur: false, vibrant: false }),
}));
vi.mock('../downloads/DownloadsProvider', () => ({ useViewer: () => ({ role: 'member', canAcquire: false }) }));
vi.mock('../downloads/DownloadsPage', () => ({ DownloadsPage: () => <div>DownloadsPage</div> }));
vi.mock('./accountDeletion', () => ({ useAccountDeletion: () => ({ info: { blocked: 'last_admin' } }) }));
vi.mock('./PairTvSheet', () => ({ PairingSteps: () => <div>PairingSteps</div>, pairingTitle: 'Sign In a Device' }));
vi.mock('./uploads', () => ({ useUploads: () => ({ data: { pages: [{ items: [] }] } }) }));
vi.mock('../native/Controls', () => ({ plainButton: {}, hitShape: {}, Symbol: () => null }));
vi.mock('../playback', () => ({
  useCrossfadeAvailable: () => harness.crossfadeAvailable, useEqualizerAvailable: () => harness.equalizerAvailable, useNormalizationBoosts: () => true,
}));
vi.mock('../player/engine', () => ({ supportedCodecs: () => new Set<string>() }));
vi.mock('../player/engine/output', () => ({
  useCrossfadeSetting: () => [0, vi.fn()] as const,
  useEqualizerSetting: () => [{ preset: 'flat', custom: { bandsDb: [], preampDb: null } }, vi.fn()] as const,
  useSmartTransitionsSetting: () => [false, vi.fn()] as const,
}));
vi.mock('../player/outputButtonActions', () => ({
  outputButtonActionOptions: [
    { value: 'devices', label: 'Squirmy Playback Menu' },
    { value: 'airplay', label: 'AirPlay Menu' },
    { value: 'none', label: 'Do Nothing' },
  ],
  outputButtonActionsAvailable: () => harness.outputButtonActionsAvailable,
  outputButtonLongPressLabel: 'Long Press',
  outputButtonNote: (device: string) => `Chooses what happens when you tap or touch and hold the output button in the mini-player and on Now Playing. AirPlay Menu applies while this ${device} plays; while another device plays, it opens the Squirmy playback menu.`,
  outputButtonSectionTitle: 'Output Button',
  outputButtonTapLabel: 'Tap',
  setOutputButtonActions: (...args: unknown[]) => harness.setOutputButtonActions(...args),
  useOutputButtonActions: () => harness.outputButtonActions,
}));
vi.mock('../player/visualizerSettings', () => ({ setVisualizerSettings: vi.fn(), useVisualizerSettings: () => ({ backdrop: false, landscape: false }) }));
vi.mock('../player/transportModes', () => ({
  setShowTransportModes: vi.fn(), transportModesLabel: 'Shuffle and Repeat', transportModesNote: '', useShowTransportModes: () => false,
}));
vi.mock('../SheetUI', () => ({
  SheetPickerRow: ({ label, value, options, onChange }: { label: string; value: string; options: { value: string; label: string }[]; onChange: (next: string) => void }) =>
    <label>{label}<select aria-label={label} value={value} onChange={event => onChange(event.target.value)}>
      {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select></label>,
  SheetAction: ({ title, onPress, disabled }: { title: string; onPress: () => void; disabled: boolean }) =>
    <button type="button" disabled={disabled} onClick={onPress}>{title}</button>,
}));
vi.mock('../SheetStack', () => ({
  SheetLink: ({ page, title, subtitle, value, cover }: Props) =>
    <button type="button" onClick={() => harness.push(page)}>{cover as ReactNode}{title as string}{subtitle ? ` ${subtitle}` : ''}{value ? ` ${value}` : ''}</button>,
  SheetPage: ({ title, header, centered, children, onClose }: Props) =>
    <div role="region" aria-label={title as string} data-centered={centered as boolean}>
      {Boolean(onClose) && <button type="button" onClick={onClose as () => void}>Close</button>}
      {header as ReactNode}{children}
    </div>,
  SheetRowLabel: ({ title, subtitle, cover, value }: Props) => <span>{cover as ReactNode}<span>{title as string}</span>
    <span>{subtitle as string}</span><span>{value as string}</span></span>,
  SheetStack: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  useSheetNavigation: () => ({ pop: harness.pop, push: harness.push }),
}));
vi.mock('../streamingCache/StorageSection', () => ({ StorageSection: () => <div>StorageSection</div> }));
vi.mock('../surfaces/mediaSuggestions', () => ({
  mediaSuggestionsAvailable: () => harness.mediaSuggestionsAvailable, mediaSuggestionsLabel: 'Media Suggestions', mediaSuggestionsNote: '', setMediaSuggestions: vi.fn(), useMediaSuggestions: () => false,
}));
vi.mock('../tabBarMinimize', () => ({
  setTabBarMinimizes: vi.fn(), tabBarMinimizeAvailable: () => harness.tabBarMinimizeAvailable, tabBarMinimizeLabel: 'Minimize Tab Bar', tabBarMinimizeNote: '', useTabBarMinimizes: () => false,
}));
vi.mock('../accentColor', () => ({
  accentColorAvailable: () => true, accentColorLabels: { purple: 'Purple', rose: 'Rose', orange: 'Orange', green: 'Green', blue: 'Blue' },
  accentColorTitle: 'Accent Color', setAccentColor: harness.setAccentColor, useAccentColor: () => 'purple',
}));
vi.mock('../backgroundColor', () => ({
  backgroundColorAvailable: () => true,
  backgroundColorTitle: 'Background Color',
  customColorLabel: 'Custom Color',
  overrideBackdropLabel: 'Use Solid Backgrounds',
  backgroundColorNote: 'Use your background color on collection pages.',
  backgroundPresetsForPlatform: () => ['default', 'slate', 'midnight', 'plum', 'forest', 'warm'],
  setBackgroundColor: (...args: unknown[]) => harness.setBackgroundColor(...args),
  useBackgroundColor: () => harness.backgroundColor,
  useOverridesBackdrop: () => harness.backgroundColor.overrideBackdrop,
}));
vi.mock('../theme', () => ({
  palettesFor: () => ({ dark: { accent: '#8B74F2' } }), useAppearance: () => 'dark',
  useColors: () => ({ accent: '#8B74F2', muted: '#888', danger: '#f00', text: '#fff', stroke: '#FFFFFF22' }),
}));
vi.mock('../watch/WatchSection', () => ({ WatchSection: () => <div>WatchSection</div> }));
vi.mock('../watch/store', () => ({ useWatchSnapshot: () => harness.watchPaired ? { paired: true } : null }));
vi.mock('./AccountProvider', () => ({
  useAccount: () => ({
    state: {
      status: 'signedIn',
      user: { id: 'u1', username: 'alice', displayName: 'Alice', role: 'admin', canUpload: true },
      server: { url: 'https://music.example.com', passkeysAvailable: harness.passkeysAvailable, external: harness.external },
    },
  }),
  useSignedInApi: () => ({
    userdata: { createEqualizerProfile: harness.createProfile, updateEqualizerProfile: harness.updateProfile },
    auth: { security: vi.fn(), deletePasskey: vi.fn(), renamePasskey: vi.fn(), startPasskey: vi.fn(), addPasskey: vi.fn() },
  }),
}));
vi.mock('../data/queries', () => ({
  useScrobbling: () => ({ data: undefined }),
  useUpdateSettings: () => ({ mutate: vi.fn() }),
  useUserSettings: () => ({ data: undefined }),
}));
vi.mock('../inlineFeedback', () => ({ announce: vi.fn() }));
vi.mock('./settings', async original => ({
  ...await original<typeof import('./settings')>(),
  useSettingsScreen: () => harness.settingsScreen,
}));
vi.mock('../material', () => ({
  Button: ({ label }: { label: string }) => <button type="button">{label}</button>,
  ButtonGroup: ({ children }: Props) => <div>{children}</div>,
  IconButton: () => null,
  ListItem: ({ headline }: { headline: string }) => <div>{headline}</div>,
  TextField: () => <input />,
  list: { padding: 16, segmentOuter: 16, segmentInner: 4 },
  useM3Colors: () => ({ surfaceContainer: '#111' }),
}));
vi.mock('./SettingsList', () => ({
  ActionItem: ({ headline, onPress }: { headline: string; onPress?: () => void }) => <button type="button" onClick={onPress}>{headline}</button>,
  SectionLoading: ({ label }: { label: string }) => <span role="progressbar" aria-label={label} />,
  SettingsSection: ({ title, error, children }: { title?: string; error?: string | null; children?: ReactNode }) => (
    <section aria-label={title}>{error ? <p>{error}</p> : null}{children}</section>
  ),
}));
vi.mock('../dialog', () => ({ showAlert: vi.fn() }));
vi.mock('@tanstack/react-query', async original => ({
  ...await original<typeof import('@tanstack/react-query')>(),
  useQuery: () => harness.securityQuery,
}));

function wrap(node: ReactNode) {
  const client = new QueryClient();
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

beforeEach(() => {
  harness.fontScale = 1;
  harness.passkeysAvailable = false;
  harness.supportsPasskeys = false;
  harness.external = undefined;
  harness.equalizerAvailable = false;
  harness.crossfadeAvailable = false;
  harness.backdropStyleAvailable = false;
  harness.outputButtonActionsAvailable = false;
  harness.outputButtonActions = { tap: 'devices', longPress: 'airplay' };
  harness.setOutputButtonActions.mockReset();
  harness.backgroundColor = { color: 'default', overrideBackdrop: false };
  harness.setBackgroundColor.mockReset();
  harness.tabBarMinimizeAvailable = false;
  harness.mediaSuggestionsAvailable = false;
  harness.watchPaired = false;
  harness.settingsScreen.isAdmin = false;
  harness.settingsScreen.settings = null;
  harness.settingsScreen.settingsFailure = null;
  harness.settingsScreen.scrobblingLoaded = true;
  harness.settingsScreen.scrobblingFailure = null;
  harness.settingsScreen.listenBrainz = undefined;
  harness.settingsScreen.lastFm = undefined;
  harness.settingsScreen.errors = {};
  resetSettingsErrorsForTest();
  harness.securityQuery = {
    data: undefined, isPending: false, isLoading: false, isError: false, fetchStatus: 'idle', error: null, refetch: vi.fn(),
  };
});

afterEach(cleanup);

describe('iOS equalizer', () => {
  const car = { uid: 'car', name: 'Car', icon: 'car.fill', color: '#556075' };
  const drive = { id: '01955032-ff35-7000-8000-5433a59dcd44', name: 'Drive', ...defaultEqualizer.custom };
  const parametric = {
    id: '01955032-ff35-7000-8000-5433a59dcd46', name: 'Studio', mode: 'parametric' as const, preampDb: -6,
    filters: [{ type: 'lowshelf' as const, frequencyHz: 105, gainDb: 5.5, q: 0.7 }],
  };
  const apoText = 'Preamp: -6 dB\nFilter 1: ON LSC Fc 105 Hz Gain 5.5 dB Q 0.70';
  beforeEach(() => { vi.clearAllMocks(); });
  afterEach(() => { connectEqualizer(null); });

  it('offers Close when Equalizer opens directly and leaves navigation to Back when pushed', () => {
    harness.equalizerAvailable = true;
    const direct = wrap(<IosSettingsSectionScreen section="equalizer" />);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(closeSheet).toHaveBeenCalledOnce();
    direct.unmount();

    wrap(accountPage('settings/equalizer'));
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
    expect(screen.getByText('New Profile')).toBeTruthy();
  });

  it('plots the selected parametric profile in the overview, its thumbnail and the device editor', () => {
    connectEqualizer('studio');
    setOutputPort(car);
    saveOutput({ ...car, setting: chooseEqualizer(defaultEqualizer, parametric.id) });
    setEqualizerProfiles('studio', [parametric]);
    const overview = wrap(accountPage('settings/equalizer'));
    const points = JSON.stringify(parametricResponseDb(parametric.filters));
    expect(screen.getByTestId('plot').dataset.points).toBe(points);
    expect(screen.queryByRole('separator')).toBeNull();
    expect(screen.getByTestId('thumbnail').dataset.points).toBe(points);
    expect(screen.getByText('Parametric · 1 filter')).toBeTruthy();
    fireEvent.click(screen.getByText('Find Headphones (AutoEq)'));
    expect(harness.push).toHaveBeenCalledWith('eq-autoeq');
    fireEvent.click(screen.getByText('Import Parametric EQ'));
    expect(harness.push).toHaveBeenCalledWith('eq-import');
    overview.unmount();
    wrap(accountPage('eq-output/car'));
    expect(screen.getByTestId('plot').dataset.points).toBe(points);
  });

  it('suggests the connected headphones, filters search results, auditions a preset and applies the saved profile', async () => {
    connectEqualizer('headphones');
    setOutputPort({ uid: 'sony', name: 'WH-1000XM5', icon: 'headphones' });
    saveOutput({ ...car, uid: 'sony', setting: defaultEqualizer });
    const browser = wrap(accountPage('eq-autoeq'));
    const suggested = await screen.findByRole('region', { name: 'Suggested for WH-1000XM5' });
    expect(suggested.textContent).toContain('Sony WH-1000XM5');
    fireEvent.change(screen.getByPlaceholderText('Search 8,850+ headphones…'), { target: { value: 'hd650' } });
    expect(screen.queryByLabelText('Suggested for WH-1000XM5')).toBeNull();
    fireEvent.change(screen.getByLabelText('Form Factor'), { target: { value: 'in-ear' } });
    expect(screen.getByText('No matching headphones.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Form Factor'), { target: { value: 'over-ear' } });
    fireEvent.click(screen.getByRole('button', { name: /Sennheiser HD 650 oratory1990/ }));
    const route = harness.push.mock.lastCall![0];
    expect(route).toMatch(/^eq-autoeq-entry\/.*%3A.*HD%20650/);
    browser.unmount();
    const review = wrap(accountPage(route));
    // The list already has the catalog. Its detail page must be ready on the first frame.
    expect(screen.getByDisplayValue('Sennheiser HD 650')).toBeTruthy();
    await waitFor(() => expect(playingEqualizer().parametric?.source).toMatch(/^AutoEq · oratory1990/));
    const audition = playingEqualizer();
    expect(audition.parametric?.filters).toHaveLength(10);
    expect(screen.getByTestId('plot').dataset.points).toBe(JSON.stringify(parametricResponseDb(audition.parametric!.filters)));
    fireEvent.click(screen.getByText('A/B Bypass'));
    expect(playingEqualizer()).toEqual(defaultEqualizer);
    fireEvent.click(screen.getByText('A/B Bypass'));
    expect(playingEqualizer()).toEqual(audition);
    const created = { ...parametric, ...audition.parametric, name: 'Sennheiser HD 650' };
    harness.createProfile.mockResolvedValueOnce({ equalizerProfiles: [created] });
    fireEvent.click(screen.getByText('Save Profile'));
    await waitFor(() => expect(harness.pop).toHaveBeenCalledOnce());
    expect(harness.createProfile).toHaveBeenCalledWith({ mode: 'parametric', name: created.name, ...audition.parametric });
    expect(storedEqualizer().profileId).toBe(created.id);
    expect(equalizerState().fallback).toEqual(defaultEqualizer);
    review.unmount();
    expect(playingEqualizer().parametric).toEqual(audition.parametric);
  });

  it('validates pasted EQ, clears invalid previews and saves only the parsed profile', async () => {
    connectEqualizer('import');
    setEqualizerProfiles('import', [drive]);
    const page = wrap(accountPage('eq-import'));
    const field = screen.getByPlaceholderText('Paste Equalizer APO text');
    const name = screen.getByPlaceholderText('Profile Name');
    const save = screen.getByText('Save Profile') as HTMLButtonElement;
    fireEvent.change(name, { target: { value: ' drive ' } });
    fireEvent.change(field, { target: { value: apoText } });
    expect(save.disabled).toBe(true);
    expect(screen.getByText('105 Hz · Low Shelf · +5.5 dB · Q 0.70')).toBeTruthy();
    expect(playingEqualizer().parametric?.filters).toEqual(parametric.filters);
    fireEvent.change(name, { target: { value: parametric.name } });
    fireEvent.change(field, { target: { value: 'GraphicEQ: 10 0' } });
    expect(screen.getByText(/looks like a GraphicEQ/)).toBeTruthy();
    expect(save.disabled).toBe(true);
    expect(screen.queryByTestId('plot')).toBeNull();
    expect(playingEqualizer()).toEqual(defaultEqualizer);
    fireEvent.change(field, { target: { value: apoText } });
    fireEvent.click(screen.getByText('Live Preview'));
    expect(playingEqualizer()).toEqual(defaultEqualizer);
    harness.createProfile.mockResolvedValueOnce({ equalizerProfiles: [drive, parametric] });
    fireEvent.click(save);
    await waitFor(() => expect(storedEqualizer().profileId).toBe(parametric.id));
    expect(harness.createProfile).toHaveBeenCalledWith({ name: parametric.name, mode: 'parametric', preampDb: -6, filters: parametric.filters });
    page.unmount();
  });

  it('edits a synced parametric profile and preserves its source', async () => {
    connectEqualizer('edit');
    const profile = { ...parametric, source: 'AutoEq · Studio' };
    setEqualizerProfiles('edit', [profile]);
    const page = wrap(accountPage(`eq-profile/${profile.id}`));
    expect((screen.getByText('Save Profile') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(profile.source)).toBeTruthy();
    fireEvent.click(screen.getByText('Live Preview'));
    fireEvent.click(screen.getByText('Automatic'));
    fireEvent.click(screen.getByText('Filter 1'));
    fireEvent.change(screen.getByLabelText('Filter Type'), { target: { value: 'peaking' } });
    fireEvent.change(screen.getByPlaceholderText('Frequency (Hz)'), { target: { value: '900' } });
    fireEvent.change(screen.getByPlaceholderText('Q'), { target: { value: '1,25' } });
    fireEvent.change(screen.getByLabelText('Gain'), { target: { value: '3' } });
    fireEvent.click(screen.getByText('Enabled'));
    const filters = [{ type: 'peaking', frequencyHz: 900, q: 1.25, gainDb: 3, enabled: false }];
    expect(playingEqualizer().parametric).toEqual({ filters, preampDb: null, source: profile.source });
    harness.copy.mockResolvedValueOnce(true);
    fireEvent.click(screen.getByText('Copy EQ Text'));
    expect(harness.copy).toHaveBeenCalledWith(expect.stringContaining('Filter 1: OFF PK Fc 900 Hz Gain 3.0 dB Q 1.25'));
    harness.updateProfile.mockResolvedValueOnce({ equalizerProfiles: [{ ...profile, filters, preampDb: null }] });
    fireEvent.click(screen.getByText('Save Profile'));
    await waitFor(() => expect(harness.pop).toHaveBeenCalledOnce());
    expect(harness.updateProfile).toHaveBeenCalledWith(profile.id, { mode: 'parametric', name: profile.name, source: profile.source, filters, preampDb: null });
    page.unmount();
    expect(playingEqualizer()).toEqual(defaultEqualizer);
  });

  it.each([
    [1, 'horizontal', 'trailing'],
    [1.8, 'vertical', 'leading'],
  ] as const)('aligns both filter values at font scale %s under a divided plot', (fontScale, stack, alignment) => {
    harness.fontScale = fontScale;
    connectEqualizer('new');
    wrap(accountPage('eq-profile/new'));
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'parametric' } });
    fireEvent.click(screen.getByText('Add Filter'));
    expect(screen.getByRole('separator')).toBeTruthy();
    for (const label of ['Frequency (Hz)', 'Q']) {
      const field = screen.getByPlaceholderText(label);
      expect(field.parentElement?.dataset.stack).toBe(stack);
      expect(field.dataset.alignment).toBe(alignment);
    }
  });

  it('switches a new graphic profile to parametric, adds and deletes filters, then replaces them with pasted text', () => {
    connectEqualizer('new');
    wrap(accountPage('eq-profile/new'));
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'parametric' } });
    expect(screen.queryByLabelText('Bands')).toBeNull();
    fireEvent.click(screen.getByText('Add Filter'));
    expect(playingEqualizer().parametric?.filters).toHaveLength(1);
    fireEvent.click(screen.getByText('Delete Filter'));
    expect(playingEqualizer().parametric?.filters).toHaveLength(0);
    fireEvent.click(screen.getByText('Import EQ Text'));
    fireEvent.change(screen.getByPlaceholderText('Paste Equalizer APO text'), { target: { value: apoText } });
    fireEvent.click(screen.getByText('Replace Filters and Preamp'));
    expect(playingEqualizer().parametric).toEqual({ filters: parametric.filters, preampDb: -6 });
    act(() => setOutputPort(car));
    expect(playingEqualizer()).toEqual(defaultEqualizer);
  });

  it('assigns a tapped profile to the saved output and leaves the default alone', () => {
    connectEqualizer('driver');
    setOutputPort(car);
    saveOutput({ ...car, setting: defaultEqualizer });
    setEqualizerProfiles('driver', [drive]);
    wrap(accountPage('settings/equalizer'));
    fireEvent.click(screen.getByRole('button', { name: 'Drive' }));
    expect(storedEqualizer().profileId).toBe(drive.id);
    expect(equalizerState().fallback).toEqual(defaultEqualizer);
  });

  it('offers to save a custom curve and lets a disconnected output edit its own bands', () => {
    connectEqualizer('custom');
    setOutputPort(car);
    saveOutput({ ...car, setting: chooseEqualizer(defaultEqualizer, 'custom') });
    const overview = wrap(accountPage('settings/equalizer'));
    expect(screen.getByRole('button', { name: 'Save as Profile' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Bands' })).toBeTruthy();
    overview.unmount();
    setOutputPort(null);
    wrap(accountPage('eq-output/car'));
    expect(screen.getByRole('region', { name: 'Bands' })).toBeTruthy();
    const save = screen.getByRole('button', { name: 'Save Device' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByPlaceholderText('Device Name'), { target: { value: 'Roadster' } });
    fireEvent.click(save);
    expect(equalizerState().devices[0]).toMatchObject({ uid: 'car', name: 'Roadster', setting: { preset: 'custom' } });
    expect(storedEqualizer()).toEqual(defaultEqualizer);
  });

  it('offers the expanded device icon grid and preserves an unrecognized route icon without dropping presets', () => {
    connectEqualizer('icons');
    setOutputPort({ uid: 'dac', name: 'USB DAC', icon: 'headphones' });
    const standard = wrap(accountPage('eq-output/dac'));
    const iconSection = screen.getByRole('region', { name: 'Icon' });
    const iconButtons = iconSection.querySelectorAll('button');
    expect(iconButtons).toHaveLength(24);
    const aux = iconSection.querySelector('button[data-label="Aux"]') as HTMLButtonElement;
    expect(aux).toBeTruthy();
    fireEvent.click(aux);
    expect(aux.dataset.selected).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Save Device' }));
    expect(equalizerState().devices[0]).toMatchObject({ uid: 'dac', name: 'USB DAC', icon: 'audio.jack.stereo' });
    standard.unmount();

    setOutputPort({ uid: 'beats', name: 'Powerbeats Pro 2', icon: 'beats.powerbeats.pro.2' });
    const beatsView = wrap(accountPage('eq-output/beats'));
    const customSection = screen.getByRole('region', { name: 'Icon' });
    const customButtons = customSection.querySelectorAll('button');
    expect(customButtons).toHaveLength(25);
    expect((customButtons[0] as HTMLButtonElement).dataset.label).toBe('Original');
    expect((customButtons[0] as HTMLButtonElement).dataset.selected).toBe('true');
    expect(customSection.querySelector('button[data-label="Hearing Device"]')).toBeTruthy();
    beatsView.unmount();

    // After customizing an AirPlay output's icon to a speaker, Edit Device still keeps the OS Original icon option.
    setOutputPort({ uid: 'airplay-1', name: 'Kitchen', icon: 'airplay.audio' });
    saveOutput({ uid: 'airplay-1', name: 'Kitchen', icon: 'hifispeaker.fill', color: '#7052BE', setting: defaultEqualizer });
    wrap(accountPage('eq-output/airplay-1'));
    const editedSection = screen.getByRole('region', { name: 'Icon' });
    const editedButtons = editedSection.querySelectorAll('button');
    expect(editedButtons).toHaveLength(25);
    expect((editedButtons[0] as HTMLButtonElement).dataset.label).toBe('Original');
    expect((editedButtons[0] as HTMLButtonElement).dataset.selected).toBeUndefined();
    expect((editedSection.querySelector('button[data-label="Speaker"]') as HTMLButtonElement).dataset.selected).toBe('true');
    fireEvent.click(editedButtons[0]!);
    fireEvent.click(screen.getByRole('button', { name: 'Save Device' }));
    expect(equalizerState().devices.find(d => d.uid === 'airplay-1')).toMatchObject({ icon: 'airplay.audio' });
  });

  it('checks duplicate names and never assigns a new profile to an output that connected during editing', async () => {
    connectEqualizer('listener');
    setOutputPort(car);
    setEqualizerProfiles('listener', [drive]);
    const newProfile = { ...drive, id: '01955032-ff35-7000-8000-5433a59dcd45', name: 'Quiet' };
    harness.createProfile.mockResolvedValueOnce({ equalizerProfiles: [drive, newProfile] });
    wrap(accountPage('eq-profile/new'));
    const name = screen.getByPlaceholderText('Profile Name');
    const save = screen.getByRole('button', { name: 'Save Profile' });
    fireEvent.change(name, { target: { value: ' drive ' } });
    expect(screen.getByText('You already have a profile with this name.')).toBeTruthy();
    fireEvent.click(save);
    expect(harness.createProfile).not.toHaveBeenCalled();
    fireEvent.change(name, { target: { value: 'Quiet' } });
    act(() => setOutputPort({ uid: 'buds', name: 'Earbuds', icon: 'airpods' }));
    expect(screen.queryByText('Live Preview')).toBeNull();
    fireEvent.click(save);
    await waitFor(() => expect(equalizerState().profiles).toEqual([drive, newProfile]));
    expect(storedEqualizer()).toEqual(defaultEqualizer);
  });
});

describe('SettingsPage passkeys gate & offline/error pages', () => {
  it('hides the Passkeys link on iOS when the server or device does not support passkeys, and shows it when both do', () => {
    harness.passkeysAvailable = false;
    harness.supportsPasskeys = true;
    const first = wrap(<SettingsPage />);
    expect(screen.queryByRole('button', { name: 'Passkeys' })).toBeNull();
    first.unmount();

    harness.passkeysAvailable = true;
    harness.supportsPasskeys = false;
    const second = wrap(<SettingsPage />);
    expect(screen.queryByRole('button', { name: 'Passkeys' })).toBeNull();
    second.unmount();

    harness.passkeysAvailable = true;
    harness.supportsPasskeys = true;
    wrap(<SettingsPage />);
    expect(screen.getByRole('button', { name: 'Passkeys' })).toBeTruthy();
  });

  it('only explains target loudness when its choices are visible', () => {
    harness.settingsScreen.settings = { normalization: 'off' };
    const off = wrap(<NormalizationPage />);
    expect(screen.queryByLabelText('Target Loudness')).toBeNull();
    expect(screen.queryByText(/target loudness|limits peaks/i)).toBeNull();
    off.unmount();
    harness.settingsScreen.settings = { normalization: 'auto' };
    wrap(<NormalizationPage />);
    expect(screen.getByLabelText('Target Loudness').textContent).toContain('limits peaks');
  });

  it('shows playback save errors and offline LoadFailure in NormalizationPage, and offline LoadFailure in AudioFormatPage', () => {
    harness.settingsScreen.settings = { normalization: 'auto', normalizationTarget: -18 };
    harness.settingsScreen.errors = { playback: 'Couldn’t save that change. Check your connection to the server.' };
    const normError = wrap(<NormalizationPage />);
    expect(screen.getByText('Couldn’t save that change. Check your connection to the server.')).toBeTruthy();
    normError.unmount();

    harness.settingsScreen.settings = null;
    harness.settingsScreen.errors = {};
    harness.settingsScreen.settingsFailure = { connection: true, description: 'Check your connection to the server.', retry: vi.fn() };
    const normOffline = wrap(<NormalizationPage />);
    expect(screen.getByText('Couldn’t load your settings')).toBeTruthy();
    expect(screen.queryByRole('progressbar')).toBeNull();
    normOffline.unmount();

    wrap(<AudioFormatPage />);
    expect(screen.getByText('Couldn’t load your settings')).toBeTruthy();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });
});

describe('PasskeysSection offline paused state', () => {
  it('treats isPending && fetchStatus === paused as failed/offline on both iOS and Android', () => {
    harness.passkeysAvailable = true;
    harness.supportsPasskeys = true;
    harness.securityQuery = {
      data: undefined, isPending: true, isLoading: false, isError: false, fetchStatus: 'paused', error: null, refetch: vi.fn(),
    };

    const ios = wrap(<IosPasskeysSection />);
    expect(screen.getByRole('button', { name: 'Couldn’t load passkeys. Try again' })).toBeTruthy();
    expect(screen.queryByRole('progressbar')).toBeNull();
    ios.unmount();

    wrap(<AndroidPasskeysSection />);
    expect(screen.getByText('Couldn’t load passkeys. Check your connection to the server.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });
});

const fullSettings = {
  normalization: 'auto',
  normalizationTarget: -18,
  qualityWifi: 'original',
  qualityCellular: 'high',
  adaptiveQuality: true,
  showRatings: false,
  libraryIncludesServerMusic: false,
  shareActivity: false,
  shareNowPlaying: false,
};

const subsonicAccount: ExternalAccount = {
  kind: 'subsonic',
  username: 'alice',
  userId: 'u1',
  serverName: 'Navidrome',
  version: '1.16.1',
  deviceId: 'dev1',
  canDownload: true,
};

const jellyfinAccount: ExternalAccount = {
  kind: 'jellyfin',
  username: 'alice',
  userId: 'u1',
  serverName: 'Jellyfin',
  version: '10.10.3',
  deviceId: 'dev1',
  canDownload: false,
};

describe('SettingsPage & AccountPages external account gating (iOS)', () => {
  function enableAllFeatures() {
    harness.passkeysAvailable = true;
    harness.supportsPasskeys = true;
    harness.equalizerAvailable = true;
    harness.crossfadeAvailable = true;
    harness.backdropStyleAvailable = true;
    harness.outputButtonActionsAvailable = true;
    harness.tabBarMinimizeAvailable = true;
    harness.mediaSuggestionsAvailable = true;
    harness.watchPaired = true;
    harness.settingsScreen.isAdmin = true;
    harness.settingsScreen.settings = fullSettings;
    harness.settingsScreen.scrobblingFailure = { connection: false, description: 'Scrobble error', retry: null };
    harness.settingsScreen.listenBrainz = { target: 'listenbrainz', available: true, connected: false, enabled: false, needsAttention: false, lastError: null };
    harness.settingsScreen.lastFm = { target: 'lastfm', available: false, connected: false, enabled: false, needsAttention: false, lastError: null };
  }

  it('shows organized Settings sections and live summaries for a native Squirmy server', () => {
    enableAllFeatures();
    wrap(<SettingsPage />);
    expect(screen.getByLabelText('Playback')).toBeTruthy();
    expect(screen.getByLabelText('General')).toBeTruthy();
    expect(screen.getByLabelText('Account')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Audio Format/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Streaming Quality Wi-Fi: Original · Cellular: High' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Normalization Automatic' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Equalizer/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Crossfade/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Library' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Interface' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Storage' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Apple Watch' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Scrobbling Off' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Privacy Not Sharing' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Passkeys' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delete Account' })).toBeTruthy();
  });

  it('keeps device-local Equalizer and Crossfade reachable when server settings fail offline', () => {
    enableAllFeatures();
    harness.settingsScreen.settings = null;
    harness.settingsScreen.settingsFailure = { connection: true, description: 'Check your connection to the server.', retry: vi.fn() };
    wrap(<SettingsPage />);
    expect(screen.getByText('Couldn’t load your settings')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Equalizer/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Crossfade/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Interface' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Storage' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Audio Format/ })).toBeNull();
  });

  it('renders focused subpages for Streaming Quality, Library, Interface, Scrobbling and Privacy on iOS', () => {
    enableAllFeatures();

    const quality = wrap(<StreamingQualityPage />);
    expect(screen.getByText('Wi-Fi')).toBeTruthy();
    expect(screen.getByText('Cellular')).toBeTruthy();
    expect(screen.getByText('Adaptive Quality')).toBeTruthy();
    quality.unmount();

    const library = wrap(<LibrarySettingsPage />);
    expect(screen.getByText('All Server Music')).toBeTruthy();
    expect(screen.getByText('Star Ratings')).toBeTruthy();
    expect(screen.getByText('Explicit Content')).toBeTruthy();
    library.unmount();

    const iface = wrap(<InterfaceSettingsPage />);
    const accents = within(screen.getByLabelText('Accent Color')).getAllByRole('button');
    expect(accents.map(button => button.dataset.label)).toEqual(['Purple', 'Rose', 'Orange', 'Green', 'Blue']);
    expect(accents.filter(button => button.dataset.selected).map(button => button.dataset.label)).toEqual(['Purple']);
    fireEvent.click(accents[1]!);
    expect(harness.setAccentColor).toHaveBeenCalledWith('rose');
    const bgSection = screen.getByLabelText('Background Color');
    const bgSwatches = within(bgSection).getAllByRole('button');
    expect(bgSwatches.map(button => button.dataset.label)).toEqual(['Default', 'Slate', 'Midnight', 'Plum', 'Forest', 'Warm']);
    fireEvent.click(bgSwatches[2]!);
    expect(harness.setBackgroundColor).toHaveBeenCalledWith({ color: 'midnight' });
    fireEvent.change(within(bgSection).getByLabelText('Custom Color'), { target: { value: '#1a2b3c' } });
    expect(harness.setBackgroundColor).toHaveBeenCalledWith({ color: '#1A2B3C' });
    fireEvent.click(within(bgSection).getByRole('switch', { name: 'Use Solid Backgrounds' }));
    expect(harness.setBackgroundColor).toHaveBeenCalledWith({ overrideBackdrop: true });
    expect(screen.getByText('Blur')).toBeTruthy();
    expect(screen.getByText('Shuffle and Repeat')).toBeTruthy();
    expect(screen.getByLabelText('Output Button')).toBeTruthy();
    expect((screen.getByLabelText('Tap') as HTMLSelectElement).value).toBe('devices');
    expect((screen.getByLabelText('Long Press') as HTMLSelectElement).value).toBe('airplay');
    expect(screen.getByText(/in the mini-player and on Now Playing/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Tap'), { target: { value: 'airplay' } });
    expect(harness.setOutputButtonActions).toHaveBeenCalledWith({ tap: 'airplay' });
    fireEvent.change(screen.getByLabelText('Long Press'), { target: { value: 'none' } });
    expect(harness.setOutputButtonActions).toHaveBeenCalledWith({ longPress: 'none' });
    expect(screen.queryByText('Headers')).toBeNull();
    expect(screen.getByText('Minimize Tab Bar')).toBeTruthy();
    expect(screen.getByText('Media Suggestions')).toBeTruthy();
    iface.unmount();

    harness.backgroundColor = { color: 'midnight', overrideBackdrop: true };
    const ifaceOverridden = wrap(<InterfaceSettingsPage />);
    expect(screen.queryByText('Blur')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reset to Default' }));
    expect(harness.setBackgroundColor).toHaveBeenLastCalledWith({ color: 'default' });
    ifaceOverridden.unmount();
    harness.backgroundColor = { color: 'default', overrideBackdrop: false };

    harness.outputButtonActionsAvailable = false;
    const ifaceUnavailable = wrap(<InterfaceSettingsPage />);
    expect(screen.queryByLabelText('Output Button')).toBeNull();
    ifaceUnavailable.unmount();
    harness.outputButtonActionsAvailable = true;

    const scrobbling = wrap(<ScrobblingPage />);
    expect(screen.getByLabelText('ListenBrainz')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Get Your Token' }).dataset.icon).toBeUndefined();
    expect(screen.getByLabelText('Last.fm').textContent).toContain('Not Configured');
    expect(screen.getByLabelText('Last.fm').textContent).toContain('Last.fm API key');
    scrobbling.unmount();

    const privacy = wrap(<PrivacyPage />);
    expect(screen.getByText('Listening Activity')).toBeTruthy();
    expect(screen.getByText('Now Playing in Other Apps')).toBeTruthy();
    privacy.unmount();
  });

  it('gates Squirmy-only settings on Subsonic while keeping audio, quality, library, interface and storage', () => {
    enableAllFeatures();
    harness.external = subsonicAccount;
    const root = wrap(<SettingsPage />);

    // Kept on Subsonic
    expect(screen.getByRole('button', { name: 'Streaming Quality Wi-Fi: Original · Cellular: High' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Normalization Automatic' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Equalizer/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Crossfade/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Library' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Interface' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Storage' })).toBeTruthy();

    // Hidden on Subsonic
    expect(screen.queryByRole('button', { name: /Audio Format/ })).toBeNull();
    expect(screen.queryByLabelText('Account')).toBeNull();
    expect(screen.queryByRole('button', { name: /Scrobbling/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Privacy/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Passkeys' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Apple Watch' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete Account' })).toBeNull();
    root.unmount();

    const library = wrap(<LibrarySettingsPage />);
    expect(screen.getByText('Star Ratings')).toBeTruthy();
    expect(screen.queryByText('All Server Music')).toBeNull();
    expect(screen.queryByText('Explicit Content')).toBeNull();
    library.unmount();

    const iface = wrap(<InterfaceSettingsPage />);
    expect(screen.getByText('Blur')).toBeTruthy();
    expect(screen.getByText('Shuffle and Repeat')).toBeTruthy();
    expect(screen.getByLabelText('Output Button')).toBeTruthy();
    expect(screen.getByText('Minimize Tab Bar')).toBeTruthy();
    expect(screen.queryByText('Media Suggestions')).toBeNull();
    iface.unmount();
  });

  it('hides Library on Jellyfin while keeping Playback, Interface and Storage', () => {
    enableAllFeatures();
    harness.external = jellyfinAccount;
    const root = wrap(<SettingsPage />);

    expect(screen.getByRole('button', { name: 'Normalization Automatic' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Interface' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Storage' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Library' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Audio Format/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete Account' })).toBeNull();
    root.unmount();

    const library = wrap(<LibrarySettingsPage />);
    expect(library.container.textContent).toBe('');
    library.unmount();
  });

  it('renders an unavailable page instead of an empty sheet for unsupported direct iOS settings routes', () => {
    enableAllFeatures();
    harness.external = jellyfinAccount;
    for (const section of ['audio-format', 'library', 'scrobbling', 'privacy', 'passkeys', 'watch', 'unknown']) {
      const rendered = wrap(<IosSettingsSectionScreen section={section} />);
      expect(screen.getByText('Setting Unavailable')).toBeTruthy();
      rendered.unmount();
    }
  });

  it('centers empty uploads and blocked deletion outside form sections, keeping the admin action', () => {
    const uploads = wrap(accountPage('uploads'));
    const empty = screen.getByLabelText('Your Uploads');
    expect(empty.dataset.centered).toBe('true');
    expect(empty.querySelector('section')).toBeNull();
    expect(empty.textContent).toContain('No Uploads');
    uploads.unmount();

    wrap(accountPage('delete-account'));
    const blocked = screen.getByLabelText('Delete Account');
    expect(blocked.dataset.centered).toBe('true');
    expect(blocked.querySelector('section')).toBeNull();
    expect(screen.getByRole('button', { name: 'Open Admin on the Web' })).toBeTruthy();
  });

  it('hides Squirmy-only subpages but allows managing existing downloads without download permission', () => {
    harness.settingsScreen.settings = fullSettings;
    harness.external = subsonicAccount;

    for (const page of ['settings/audio-format', 'settings/scrobbling', 'settings/privacy', 'settings/passkeys', 'settings/watch', 'delete-account', 'uploads', 'uploads/a1', 'pair']) {
      const rendered = wrap(accountPage(page));
      expect(rendered.container.textContent).toBe('');
      rendered.unmount();
    }

    const allowedDownloads = wrap(accountPage('downloads'));
    expect(screen.getByText('DownloadsPage')).toBeTruthy();
    allowedDownloads.unmount();

    const formatPage = wrap(<AudioFormatPage />);
    expect(formatPage.container.textContent).toBe('');
    formatPage.unmount();

    const formatScreen = wrap(<IosAudioFormatScreen />);
    expect(formatScreen.container.textContent).toBe('');
    formatScreen.unmount();

    const passkeys = wrap(<PasskeysPage />);
    expect(passkeys.container.textContent).toBe('');
    passkeys.unmount();

    const watch = wrap(<WatchPage />);
    expect(watch.container.textContent).toBe('');
    watch.unmount();

    harness.external = jellyfinAccount;
    const savedDownloads = wrap(accountPage('downloads'));
    expect(screen.getByText('DownloadsPage')).toBeTruthy();
    savedDownloads.unmount();
  });
});

describe('Settings summaries', () => {
  it('formats streaming quality, scrobbling and privacy summaries clearly across iOS and Android sentenceCase', () => {
    expect(streamingQualitySummary({ qualityWifi: 'original', qualityCellular: 'original' })).toBe('Original');
    expect(streamingQualitySummary({ qualityWifi: 'original', qualityCellular: 'high' })).toBe('Wi-Fi: Original · Cellular: High');
    expect(sentenceCase(streamingQualitySummary({ qualityWifi: 'original', qualityCellular: 'data_saver' }, 'Mobile'))).toBe('Wi-Fi: Original · Mobile: Data saver');

    expect(privacySummary({ shareActivity: false, shareNowPlaying: false })).toBe('Not Sharing');
    expect(privacySummary({ shareActivity: true, shareNowPlaying: false })).toBe('Server Only');
    expect(privacySummary({ shareActivity: false, shareNowPlaying: true })).toBe('Subsonic Apps');
    expect(privacySummary({ shareActivity: true, shareNowPlaying: true })).toBe('Sharing All');
    expect(sentenceCase(privacySummary({ shareActivity: false, shareNowPlaying: false }))).toBe('Not sharing');
    expect(sentenceCase(privacySummary({ shareActivity: true, shareNowPlaying: false }))).toBe('Server only');
    expect(sentenceCase(privacySummary({ shareActivity: false, shareNowPlaying: true }))).toBe('Subsonic apps');
    expect(sentenceCase(privacySummary({ shareActivity: true, shareNowPlaying: true }))).toBe('Sharing all');

    const base = { available: true, connected: true, account: 'alice', enabled: true, needsAttention: false, lastError: null, connectedAt: null, pending: 0, failed: 0 };
    const lb = { ...base, target: 'listenbrainz' as const };
    const lfm = { ...base, target: 'lastfm' as const };
    expect(scrobblingSummary([], () => false, false, false)).toBeUndefined();
    expect(scrobblingSummary([], () => false, false, true)).toBe('Off');
    expect(scrobblingSummary([], () => false, true, false)).toBe('Unavailable');
    expect(scrobblingSummary([{ ...lb, connected: false }], () => false, false)).toBe('Off');
    expect(scrobblingSummary([{ ...lfm, available: false }], () => true, false)).toBe('Off');
    expect(scrobblingSummary([lb], () => false, false)).toBe('Paused');
    expect(scrobblingSummary([lb], () => true, false)).toBe('ListenBrainz');
    expect(scrobblingSummary([lb, lfm], () => true, false)).toBe('ListenBrainz, Last.fm');
    expect(scrobblingSummary([{ ...lb, needsAttention: true }], () => true, false)).toBe('Needs Attention');
    expect(sentenceCase(scrobblingSummary([{ ...lb, needsAttention: true }], () => true, false)!)).toBe('Needs attention');
  });
});
