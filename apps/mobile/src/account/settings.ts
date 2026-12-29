import type {
  DolbyAtmosMode, NormalizationMode, NormalizationTarget, ScrobbleService, ScrobblingStatus, StreamQuality, UpdateUserSettings, UserSettings,
} from '@squirmy/contracts';
import { isLastFmReturn, queryKeys } from '@squirmy/contracts/runtime';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';
import * as Linking from 'expo-linking';
import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import { loadFailure } from '../data/errors';
import { useScrobbling, useUpdateSettings, useUserSettings } from '../data/queries';
import { announce } from '../inlineFeedback';
import { useAccount, useAccountKey, useSignedInApi } from './AccountProvider';
import { disconnectConfirmation, lastFmReturnFailure, serviceNames } from './scrobbling';
import { showAlert } from '../dialog';

export { lastFmNote, scrobbleDetail, scrobbleFooter } from './scrobbling';

export const normalizationOptions: readonly { value: NormalizationMode; label: string }[] = [
  { value: 'auto', label: 'Automatic' },
  { value: 'track', label: 'Per Song' },
  { value: 'album', label: 'Per Album' },
  { value: 'off', label: 'Off' },
];

/** The loudness normalization brings songs to, loudest first. */
export const targetOptions: readonly { value: NormalizationTarget; label: string }[] = [
  { value: -14, label: 'Loud (−14 LUFS)' },
  { value: -16, label: 'Medium (−16 LUFS)' },
  { value: -18, label: 'Standard (−18 LUFS)' },
  { value: -23, label: 'Quiet (−23 LUFS)' },
];

/** The user's target; settings kept from before there was one say nothing, which is Standard. */
export function normalizationTarget(settings: Pick<UserSettings, 'normalizationTarget'>): NormalizationTarget {
  return settings.normalizationTarget ?? -18;
}

export const qualityOptions: readonly { value: StreamQuality; label: string }[] = [
  { value: 'original', label: 'Original' },
  { value: 'high', label: 'High' },
  { value: 'data_saver', label: 'Data Saver' },
];

/** Summary of Wi-Fi and cellular streaming quality for a Settings row, naming networks when they differ. */
export function streamingQualitySummary(
  settings: Pick<UserSettings, 'qualityWifi' | 'qualityCellular'>,
  cellularLabel: 'Cellular' | 'Mobile' = 'Cellular',
): string {
  const wifi = qualityOptions.find(option => option.value === settings.qualityWifi)?.label ?? '';
  const cellular = qualityOptions.find(option => option.value === settings.qualityCellular)?.label ?? '';
  return wifi === cellular ? wifi : `Wi-Fi: ${wifi} · ${cellularLabel}: ${cellular}`;
}

/** Short summary of the user's normalization setting for a Settings row. */
export function normalizationSummary(settings: Pick<UserSettings, 'normalization'>): string {
  return normalizationOptions.find(option => option.value === settings.normalization)?.label ?? '';
}

/** Short summary of available scrobbling services for a Settings row. */
export function scrobblingSummary(
  services: readonly (ScrobbleService | undefined)[],
  scrobbleEnabled: (service: ScrobbleService) => boolean,
  failed: boolean,
  loaded = true,
): string | undefined {
  const available = services.filter((service): service is ScrobbleService => Boolean(service?.available));
  if (!available.length) {
    if (failed) return 'Unavailable';
    return loaded ? 'Off' : undefined;
  }
  if (available.some(service => service.connected && service.needsAttention)) return 'Needs Attention';
  const active = available.filter(service => service.connected && scrobbleEnabled(service));
  if (active.length) return active.map(service => serviceNames[service.target]).join(', ');
  if (available.some(service => service.connected)) return 'Paused';
  return 'Off';
}

/** Explicit sharing summary for the Privacy row (never "Privacy: Off"). */
export function privacySummary(settings: Pick<UserSettings, 'shareActivity' | 'shareNowPlaying'>): string {
  const activity = Boolean(settings.shareActivity);
  const nowPlaying = Boolean(settings.shareNowPlaying);
  if (activity && nowPlaying) return 'Sharing All';
  if (activity) return 'Server Only';
  if (nowPlaying) return 'Subsonic Apps';
  return 'Not Sharing';
}

