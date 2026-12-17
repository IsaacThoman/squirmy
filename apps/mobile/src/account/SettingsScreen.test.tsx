// @vitest-environment jsdom
import type { ExternalAccount } from '@squirmy/client-core';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AudioFormatScreen } from './AudioFormatScreen';
import { SettingsScreen } from './SettingsScreen';

type Props = { children?: ReactNode; [key: string]: unknown };

const harness = vi.hoisted(() => ({
  external: undefined as ExternalAccount | undefined,
  equalizerAvailable: true,
  crossfadeAvailable: true,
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
}));

vi.mock('react-native', () => ({
  Platform: { OS: 'android', isTV: false },
  StyleSheet: { create: <T,>(styles: T) => styles },
  View: ({ children }: Props) => <div>{children}</div>,
  useWindowDimensions: () => ({ width: 412, height: 915, fontScale: 1, scale: 3 }),
}));
vi.mock('@expo/ui/jetpack-compose', () => {
  const Pass = ({ children }: Props) => <div>{children}</div>;
  return { Column: Pass, Row: Pass, Slider: () => null, Text: ({ children }: Props) => <span>{children}</span> };
});
vi.mock('@expo/ui/jetpack-compose/modifiers', () => {
  const mod = () => ({});
  return { fillMaxWidth: mod, padding: mod, semantics: mod, weight: mod, width: mod };
});
vi.mock('expo-router', () => ({ useRouter: () => ({ back: vi.fn(), canGoBack: () => true, push: vi.fn(), replace: vi.fn() }) }));
vi.mock('../closeSheet', () => ({ closeSheet: vi.fn() }));
vi.mock('expo-haptics', () => ({ selectionAsync: vi.fn() }));
vi.mock('expo-linking', () => ({ createURL: () => 'squirmy://settings' }));
vi.mock('expo-web-browser', () => ({ openBrowserAsync: vi.fn() }));
vi.mock('../dialog', () => ({ showAlert: vi.fn() }));
vi.mock('../data/queries', () => ({
  useScrobbling: () => ({ data: undefined }),
  useUpdateSettings: () => ({ mutate: vi.fn() }),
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
vi.mock('../player/transportModes', () => ({
  setShowTransportModes: vi.fn(), transportModesLabel: 'Shuffle and Repeat',
  transportModesSupporting: 'Show shuffle and repeat controls on Now Playing', useShowTransportModes: () => false,
}));
vi.mock('../material', () => ({
  Button: ({ label }: { label: string }) => <button type="button">{label}</button>,
  ButtonGroup: ({ children }: Props) => <div>{children}</div>,
  IconButton: ({ accessibilityLabel }: { accessibilityLabel?: string }) => <button type="button" aria-label={accessibilityLabel} />,
  ListItem: ({ headline, supporting }: { headline: string; supporting?: string }) => <div><span>{headline}</span>{supporting && <span>{supporting}</span>}</div>,
  M3Host: ({ children }: Props) => <div>{children}</div>,
  SectionHeader: ({ title }: { title: string }) => <h2>{title}</h2>,
  Text: ({ children }: Props) => <span>{children}</span>,
  TextField: () => <input />,
  fonts: { text: 'sans' },
  gutter: 16,
  haptics: { segmentTick: vi.fn() },
  list: { padding: 16, segmentOuter: 16, segmentInner: 4 },
  useM3Colors: () => ({ surfaceContainer: '#111', onSurface: '#fff', onSurfaceVariant: '#aaa', error: '#f00' }),
}));
vi.mock('../streamingCache/StorageSection', () => ({ StorageSection: () => <section aria-label="Storage">StorageSection</section> }));
vi.mock('./PasskeysSection', () => ({ PasskeysSection: () => <section aria-label="Passkeys">PasskeysSection</section> }));
vi.mock('./AccountProvider', () => ({
  useAccount: () => ({
    state: {
      status: 'signedIn',
      user: { id: 'u1', username: 'alice', displayName: 'Alice', role: 'admin', canUpload: true },
      server: { url: 'https://music.example.com', name: 'Server', version: '1.0', external: harness.external },
    },
  }),
}));
vi.mock('./SettingsList', () => ({
  ActionItem: ({ headline }: { headline: string }) => <button type="button">{headline}</button>,
  ChoiceItem: ({ headline }: { headline: string }) => <div>{headline}</div>,
  Note: ({ children }: { children: string }) => <p>{children}</p>,
  SectionLoading: ({ label }: { label: string }) => <span role="progressbar" aria-label={label} />,
  SettingsPage: ({ title, children }: { title: string; children?: ReactNode }) => <main aria-label={title}>{children}</main>,
  SettingsSection: ({ title, footer, error, children }: { title?: string; footer?: string | null; error?: string | null; children?: ReactNode }) => (
    <section aria-label={title}>{children}{error ? <p>{error}</p> : null}{footer ? <p>{footer}</p> : null}</section>
  ),
  SwitchItem: ({ headline, supporting }: { headline: string; supporting?: string | null }) => <div><span>{headline}</span>{supporting && <span>{supporting}</span>}</div>,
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
  harness.equalizerAvailable = true;
  harness.crossfadeAvailable = true;
  harness.settingsScreen.isAdmin = true;
  harness.settingsScreen.settings = fullSettings;
  harness.settingsScreen.settingsFailure = null;
  harness.settingsScreen.scrobblingFailure = { connection: false, description: 'Scrobble error', retry: null };
  harness.settingsScreen.listenBrainz = { target: 'listenbrainz', available: true, connected: false, enabled: false, needsAttention: false, lastError: null };
  harness.settingsScreen.lastFm = { target: 'lastfm', available: false, connected: false, enabled: false, needsAttention: false, lastError: null };
  harness.settingsScreen.errors = {};
});

afterEach(cleanup);

describe('SettingsScreen & AudioFormatScreen external account gating (Android)', () => {
  it('shows all Squirmy settings for a native server', () => {
    render(<SettingsScreen />);
    expect(screen.getByText('Audio format')).toBeTruthy();
    expect(screen.getByText('Volume normalization')).toBeTruthy();
    expect(screen.getByText('Target loudness')).toBeTruthy();
    expect(screen.getByText('Equalizer')).toBeTruthy();
    expect(screen.getByText('Crossfade')).toBeTruthy();
    expect(screen.getByText('Shuffle and Repeat')).toBeTruthy();
    expect(screen.getByText('Wi-Fi')).toBeTruthy();
    expect(screen.getByText('Mobile data')).toBeTruthy();
    expect(screen.getByText('Adaptive quality')).toBeTruthy();
    expect(screen.getByText('Include all server music')).toBeTruthy();
    expect(screen.getByText('Show star ratings')).toBeTruthy();
    expect(screen.getByText('Allow explicit content')).toBeTruthy();
    expect(screen.getByLabelText('Passkeys')).toBeTruthy();
    expect(screen.getByLabelText('Storage')).toBeTruthy();
    expect(screen.getByLabelText('Privacy')).toBeTruthy();
    expect(screen.getByLabelText('Scrobbling')).toBeTruthy();
    expect(screen.getByLabelText('ListenBrainz')).toBeTruthy();
    expect(screen.getByLabelText('Last.fm')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delete account…' })).toBeTruthy();
  });

  it('hides Squirmy-only sections on Subsonic while keeping audio, quality, storage and Star ratings', () => {
    harness.external = subsonicAccount;
    render(<SettingsScreen />);

    // Kept
    expect(screen.getByText('Volume normalization')).toBeTruthy();
    expect(screen.getByText('Target loudness')).toBeTruthy();
    expect(screen.getByText('Equalizer')).toBeTruthy();
    expect(screen.getByText('Crossfade')).toBeTruthy();
    expect(screen.getByText('Shuffle and Repeat')).toBeTruthy();
    expect(screen.getByText('Wi-Fi')).toBeTruthy();
    expect(screen.getByText('Mobile data')).toBeTruthy();
    expect(screen.getByText('Adaptive quality')).toBeTruthy();
    expect(screen.getByText('Show star ratings')).toBeTruthy();
    expect(screen.getByLabelText('Storage')).toBeTruthy();

    // Hidden
    expect(screen.queryByText('Audio format')).toBeNull();
    expect(screen.queryByText('Include all server music')).toBeNull();
    expect(screen.queryByText('Allow explicit content')).toBeNull();
    expect(screen.queryByText(/Your library is what you heart/)).toBeNull();
    expect(screen.queryByLabelText('Passkeys')).toBeNull();
    expect(screen.queryByLabelText('Privacy')).toBeNull();
    expect(screen.queryByLabelText('Scrobbling')).toBeNull();
    expect(screen.queryByLabelText('ListenBrainz')).toBeNull();
    expect(screen.queryByLabelText('Last.fm')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete account…' })).toBeNull();
  });

  it('hides Star ratings and the Library section on Jellyfin', () => {
    harness.external = jellyfinAccount;
    render(<SettingsScreen />);

    expect(screen.getByText('Volume normalization')).toBeTruthy();
    expect(screen.getByLabelText('Storage')).toBeTruthy();
    expect(screen.queryByText('Show star ratings')).toBeNull();
    expect(screen.queryByLabelText('Library')).toBeNull();
    expect(screen.queryByText('Audio format')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete account…' })).toBeNull();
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
