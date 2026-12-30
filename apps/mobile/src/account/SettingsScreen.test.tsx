// @vitest-environment jsdom
import type { ExternalAccount } from '@squirmy/client-core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectEqualizer, playingEqualizer, storedEqualizer } from '../player/engine/equalizerStore';
import { AudioFormatScreen } from './AudioFormatScreen';
import { SettingsScreen } from './SettingsScreen';
import { SettingsSectionScreen } from './SettingsSectionScreen';

type Props = { children?: ReactNode; [key: string]: unknown };

const harness = vi.hoisted(() => ({
  external: undefined as ExternalAccount | undefined,
  passkeysAvailable: true,
  equalizerAvailable: true,
  createProfile: vi.fn(),
  crossfadeAvailable: true,
  visualizerAvailable: true,
  backgroundColor: { color: 'default' as string, overrideBackdrop: false },
  setBackgroundColor: vi.fn(),
  push: vi.fn(),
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
}));

vi.mock('../../modules/audio-engine', () => ({ nativeVisualizer: () => harness.visualizerAvailable }));
vi.mock('../data/accountStorage', () => ({ accountItem: () => ({ read: () => null, writeAsync: vi.fn() }) }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock('react-native', () => ({
  Pressable: ({ children, onPress, accessibilityLabel, accessibilityRole, accessibilityState }: Props) => (
    <button type="button" role={accessibilityRole as string | undefined} aria-label={accessibilityLabel as string | undefined}
      aria-checked={(accessibilityState as { checked?: boolean } | undefined)?.checked}
      aria-expanded={(accessibilityState as { expanded?: boolean } | undefined)?.expanded}
      onClick={onPress as () => void}>{children}</button>
  ),
  ScrollView: ({ children }: Props) => <div>{children}</div>,
  Platform: { OS: 'android', isTV: false },
  StyleSheet: { create: <T,>(styles: T) => styles },
  View: ({ children }: Props) => <div>{children}</div>,
  useWindowDimensions: () => ({ width: 412, height: 915, fontScale: 1, scale: 3 }),
}));
vi.mock('../theme', () => ({ useSystemAppearance: () => 'dark' }));
vi.mock('../ui', () => ({ Icon: () => null }));
vi.mock('../backgroundColor', () => ({
  backgroundColorAvailable: () => true,
  backgroundColorNote: 'Use your background color on collection pages.',
  backgroundColorSummary: (value: { color: string; overrideBackdrop: boolean }) =>
    value.overrideBackdrop ? `${value.color} · Solid backgrounds` : value.color === 'default' ? 'Default' : value.color,
  backgroundPresetsForPlatform: () => ['default', 'black', 'slate', 'midnight', 'plum', 'forest', 'warm'],
  overrideBackdropLabel: 'Use Solid Backgrounds',
  setBackgroundColor: (...args: unknown[]) => harness.setBackgroundColor(...args),
  useBackgroundColor: () => harness.backgroundColor,
}));
vi.mock('@expo/ui/jetpack-compose', () => {
  const Pass = ({ children }: Props) => <div>{children}</div>;
  return { Column: Pass, Row: Pass, Slider: () => null, Text: ({ children }: Props) => <span>{children}</span> };
});
vi.mock('@expo/ui/jetpack-compose/modifiers', () => {
  const mod = () => ({});
  return { fillMaxWidth: mod, padding: mod, semantics: mod, weight: mod, width: mod };
});
vi.mock('expo-router', () => ({
  useLocalSearchParams: () => ({}),
  useRouter: () => ({ back: vi.fn(), canGoBack: () => true, push: harness.push, replace: vi.fn() }),
}));
vi.mock('../closeSheet', () => ({ closeSheet: vi.fn() }));
vi.mock('expo-haptics', () => ({ selectionAsync: vi.fn() }));
vi.mock('expo-linking', () => ({ createURL: () => 'squirmy://settings' }));
vi.mock('expo-web-browser', () => ({ openBrowserAsync: vi.fn() }));
vi.mock('../dialog', () => ({ showAlert: vi.fn() }));
vi.mock('../data/queries', () => ({
  useScrobbling: () => ({ data: undefined }),
  useUpdateSettings: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(() => Promise.resolve()) }),
  useUserSettings: () => ({ data: undefined }),
}));
vi.mock('../thisDevice', () => ({ deviceNoun: () => 'phone' }));
vi.mock('../inlineFeedback', () => ({ announce: vi.fn() }));
vi.mock('../downloads/DownloadsProvider', () => ({ useViewer: () => ({ role: 'admin', canAcquire: true }) }));
vi.mock('../playback', () => ({
  useCrossfadeAvailable: () => harness.crossfadeAvailable,
  useEqualizerAvailable: () => harness.equalizerAvailable,
  useNormalizationBoosts: () => true,
}));
vi.mock('../player/engine', () => ({ supportedCodecs: () => new Set<string>() }));
vi.mock('../player/engine/output', () => ({
  useCrossfadeSetting: () => [4, vi.fn()] as const,
  useEqualizerSetting: () => [{ preset: 'flat', custom: { bandsDb: [], preampDb: null } }, vi.fn()] as const,
  useSmartTransitionsSetting: () => [false, vi.fn()] as const,
}));
vi.mock('../player/visualizerSettings', () => ({ setVisualizerSettings: vi.fn(), useVisualizerSettings: () => ({ backdrop: false, landscape: false }) }));
vi.mock('../player/transportModes', () => ({
  setShowTransportModes: vi.fn(), transportModesLabel: 'Shuffle and Repeat',
  transportModesSupporting: 'Show shuffle and repeat controls on Now Playing', useShowTransportModes: () => false,
}));
vi.mock('../material', () => ({
  Button: ({ label, onPress, disabled }: Props) => <button type="button" disabled={Boolean(disabled)} onClick={onPress as () => void}>{label as string}</button>,
  BottomSheet: ({ children }: Props) => <div role="dialog">{children}</div>,
  LoadingIndicator: () => <span role="progressbar" />,
  SegmentedButtons: ({ options, onChange }: { options: { key: string; label: string }[]; onChange: (key: string) => void }) =>
    options.map(option => <button key={option.key} onClick={() => onChange(option.key)}>{option.label}</button>),
  Slider: ({ value, min, max, accessibilityLabel, onValueChange }: {
    value: number; min?: number; max?: number; accessibilityLabel?: string; onValueChange?: (v: number) => void;
  }) => <input type="range" aria-label={accessibilityLabel} value={value} min={min} max={max}
    onChange={event => onValueChange?.(Number(event.target.value))} />,
  sheetEnd: () => 16,
  ButtonGroup: ({ children }: Props) => <div>{children}</div>,
  IconButton: ({ accessibilityLabel }: { accessibilityLabel?: string }) => <button type="button" aria-label={accessibilityLabel} />,
  ListItem: ({ headline, supporting, onPress }: { headline: string; supporting?: string; onPress?: () => void }) =>
    <button onClick={onPress}><span>{headline}</span>{supporting && <span>{supporting}</span>}</button>,
  M3Host: ({ children }: Props) => <div>{children}</div>,
  SectionHeader: ({ title }: { title: string }) => <h2>{title}</h2>,
  Text: ({ children }: Props) => <span>{children}</span>,
  TextField: ({ label, value, onChangeText, onBlur, error, supportingText }: Props) => <>
    <textarea aria-label={label as string} value={value as string} onBlur={onBlur as () => void}
      onChange={event => (onChangeText as (text: string) => void)(event.target.value)} />
    {error && <span role="alert">{supportingText as string}</span>}
  </>,
  fonts: { text: 'sans' },
  gutter: 16,
  haptics: { segmentTick: vi.fn(), toggleOn: vi.fn(), toggleOff: vi.fn() },
  list: { padding: 16, segmentOuter: 16, segmentInner: 4 },
  shape: { large: 16 },
  useM3Colors: () => ({ surface: '#141218', surfaceContainer: '#111', onSurface: '#fff', onSurfaceVariant: '#aaa', primary: '#8B74F2', outlineVariant: '#333', error: '#f00' }),
}));
vi.mock('../streamingCache/StorageSection', () => ({ StorageSection: () => <section aria-label="Streaming cache">StorageSection</section> }));
vi.mock('./PasskeysSection', () => ({ PasskeysSection: () => <section aria-label="Passkeys">PasskeysSection</section> }));
vi.mock('./AccountProvider', () => ({
  useSignedInApi: () => ({ external: harness.external, userdata: { createEqualizerProfile: harness.createProfile } }),
  useAccountKey: () => 'u1',
  useAccount: () => ({
    state: {
      status: 'signedIn',
      user: { id: 'u1', username: 'alice', displayName: 'Alice', role: 'admin', canUpload: true },
      server: { url: 'https://music.example.com', name: 'Server', version: '1.0', passkeysAvailable: harness.passkeysAvailable, external: harness.external },
    },
  }),
}));
vi.mock('./SettingsList', () => ({
  ActionItem: ({ headline, onPress }: { headline: string; onPress: () => void }) => <button type="button" onClick={onPress}>{headline}</button>,
  ChoiceItem: ({ headline }: { headline: string }) => <div>{headline}</div>,
  NavigationItem: ({ headline, supporting, onPress }: { headline: string; supporting?: string | null; onPress: () => void }) =>
    <button type="button" onClick={onPress}><span>{headline}</span>{supporting && <span>{supporting}</span>}</button>,
  Note: ({ children }: { children: string }) => <p>{children}</p>,
  RadioItem: ({ headline, selected, onPress }: { headline: string; selected: boolean; onPress: () => void }) =>
    <button type="button" role="radio" aria-checked={selected} onClick={onPress}>{headline}</button>,
  SectionLoading: ({ label }: { label: string }) => <span role="progressbar" aria-label={label} />,
  SettingsEmpty: ({ title, description }: { title: string; description: string }) => <section><h2>{title}</h2><p>{description}</p></section>,
  SettingsPage: ({ title, children }: { title: string; children?: ReactNode }) => <main aria-label={title}>{children}</main>,
  SettingsSection: ({ title, footer, error, children }: { title?: string; footer?: string | null; error?: string | null; children?: ReactNode }) => (
    <section aria-label={title}>{children}{error ? <p>{error}</p> : null}{footer ? <p>{footer}</p> : null}</section>
  ),
  SwitchItem: ({ headline, supporting, value, onChange }: { headline: string; supporting?: string | null; value?: boolean; onChange?: (next: boolean) => void }) => (
    <button type="button" role="switch" aria-label={headline} aria-checked={Boolean(value)} onClick={() => onChange?.(!value)}>
      <span>{headline}</span>{supporting && <span>{supporting}</span>}
    </button>
  ),
}));
vi.mock('./settings', async original => ({
  ...await original<typeof import('./settings')>(),
  useSettingsScreen: () => harness.settingsScreen,
}));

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