export const dolbyAtmosOptions: readonly { value: DolbyAtmosMode; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'auto', label: 'Automatic' },
];

export const dolbyAtmosNote = 'Prefer Dolby Atmos over stereo by default on devices that support it natively. You can still choose Dolby Atmos on any album.';

/**
 * What turning songs up comes to: `boosts` when the engine playing can (the native one, which
 * has a limiter); the classic engine only turns songs down.
 */
function boostNote(boosts: boolean): string {
  return boosts
    ? 'Quiet songs are turned up to it, with a limiter so their loudest moments don’t distort.'
    : 'Squirmy turns loud songs down to it but never turns quiet ones up.';
}

const ios = Platform.OS === 'ios' && !Platform.isTV;

/** The iOS sheet explains the target separately, only while normalization is on. */
export function normalizationNote(boosts: boolean): string {
  if (ios) return 'Automatic uses Per Album for albums played in order and Per Song otherwise.';
  return `Plays every song at a similar volume. Automatic keeps an album’s own dynamics when you play it in order. Target Loudness sets that volume: Loud is about as loud as most streaming services. ${boostNote(boosts)}`;
}

/** Under Target Loudness. */
export function targetNote(boosts: boolean): string {
  if (ios) return boosts
    ? 'Squirmy adjusts songs to this volume and limits peaks to prevent distortion.'
    : 'Squirmy turns loud songs down to this volume but leaves quieter songs alone.';
  return `How loud songs play with volume normalization on. Loud is about as loud as most streaming services; Quiet leaves the most room for loud moments. ${boostNote(boosts)}`;
}
export const lastFmAdminNote = ios
  ? 'Add a Last.fm API key in the web app’s server settings.'
  : 'Last.fm scrobbling isn’t set up on this server. As an admin, you can add a Last.fm API key in the web app’s server settings.';

/** Where a ListenBrainz user finds the token to paste. */
export const listenBrainzSettingsUrl = 'https://listenbrainz.org/settings/';

/**
 * Loaded when it is used: the Apple TV build has no web browser module, and its settings screen
 * uses the rest of this file.
 */
const webBrowser = () => import('expo-web-browser');

export function openListenBrainzSettings() {
  void webBrowser().then(browser => browser.openBrowserAsync(listenBrainzSettingsUrl));
}

/** The library's switch (`libraryIncludesServerMusic`), worded as on web. */
export const serverMusicLabel = 'Show all of this server’s music in your library';
export const serverMusicNote = 'Your library is what you heart, with the music you upload. This adds every album on this server too. Everything on this server is on Home either way, and plays for everyone.';

/** Explicit content (`allowExplicit`), worded as on web. An admin can turn it off for the user and keep it off. */
export const ratingsLabel = 'Show star ratings';
export const ratingsNote = 'Rate songs from one to five stars in their menus; the heart still decides what is in your library.';

export const explicitLabel = 'Allow explicit content';
export const explicitNote = 'Turn it off to gray out songs marked explicit and keep them out of search, mixes, autoplay and your queue. A clean version plays instead when there is one.';
export const explicitRestrictedNote = 'An admin turned explicit content off for your account. Ask them to turn it back on.';

export const shareActivityLabel = 'Share Listening Activity';
export const shareActivityNote = 'Share what you’re listening to with others on this server.';
export const shareNowPlayingLabel = 'Share what I’m listening to with other users on this server';
export const shareNowPlayingNote = 'Lets other users see your current song in Subsonic apps.';

export const adaptiveQualityLabel = 'Adaptive quality';
export const adaptiveQualityNote = 'Lowers streaming quality after repeated buffering and raises it again when playback is stable.';

export const qualityNote = 'Original streams the file as it is when this device can play it. High is Opus at 192 kbps, or AAC at 256 kbps where Opus can’t play. Data Saver uses the least data.';

/** What the settings screen says under a section's controls when the server or the service refused. */
export const scrobbleFailures = {
  token: 'ListenBrainz didn’t accept that token.',
  disconnect: 'Couldn’t disconnect. Try again.',
  lastFm: 'Couldn’t reach Last.fm. Try again.',
} as const;

/** A refused settings change, said under the controls that made it. */
export function saveFailure(error: unknown): string {
  return `Couldn’t save that change. ${loadFailure(error).description}`;
}

