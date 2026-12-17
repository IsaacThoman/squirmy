// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExternalAccount } from '@squirmy/client-core';
import { accountPage } from './AccountPages';
import { connectEqualizer, equalizerState, saveOutput, setEqualizerProfiles, setOutputPort, storedEqualizer } from '../player/engine/equalizerStore';
import { chooseEqualizer, defaultEqualizer } from '../player/engine/equalizer';
import { AudioFormatScreen as IosAudioFormatScreen } from './AudioFormatScreen.ios';
import {
  AppearancePage, AudioFormatPage, LibrarySettingsPage, NormalizationPage, PasskeysPage, PrivacyPage, ScrobblingPage, SettingsPage,
  StreamingQualityPage, WatchPage,
} from './SettingsPage';
import { PasskeysSection as IosPasskeysSection } from './PasskeysSection.ios';
import { PasskeysSection as AndroidPasskeysSection } from './PasskeysSection';
import { privacySummary, scrobblingSummary, streamingQualityDetail, streamingQualitySummary } from './settings';
import { totalStorageBytes } from './storageUsage';
import { watchRowStatus } from '../watch/model';

type Props = { children?: ReactNode; [key: string]: unknown };

const harness = vi.hoisted(() => ({
  passkeysAvailable: false,
  supportsPasskeys: false,
  external: undefined as ExternalAccount | undefined,
  equalizerAvailable: false,
  createProfile: vi.fn(),
  crossfadeAvailable: false,
  backdropStyleAvailable: false,
  tabBarMinimizeAvailable: false,
  mediaSuggestionsAvailable: false,
  watchPaired: false,
  settingsScreen: {
    isAdmin: false,
    settings: null as Record<string, unknown> | null,
    settingsFailure: null as { connection: boolean; description: string; retry: (() => void) | null } | null,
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
  useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 3 }),
}));
vi.mock('@expo/ui/swift-ui', () => {
  const Pass = ({ children }: Props) => <div>{children}</div>;
  return {
    Button: ({ label, children, onPress }: Props) => (
      <button type="button" onClick={onPress as (() => void) | undefined}>{label as string}{children}</button>
    ),
    HStack: Pass,
    NavigationLink: Pass,
    List: Object.assign(Pass, { ForEach: () => null }),
    ProgressView: () => <span role="progressbar" />,
    Section: ({ title, children, footer }: Props) => <section aria-label={title as string | undefined}>{children}{footer as ReactNode}</section>,
    SecureField: () => <input />,
    Slider: () => null,
    Spacer: () => null,
    Text: ({ children }: Props) => <span>{children}</span>,
    TextField: ({ placeholder, onTextChange }: Props) => <input placeholder={placeholder as string}
      onChange={event => (onTextChange as (name: string) => void)?.(event.target.value)} />,
    Toggle: ({ children }: Props) => <div>{children}</div>,
    VStack: Pass,
    useNativeState: (value: unknown) => ({ value }),
  };
});
vi.mock('@expo/ui/swift-ui/modifiers', () => {
  const mod = () => ({});
  return {
    accessibilityAddTraits: mod, accessibilityElement: mod, accessibilityLabel: mod, accessibilityValue: mod,
    autocorrectionDisabled: mod, buttonStyle: mod, disabled: mod, font: mod, foregroundStyle: mod, frame: mod,
    listRowBackground: mod, listRowInsets: mod, monospacedDigit: mod, padding: mod, submitLabel: mod, textInputAutocapitalization: mod, tint: mod,
    background: mod, shapes: { circle: mod },
  };
});
vi.mock('../../modules/audio-engine', () => ({ nativeEqualizerPlot: () => null }));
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
vi.mock('expo-router', () => ({ useRouter: () => ({ back: vi.fn(), canGoBack: () => true, replace: vi.fn() }) }));
vi.mock('../closeSheet', () => ({ closeSheet: vi.fn() }));
vi.mock('../backdropStyle', () => ({
  backdropBlurLabel: 'Blur', backdropStyleAvailable: () => harness.backdropStyleAvailable, backdropStyleNote: () => '',
  backdropVibrantLabel: 'Vibrant', setBackdropStyle: vi.fn(), useBackdropStyle: () => ({ blur: false, vibrant: false }),
}));
vi.mock('../downloads/DownloadsProvider', () => ({ useViewer: () => ({ role: 'member', canAcquire: false }) }));
vi.mock('../downloads/DownloadsPage', () => ({ DownloadsPage: () => <div>DownloadsPage</div> }));
vi.mock('./DeleteAccountPage', () => ({ DeleteAccountPage: () => <div>DeleteAccountPage</div> }));
vi.mock('./PairTvSheet', () => ({ PairingSteps: () => <div>PairingSteps</div>, pairingTitle: 'Sign In a Device' }));
vi.mock('./UploadsPage', () => ({ UploadsPage: () => <div>UploadsPage</div>, UploadAlbumPage: () => <div>UploadAlbumPage</div> }));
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
vi.mock('../player/queueHeaders', () => ({
  queueHeaderNote: 'Queue headers note', queueHeaderOptions: [], setQueueHeaderMode: vi.fn(), useQueueHeaderMode: () => 'top',
}));
vi.mock('../player/transportModes', () => ({
  setShowTransportModes: vi.fn(), transportModesLabel: 'Shuffle and Repeat', transportModesNote: '', useShowTransportModes: () => false,
}));
vi.mock('../SheetUI', () => ({
  SheetPickerRow: ({ label }: { label: string }) => <div>{label}</div>,
  SheetAction: ({ title, onPress, disabled }: { title: string; onPress: () => void; disabled: boolean }) =>
    <button type="button" disabled={disabled} onClick={onPress}>{title}</button>,
}));
vi.mock('../SheetStack', () => ({
  SheetLink: ({ title }: { title: string }) => <button type="button">{title}</button>,
  SheetPage: ({ title, children }: { title: string; children?: ReactNode }) => <div role="region" aria-label={title}>{children}</div>,
  SheetRowLabel: ({ title }: { title: string }) => <span>{title}</span>,
  SheetStack: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  useSheetNavigation: () => ({ pop: vi.fn() }),
}));
vi.mock('../streamingCache/StorageSection', () => ({ StorageSection: () => <div>StorageSection</div> }));
vi.mock('./storageUsage', () => ({
  totalStorageBytes: (accounts: readonly { downloads: { bytes: number }; cache: { bytes: number } }[]) =>
    accounts.reduce((sum, item) => sum + item.downloads.bytes + item.cache.bytes, 0),
  useTotalStorageSummary: () => ({ totalBytes: 0, shortLabel: 'Empty', supporting: 'Nothing stored yet' }),
}));
vi.mock('../surfaces/mediaSuggestions', () => ({
  mediaSuggestionsAvailable: () => harness.mediaSuggestionsAvailable, mediaSuggestionsLabel: 'Media Suggestions', mediaSuggestionsNote: '', setMediaSuggestions: vi.fn(), useMediaSuggestions: () => false,
}));
vi.mock('../tabBarMinimize', () => ({
  setTabBarMinimizes: vi.fn(), tabBarMinimizeAvailable: () => harness.tabBarMinimizeAvailable, tabBarMinimizeLabel: 'Minimize Tab Bar', tabBarMinimizeNote: '', useTabBarMinimizes: () => false,
}));
vi.mock('../theme', () => ({ useColors: () => ({ accent: '#8B74F2', muted: '#888', danger: '#f00', text: '#fff' }) }));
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
  useAccountKey: () => 'https://music.example.com|u1',
  useSignedInApi: () => ({
    userdata: { createEqualizerProfile: harness.createProfile },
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
  harness.passkeysAvailable = false;
  harness.supportsPasskeys = false;
  harness.external = undefined;
  harness.equalizerAvailable = false;
  harness.crossfadeAvailable = false;
  harness.backdropStyleAvailable = false;
  harness.tabBarMinimizeAvailable = false;
  harness.mediaSuggestionsAvailable = false;
  harness.watchPaired = false;
  harness.settingsScreen.isAdmin = false;
  harness.settingsScreen.settings = null;
  harness.settingsScreen.settingsFailure = null;
  harness.settingsScreen.scrobblingFailure = null;
  harness.settingsScreen.listenBrainz = undefined;
  harness.settingsScreen.lastFm = undefined;
  harness.settingsScreen.errors = {};
  harness.securityQuery = {
    data: undefined, isPending: false, isLoading: false, isError: false, fetchStatus: 'idle', error: null, refetch: vi.fn(),
  };
});