beforeEach(() => {
  harness.external = undefined;
  harness.passkeysAvailable = true;
  harness.equalizerAvailable = true;
  harness.crossfadeAvailable = true;
  harness.visualizerAvailable = true;
  harness.push.mockReset();
  harness.settingsScreen.isAdmin = true;
  harness.settingsScreen.settings = fullSettings;
  harness.settingsScreen.settingsFailure = null;
  harness.settingsScreen.scrobblingLoaded = true;
  harness.settingsScreen.scrobblingFailure = { connection: false, description: 'Scrobble error', retry: null };
  harness.settingsScreen.listenBrainz = { target: 'listenbrainz', available: true, connected: false, enabled: false, needsAttention: false, lastError: null };
  harness.settingsScreen.lastFm = { target: 'lastfm', available: false, connected: false, enabled: false, needsAttention: false, lastError: null };
  harness.settingsScreen.errors = {};
});

afterEach(cleanup);

describe('SettingsScreen, SettingsSectionScreen & AudioFormatScreen (Android)', () => {
  it('only offers the visualizer settings when the native renderer is installed', () => {
    const root = render(<SettingsScreen />);
    expect(screen.getByText('Liquid background')).toBeTruthy();
    expect(screen.getByText('Landscape visualizer')).toBeTruthy();
    harness.visualizerAvailable = false;
    root.rerender(<SettingsScreen />);
    expect(screen.queryByText('Liquid background')).toBeNull();
    expect(screen.queryByText('Landscape visualizer')).toBeNull();
  });

  it('hides Equalizer on root and shows an unavailable page when playback has no equalizer', () => {
    harness.equalizerAvailable = false;
    const root = render(<SettingsScreen />);
    expect(screen.queryByRole('button', { name: /Equalizer/ })).toBeNull();
    root.unmount();

    render(<SettingsSectionScreen section="equalizer" />);
    expect(screen.getByText('Setting unavailable')).toBeTruthy();
  });

  it('keeps device-local Equalizer and Crossfade reachable when server settings fail offline', () => {
    harness.settingsScreen.settings = null;
    harness.settingsScreen.settingsFailure = { connection: true, description: 'Check your connection to the server.', retry: vi.fn() };
    render(<SettingsScreen />);
    expect(screen.getByText('Check your connection to the server.')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Equalizer/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Crossfade/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Storage/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Audio format/ })).toBeNull();
  });

  it('previews a search result, clears it on switching modes and applies a pasted profile on an external account', async () => {
    harness.external = jellyfinAccount;
    connectEqualizer('android');
    const client = new QueryClient();
    const page = render(<QueryClientProvider client={client}><SettingsSectionScreen section="equalizer" /></QueryClientProvider>);
    fireEvent.click(screen.getByText('AutoEq headphone presets'));
    fireEvent.change(screen.getByLabelText('Search 8,850+ headphones…'), { target: { value: 'hd650' } });
    fireEvent.click(await screen.findByRole('button', { name: /Sennheiser HD 650 oratory1990/ }));
    expect(playingEqualizer().parametric?.filters).toHaveLength(10);
    expect(screen.getByText('This profile stays on this device.')).toBeTruthy();
    fireEvent.click(screen.getByText('Paste text'));
    expect(playingEqualizer().parametric).toBeUndefined();
    fireEvent.change(screen.getByLabelText('Equalizer APO text'), { target: { value: 'Filter 1: ON PK Fc 500 Hz Gain 3 dB Q 1' } });
    fireEvent.change(screen.getByLabelText('Profile name'), { target: { value: 'Local' } });
    const filters = [{ type: 'peaking', frequencyHz: 500, gainDb: 3, q: 1 }];
    expect(playingEqualizer().parametric?.filters).toEqual(filters);
    const input = { mode: 'parametric', name: 'Local', preampDb: null, filters };
    const id = '01955032-ff35-7000-8000-5433a59dcd46';
    harness.createProfile.mockResolvedValueOnce({ equalizerProfiles: [{ ...input, id }] });
    fireEvent.click(screen.getByText('Save profile'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(harness.createProfile).toHaveBeenCalledWith(input);
    expect(storedEqualizer().profileId).toBe(id);
    expect(playingEqualizer().parametric?.filters).toEqual(filters);
    page.unmount();
    connectEqualizer(null);
  });

  it('shows organized sections, summaries and pushes subpages for a native Squirmy server', () => {
    render(<SettingsScreen />);
    expect(screen.getByLabelText('Playback')).toBeTruthy();
    expect(screen.getByLabelText('Now Playing')).toBeTruthy();
    expect(screen.getByLabelText('General')).toBeTruthy();
    expect(screen.getByLabelText('Account')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Audio format/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Streaming quality.*Wi-Fi: Original · Mobile: High/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Volume normalization.*Automatic/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Equalizer/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Crossfade/ })).toBeTruthy();
    expect(screen.getByText('Show shuffle and repeat')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Library/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Storage/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Scrobbling.*Off/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Privacy.*Not Sharing/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Passkeys/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delete account' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Streaming quality/ }));
    expect(harness.push).toHaveBeenCalledWith('/settings/streaming-quality');
    fireEvent.click(screen.getByRole('button', { name: /Scrobbling/ }));
    expect(harness.push).toHaveBeenCalledWith('/settings/scrobbling');
  });

  it('renders focused Android subpages with inline normalization radios and inline crossfade slider', () => {
    const quality = render(<SettingsSectionScreen section="streaming-quality" />);
    expect(screen.getByText('Wi-Fi')).toBeTruthy();
    expect(screen.getByText('Mobile data')).toBeTruthy();
    expect(screen.getByText('Adaptive quality')).toBeTruthy();
    quality.unmount();

    const norm = render(<SettingsSectionScreen section="normalization" />);
    expect(screen.getByRole('radio', { name: 'Automatic' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Standard (−18 LUFS)' })).toBeTruthy();
    norm.unmount();

    const eq = render(<SettingsSectionScreen section="equalizer" />);
    expect(screen.getByText('Preset')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'AutoEq headphone presets' })).toBeTruthy();
    eq.unmount();

    const crossfade = render(<SettingsSectionScreen section="crossfade" />);
    expect(screen.getByLabelText('Crossfade duration')).toBeTruthy();
    expect(screen.getByText('Smart Transitions')).toBeTruthy();
    crossfade.unmount();

    const library = render(<SettingsSectionScreen section="library" />);
    expect(screen.getByText('Include all server music')).toBeTruthy();
    expect(screen.getByText('Show star ratings')).toBeTruthy();
    expect(screen.getByText('Allow explicit content')).toBeTruthy();
    expect(screen.getByText('Turn off to skip explicit songs and play clean versions when available')).toBeTruthy();
    library.unmount();

    const storage = render(<SettingsSectionScreen section="storage" />);
    expect(screen.getByLabelText('Streaming cache')).toBeTruthy();
    storage.unmount();

    const scrobbling = render(<SettingsSectionScreen section="scrobbling" />);
    expect(screen.getByLabelText('ListenBrainz')).toBeTruthy();
    expect(screen.getByLabelText('Last.fm')).toBeTruthy();
    scrobbling.unmount();

    const privacy = render(<SettingsSectionScreen section="privacy" />);
    expect(screen.getByText('Share Listening Activity')).toBeTruthy();
    expect(screen.getByText('Now playing in other apps')).toBeTruthy();
    privacy.unmount();

    const passkeys = render(<SettingsSectionScreen section="passkeys" />);
    expect(screen.getByText('PasskeysSection')).toBeTruthy();
    passkeys.unmount();
  });

  it('keeps solid backgrounds visible and validates the expanded custom color without saving partial input', () => {
    harness.setBackgroundColor.mockReset();
    const appearance = render(<SettingsSectionScreen section="appearance" />);
    fireEvent.click(screen.getByRole('radio', { name: 'Midnight' }));
    expect(harness.setBackgroundColor).toHaveBeenCalledWith({ color: 'midnight' });
    expect(screen.getByRole('radio', { name: 'Pure' })).toBeTruthy();
    expect(screen.queryByLabelText('Hex color')).toBeNull();
    expect(screen.queryByRole('slider')).toBeNull();
    fireEvent.click(screen.getByRole('switch', { name: 'Use Solid Backgrounds' }));
    expect(harness.setBackgroundColor).toHaveBeenCalledWith({ overrideBackdrop: true });
    harness.setBackgroundColor.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Custom color', expanded: false }));
    const field = screen.getByLabelText('Hex color');
    expect(screen.getAllByRole('slider')).toHaveLength(3);
    fireEvent.change(field, { target: { value: '#FF0' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.blur(field);
    expect(screen.getByRole('alert').textContent).toContain('six hex digits');
    expect((field as HTMLTextAreaElement).value).toBe('#FF0');
    fireEvent.change(field, { target: { value: 'ffxx00' } });
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(harness.setBackgroundColor).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: '1a1026' } });
    expect(harness.setBackgroundColor).toHaveBeenCalledWith({ color: '#1A1026' });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Custom color', expanded: true }));
    expect(screen.queryByLabelText('Hex color')).toBeNull();
    appearance.unmount();
  });

  it('hides Squirmy-only sections on Subsonic and shows an unavailable page for direct gated routes', () => {
    harness.external = subsonicAccount;
    const root = render(<SettingsScreen />);

    // Kept
    expect(screen.getByRole('button', { name: /Streaming quality/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Volume normalization/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Equalizer/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Crossfade/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Library.*Star ratings/ })).toBeTruthy();
    expect(screen.getByText('Show shuffle and repeat')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Storage/ })).toBeTruthy();

    // Hidden
    expect(screen.queryByRole('button', { name: /Audio format/ })).toBeNull();
    expect(screen.queryByLabelText('Account')).toBeNull();
    expect(screen.queryByRole('button', { name: /Scrobbling/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Privacy/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Passkeys/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete account' })).toBeNull();
    root.unmount();

    const library = render(<SettingsSectionScreen section="library" />);
    expect(screen.getByText('Show star ratings')).toBeTruthy();
    expect(screen.queryByText('Include all server music')).toBeNull();
    expect(screen.queryByText('Allow explicit content')).toBeNull();
    expect(screen.queryByText(/Your library is what you heart/)).toBeNull();
    library.unmount();

    for (const section of ['audio-format', 'scrobbling', 'privacy', 'passkeys', 'unknown']) {
      const gated = render(<SettingsSectionScreen section={section} />);
      expect(screen.getByText('Setting unavailable')).toBeTruthy();
      gated.unmount();
    }
  });

  it('hides Library on Jellyfin while keeping Playback, Now Playing and Storage', () => {
    harness.external = jellyfinAccount;
    const root = render(<SettingsScreen />);

    expect(screen.getByRole('button', { name: /Volume normalization/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Storage/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Library/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Audio format/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete account' })).toBeNull();
    root.unmount();

    render(<SettingsSectionScreen section="library" />);
    expect(screen.getByText('Setting unavailable')).toBeTruthy();
  });

  it('renders AudioFormatScreen on Squirmy and returns null for external accounts', () => {
    const squirmy = render(<AudioFormatScreen />);
    expect(screen.getByLabelText('Order')).toBeTruthy();
    expect(screen.getByLabelText('Acquire on demand')).toBeTruthy();
    squirmy.unmount();

    harness.external = subsonicAccount;
    const subsonic = render(<AudioFormatScreen />);
    expect(subsonic.container.textContent).toBe('');
    subsonic.unmount();

    harness.external = jellyfinAccount;
    const jellyfin = render(<AudioFormatScreen />);
    expect(jellyfin.container.textContent).toBe('');
  });
});