/** Where a settings change's refusal appears. */
export type SettingsSection = 'playback' | 'library' | 'privacy' | ScrobbleService['target'];

type SectionErrors = Partial<Record<SettingsSection, string>>;
const emptyErrors: SectionErrors = {};
let errorAccount: string | null = null;
let currentErrors: SectionErrors = emptyErrors;
const errorListeners = new Set<() => void>();

function subscribeErrors(listener: () => void) {
  errorListeners.add(listener);
  return () => { errorListeners.delete(listener); };
}

function errorsFor(account: string | null): SectionErrors {
  return account === errorAccount ? currentErrors : emptyErrors;
}

function setSectionError(account: string | null, section: SettingsSection, message: string | null) {
  const base = account === errorAccount ? currentErrors : {};
  const next = { ...base };
  if (message) next[section] = message;
  else delete next[section];
  errorAccount = account;
  currentErrors = Object.keys(next).length ? next : emptyErrors;
  for (const listener of errorListeners) listener();
  if (message) announce(message);
}

/** Reset shared settings errors between tests. */
export function resetSettingsErrorsForTest(): void {
  errorAccount = null;
  currentErrors = emptyErrors;
  for (const listener of errorListeners) listener();
}

/** The scrobbling switch in `UserSettings` for each service. */
const switchFor = { listenbrainz: 'scrobbleListenBrainz', lastfm: 'scrobbleLastFm' } as const satisfies Record<ScrobbleService['target'], keyof UpdateUserSettings>;

/**
 * A query's failure to load, for the screen to show with a way to try again. A request waiting
 * for the connection (paused) has failed for now, too. Null while it has data or is loading.
 */
function failureOf(query: { data?: unknown; isError: boolean; isPending: boolean; fetchStatus: string; error: unknown; refetch: () => unknown }) {
  if (query.data !== undefined || !(query.isError || (query.isPending && query.fetchStatus === 'paused'))) return null;
  const failure = loadFailure(query.error);
  return { connection: failure.connection, description: failure.description, retry: failure.retry ? () => void query.refetch() : null };
}

/**
 * The signed-in user's settings and scrobbling connections, with the changes the settings
 * screen makes. A refused change is kept per section (`errors`), for the screen to show under
 * that section's controls until the next try there.
 */
