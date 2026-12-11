// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AudioFormatPage, NormalizationPage, SettingsPage } from './SettingsPage';
import { PasskeysSection as IosPasskeysSection } from './PasskeysSection.ios';
import { PasskeysSection as AndroidPasskeysSection } from './PasskeysSection';

type Props = { children?: ReactNode; [key: string]: unknown };

const harness = vi.hoisted(() => ({
  passkeysAvailable: false,
  supportsPasskeys: false,
  settingsScreen: {
    isAdmin: false,
    settings: null as Record<string, unknown> | null,
    settingsFailure: null as { connection: boolean; description: string; retry: (() => void) | null } | null,
    scrobblingFailure: null,
    update: vi.fn(),
    setLibraryIncludesServerMusic: vi.fn(),
    setShareActivity: vi.fn(),
    setShareNowPlaying: vi.fn(),
    setShowRatings: vi.fn(),
    explicitRestricted: false,
    allowExplicit: true,
    setAllowExplicit: vi.fn(),
    listenBrainz: undefined,
    lastFm: undefined,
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
    List: Object.assign(Pass, { ForEach: () => null }),
    ProgressView: () => <span role="progressbar" />,
    Section: ({ title, children, footer }: Props) => <section aria-label={title as string | undefined}>{children}{footer as ReactNode}</section>,
    SecureField: () => <input />,
    Slider: () => null,
    Spacer: () => null,
    Text: ({ children }: Props) => <span>{children}</span>,
    TextField: () => <input />,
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
    listRowBackground: mod, listRowInsets: mod, monospacedDigit: mod, submitLabel: mod, textInputAutocapitalization: mod, tint: mod,
  };
});
vi.mock('../../modules/passkeys', () => ({
  createPasskey: vi.fn(),
  PasskeyError: class extends Error {},
  supportsPasskeys: () => harness.supportsPasskeys,
}));
vi.mock('expo-web-browser', () => ({ openBrowserAsync: vi.fn() }));
vi.mock('expo-haptics', () => ({ selectionAsync: vi.fn() }));
vi.mock('expo-linking', () => ({ createURL: () => 'squirmy://settings' }));
vi.mock('../thisDevice', () => ({ deviceNoun: () => 'iPhone' }));
vi.mock('../backdropStyle', () => ({
  backdropBlurLabel: 'Blur', backdropStyleAvailable: () => false, backdropStyleNote: () => '',
  backdropVibrantLabel: 'Vibrant', setBackdropStyle: vi.fn(), useBackdropStyle: () => ({ blur: false, vibrant: false }),
}));
vi.mock('../downloads/DownloadsProvider', () => ({ useViewer: () => ({ role: 'member', canAcquire: false }) }));
vi.mock('../native/Controls', () => ({ plainButton: {}, Symbol: () => null }));
vi.mock('../playback', () => ({
  useCrossfadeAvailable: () => false, useEqualizerAvailable: () => false, useNormalizationBoosts: () => true,
}));
vi.mock('../player/engine', () => ({ supportedCodecs: () => new Set<string>() }));
vi.mock('../player/engine/output', () => ({
  useCrossfadeSetting: () => [0, vi.fn()] as const,
  useEqualizerSetting: () => [{ preset: 'flat', custom: { bandsDb: [], preampDb: null } }, vi.fn()] as const,
  useSmartTransitionsSetting: () => [false, vi.fn()] as const,
}));
vi.mock('../player/queueHeaders', () => ({
  queueHeaderOptions: [], setQueueHeaderMode: vi.fn(), useQueueHeaderMode: () => 'top',
}));
vi.mock('../SheetUI', () => ({ SheetPickerRow: () => null }));
vi.mock('../SheetStack', () => ({
  SheetLink: ({ title }: { title: string }) => <button type="button">{title}</button>,
  SheetPage: ({ title, children }: { title: string; children?: ReactNode }) => <div role="region" aria-label={title}>{children}</div>,
  SheetRowLabel: ({ title }: { title: string }) => <span>{title}</span>,
}));
vi.mock('../streamingCache/StorageSection', () => ({ StorageSection: () => null }));
vi.mock('../surfaces/mediaSuggestions', () => ({
  mediaSuggestionsAvailable: () => false, mediaSuggestionsLabel: '', mediaSuggestionsNote: '', setMediaSuggestions: vi.fn(), useMediaSuggestions: () => false,
}));
vi.mock('../tabBarMinimize', () => ({
  setTabBarMinimizes: vi.fn(), tabBarMinimizeAvailable: () => false, tabBarMinimizeLabel: '', tabBarMinimizeNote: '', useTabBarMinimizes: () => false,
}));
vi.mock('../theme', () => ({ useColors: () => ({ accent: '#8B74F2', muted: '#888', danger: '#f00', text: '#fff' }) }));
vi.mock('../watch/WatchSection', () => ({ WatchSection: () => null }));
vi.mock('../watch/store', () => ({ useWatchSnapshot: () => null }));
vi.mock('./AccountProvider', () => ({
  useAccount: () => ({
    state: { status: 'signedIn', server: { url: 'https://music.example.com', passkeysAvailable: harness.passkeysAvailable } },
  }),
  useSignedInApi: () => ({ auth: { security: vi.fn(), deletePasskey: vi.fn(), renamePasskey: vi.fn(), startPasskey: vi.fn(), addPasskey: vi.fn() } }),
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
  harness.settingsScreen.settings = null;
  harness.settingsScreen.settingsFailure = null;
  harness.settingsScreen.errors = {};
  harness.securityQuery = {
    data: undefined, isPending: false, isLoading: false, isError: false, fetchStatus: 'idle', error: null, refetch: vi.fn(),
  };
});

afterEach(cleanup);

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
    expect(screen.getByRole('button', { name: 'Couldn’t load passkeys. Try again' })).toBeTruthy();
    expect(screen.queryByRole('progressbar')).toBeNull();
    ios.unmount();

    wrap(<AndroidPasskeysSection />);
    expect(screen.getByText('Couldn’t load passkeys. Check your connection to the server.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });
});