afterEach(cleanup);

describe('iOS equalizer', () => {
  const car = { uid: 'car', name: 'Car', icon: 'car.fill', color: '#556075' };
  const drive = { id: '01955032-ff35-7000-8000-5433a59dcd44', name: 'Drive', ...defaultEqualizer.custom };
  afterEach(() => { connectEqualizer(null); });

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
    expect(screen.getByText('Couldn’t load passkeys')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try Again' })).toBeTruthy();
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
    harness.tabBarMinimizeAvailable = true;
    harness.mediaSuggestionsAvailable = true;
    harness.watchPaired = true;
    harness.settingsScreen.isAdmin = true;
    harness.settingsScreen.settings = fullSettings;
    harness.settingsScreen.scrobblingFailure = { connection: false, description: 'Scrobble error', retry: null };
    harness.settingsScreen.listenBrainz = { target: 'listenbrainz', available: true, connected: false, enabled: false, needsAttention: false, lastError: null };
    harness.settingsScreen.lastFm = { target: 'lastfm', available: false, connected: false, enabled: false, needsAttention: false, lastError: null };
  }

  it('shows all Squirmy settings sections and subpages for a native Squirmy server', () => {
    enableAllFeatures();
    const root = wrap(<SettingsPage />);
    expect(screen.getByRole('button', { name: 'Audio Format' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Streaming Quality' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Volume Normalization' })).toBeTruthy();
    expect(screen.getByText('Equalizer')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Crossfade' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Library' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Appearance' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Privacy' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Scrobbling' })).toBeTruthy();
    expect(screen.getByText('Media Suggestions')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Passkeys' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Storage' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Apple Watch' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delete Account' })).toBeTruthy();
    root.unmount();

    const streaming = wrap(<StreamingQualityPage />);
    expect(screen.getByText('Wi-Fi')).toBeTruthy();
    expect(screen.getByText('Cellular')).toBeTruthy();
    expect(screen.getByText('Adaptive Quality')).toBeTruthy();
    streaming.unmount();

    const library = wrap(<LibrarySettingsPage />);
    expect(screen.getByText('All Server Music')).toBeTruthy();
    expect(screen.getByText('Star Ratings')).toBeTruthy();
    expect(screen.getByText('Explicit Content')).toBeTruthy();
    library.unmount();

    const appearance = wrap(<AppearancePage />);
    expect(screen.getByText('Blur')).toBeTruthy();
    expect(screen.getByText('Shuffle and Repeat')).toBeTruthy();
    expect(screen.getByText('Minimize Tab Bar')).toBeTruthy();
    expect(screen.getByText('Queue Headers')).toBeTruthy();
    appearance.unmount();

    const privacy = wrap(<PrivacyPage />);
    expect(screen.getByText('Listening Activity')).toBeTruthy();
    expect(screen.getByText('Now Playing in Other Apps')).toBeTruthy();
    privacy.unmount();

    const scrobbling = wrap(<ScrobblingPage />);
    expect(screen.getByText('Couldn’t load scrobbling')).toBeTruthy();
    expect(screen.getByLabelText('ListenBrainz')).toBeTruthy();
    scrobbling.unmount();
  });

  it('gates Squirmy-only settings on Subsonic while keeping local audio, quality, appearance, storage and Star Ratings', () => {
    enableAllFeatures();
    harness.external = subsonicAccount;
    wrap(<SettingsPage />);

    // Kept on Subsonic
    expect(screen.getByRole('button', { name: 'Streaming Quality' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Volume Normalization' })).toBeTruthy();
    expect(screen.getByText('Equalizer')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Crossfade' })).toBeTruthy();
    expect(screen.getByText('Star Ratings')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Appearance' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Storage' })).toBeTruthy();

    // Hidden on Subsonic
    expect(screen.queryByRole('button', { name: 'Audio Format' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Library' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Privacy' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Scrobbling' })).toBeNull();
    expect(screen.queryByText('Media Suggestions')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Passkeys' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Apple Watch' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete Account' })).toBeNull();
  });

  it('hides Star Ratings and the Library section on Jellyfin', () => {
    enableAllFeatures();
    harness.external = jellyfinAccount;
    wrap(<SettingsPage />);

    expect(screen.getByRole('button', { name: 'Streaming Quality' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Volume Normalization' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Appearance' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Storage' })).toBeTruthy();
    expect(screen.queryByText('Star Ratings')).toBeNull();
    expect(screen.queryByLabelText('Library')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Audio Format' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete Account' })).toBeNull();
  });

  it('hides Squirmy-only subpages but allows managing existing downloads without download permission', () => {
    harness.settingsScreen.settings = fullSettings;
    harness.external = subsonicAccount;

    for (const page of [
      'settings/audio-format', 'settings/library', 'settings/privacy', 'settings/scrobbling',
      'settings/passkeys', 'settings/watch', 'delete-account', 'uploads', 'uploads/a1', 'pair',
    ]) {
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

  it('formats accurate settings row summaries across playback, privacy, scrobbling, storage and watch', () => {
    expect(streamingQualitySummary({ qualityWifi: 'original', qualityCellular: 'original' })).toBe('Original');
    expect(streamingQualitySummary({ qualityWifi: 'original', qualityCellular: 'high' })).toBe('Wi-Fi: Original · Cellular: High');
    expect(streamingQualityDetail({ qualityWifi: 'original', qualityCellular: 'original' })).toEqual({ value: 'Original' });
    expect(streamingQualityDetail({ qualityWifi: 'original', qualityCellular: 'high' })).toEqual({ subtitle: 'Wi-Fi: Original · Cellular: High' });
    expect(privacySummary({ shareActivity: false, shareNowPlaying: false })).toBe('Not Sharing');
    expect(privacySummary({ shareActivity: true, shareNowPlaying: false })).toBe('Listening Activity');
    expect(privacySummary({ shareActivity: false, shareNowPlaying: true })).toBe('Other Apps');
    expect(privacySummary({ shareActivity: true, shareNowPlaying: true })).toBe('Sharing Both');
    const base = { account: 'alice', connectedAt: null, pending: 0, failed: 0 };
    expect(scrobblingSummary(
      [{ ...base, target: 'listenbrainz', available: true, connected: true, enabled: true, needsAttention: false, lastError: null }],
      () => true,
      null,
    )).toBe('ListenBrainz');
    expect(scrobblingSummary(
      [{ ...base, target: 'listenbrainz', available: true, connected: true, enabled: false, needsAttention: false, lastError: null }],
      () => false,
      null,
    )).toBe('Paused');
    expect(scrobblingSummary(
      [{ ...base, target: 'lastfm', available: true, connected: true, enabled: true, needsAttention: true, lastError: null }],
      () => true,
      null,
    )).toBe('Needs Attention');
    // An unavailable connected service must never advertise as active.
    expect(scrobblingSummary(
      [{ ...base, target: 'lastfm', available: false, connected: true, enabled: true, needsAttention: false, lastError: null }],
      () => true,
      null,
    )).toBe('Off');
    // Total storage includes downloads and streaming cache across all accounts.
    expect(totalStorageBytes([
      { downloads: { bytes: 5_000_000, count: 2 }, cache: { bytes: 0, count: 0 } },
      { downloads: { bytes: 1_000_000, count: 1 }, cache: { bytes: 500_000, count: 1 } },
    ])).toBe(6_500_000);
    // Watch row status surfaces failures and sign-in issues before plain status.
    expect(watchRowStatus({ supported: true, paired: true, installed: false, reachable: false }, 'k1')).toBe('Not Installed');
    expect(watchRowStatus({
      supported: true, paired: true, installed: true, reachable: false,
      status: { t: 'watch.status', signedIn: true, accountKey: 'k1', storageBytes: 42_000_000 },
    }, 'k1')).toBe('42 MB');
    expect(watchRowStatus({
      supported: true, paired: true, installed: true, reachable: false,
      deliveries: [{ deliveryId: 'd1', t: 'download.add', kind: 'album', id: 'a1', title: 'Album', accountKey: 'k1', state: 'failed', sentAt: 1 }],
    }, 'k1')).toBe('Needs Attention');
  });
});