export function useSettingsScreen() {
  const api = useSignedInApi();
  const { state } = useAccount();
  const accountKey = useAccountKey();
  const queryClient = useQueryClient();
  const errors = useSyncExternalStore(subscribeErrors, () => errorsFor(accountKey));
  const setError = (section: SettingsSection, message: string | null) => setSectionError(accountKey, section, message);
  const settings = useUserSettings();
  const scrobbling = useScrobbling();
  const update = useUpdateSettings();
  // A connection response includes usernames for every service. Keep the original
  // query through navigation, but discard the result once a profile switch clears it.
  const cache = queryClient.getQueryCache();
  const statusKey = queryKeys.scrobbling();
  const query = cache.find({ queryKey: statusKey });
  const isCurrent = () => query !== undefined && cache.get(query.queryHash) === query;
  const begin = (target: ScrobbleService['target']) => {
    setError(target, null);
    return isCurrent;
  };
  const setStatus = (status: ScrobblingStatus, _input: string, current: () => boolean) => {
    if (current()) queryClient.setQueryData(statusKey, status);
  };
  const refreshStatus = () => {
    if (isCurrent()) return queryClient.invalidateQueries({ queryKey: statusKey });
  };
  const service = (target: ScrobbleService['target']) => scrobbling.data?.services.find(item => item.target === target);

  const connectListenBrainz = useMutation({
    mutationFn: (token: string) => api!.scrobble.connectListenBrainz({ token }),
    onMutate: () => begin('listenbrainz'),
    onSuccess: setStatus,
    onError: (_error, _token, current) => { if (current?.()) setError('listenbrainz', scrobbleFailures.token); },
  });
  const disconnect = useMutation({
    mutationFn: (target: ScrobbleService['target']) => target === 'listenbrainz' ? api!.scrobble.disconnectListenBrainz() : api!.scrobble.disconnectLastFm(),
    onMutate: begin,
    onSuccess: setStatus,
    onError: (_error, target, current) => { if (current?.()) setError(target, scrobbleFailures.disconnect); },
  });
  const connectLastFm = useMutation({
    mutationFn: async () => {
      const WebBrowser = await webBrowser();
      const returnTo = Linking.createURL('settings');
      // The server finishes the connection, then sends the browser back to the app, which closes
      // it and says how it went. A build whose scheme the server doesn't know (Expo Go) can only
      // open the approval and look again when the browser is closed.
      if (!isLastFmReturn(returnTo)) {
        await WebBrowser.openBrowserAsync((await api!.scrobble.startLastFm()).url);
        return null;
      }
      const { url } = await api!.scrobble.startLastFm({ returnTo });
      const result = await WebBrowser.openAuthSessionAsync(url, returnTo);
      return result.type === 'success' ? lastFmReturnFailure(result.url) : null;
    },
    onMutate: () => begin('lastfm'),
    onSuccess: (failure, _input, current) => { if (failure && current()) setError('lastfm', failure); },
    onError: (_error, _input, current) => { if (current?.()) setError('lastfm', scrobbleFailures.lastFm); },
    onSettled: (_result, _error, _input, current) => { if (current?.()) return refreshStatus(); },
  });

  /**
   * Saves a change, shown at once; a refusal puts it back and records the error in the shared
   * store so navigating back from a subpage right after toggling never drops the refusal.
   */
  const save = (section: SettingsSection, change: UpdateUserSettings, onSettled?: () => unknown) => {
    setError(section, null);
    void update.mutateAsync(change)
      .catch(error => setSectionError(accountKey, section, saveFailure(error)))
      .finally(() => { void onSettled?.(); });
  };

  return {
    isAdmin: state.status === 'signedIn' && state.user.role === 'admin',
    settings: settings.data,
    /** Why the settings didn't load, with a way to try again. */
    settingsFailure: failureOf(settings),
    /** Whether the scrobbling status response has arrived (distinguishes empty from loading). */
    scrobblingLoaded: scrobbling.data !== undefined,
    /** Why the scrobbling connections didn't load, with a way to try again. */
    scrobblingFailure: failureOf(scrobbling),
    update: (change: UpdateUserSettings) => save('playback', change),
    /** Whether the library holds all of the server's music, not only what the user saved. */
    setLibraryIncludesServerMusic: (libraryIncludesServerMusic: boolean) => save('library', { libraryIncludesServerMusic }),
    setShareActivity: (shareActivity: boolean) => save('privacy', { shareActivity }),
    setShareNowPlaying: (shareNowPlaying: boolean) => save('privacy', { shareNowPlaying }),
    /** Whether song menus offer 1 to 5 stars, as on web. */
    setShowRatings: (showRatings: boolean) => save('library', { showRatings }),
    /** An admin turned explicit content off for this account; the switch is shown off and cannot be changed. */
    explicitRestricted: state.status === 'signedIn' && (state.user.explicitRestricted ?? false),
    /** Whether explicit songs play: the user's own switch, under an admin's restriction. */
    allowExplicit: state.status === 'signedIn' ? (state.user.explicitRestricted ? false : settings.data?.allowExplicit ?? true) : true,
    setAllowExplicit: (allowExplicit: boolean) => save('library', { allowExplicit }),
    listenBrainz: service('listenbrainz'),
    lastFm: service('lastfm'),
    /** The user's switch for a service; the settings change at once, the status when the server answers. */
    scrobbleEnabled: (service: ScrobbleService) => settings.data?.[switchFor[service.target]] ?? service.enabled,
    setScrobbling: (target: ScrobbleService['target'], enabled: boolean) => save(target, { [switchFor[target]]: enabled }, refreshStatus),
    connectListenBrainz: connectListenBrainz.mutate,
    connectingListenBrainz: connectListenBrainz.isPending,
    connectLastFm: () => connectLastFm.mutate(),
    /** Asks first, as plays still waiting to be sent are dropped with the connection. */
    disconnect: (target: ScrobbleService['target']) => {
      const { title, message } = disconnectConfirmation(target);
      if (!Platform.isTV) void Promise.resolve(Haptics.selectionAsync()).catch(() => undefined);
      showAlert(title, message, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Disconnect', style: 'destructive', onPress: () => disconnect.mutate(target) },
      ]);
    },
    /** What the last try in each section was refused with, shown under its controls. */
    errors,
  };
}
