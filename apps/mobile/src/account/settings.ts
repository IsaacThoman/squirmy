import {
  isLastFmReturn, queryKeys, type DolbyAtmosMode, type NormalizationMode, type NormalizationTarget, type ScrobbleService, type ScrobblingStatus, type StreamQuality,
  type UpdateUserSettings, type UserSettings,
} from '@squirmy/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';
import * as Linking from 'expo-linking';
import { useState } from 'react';
import { Platform } from 'react-native';
import { loadFailure } from '../data/errors';
import { useScrobbling, useUpdateSettings, useUserSettings } from '../data/queries';
import { announce } from '../inlineFeedback';
import { useAccount, useSignedInApi } from './AccountProvider';
import { disconnectConfirmation, lastFmReturnFailure } from './scrobbling';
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

function optionLabel<T extends string | number>(options: readonly { value: T; label: string }[], value: T): string {
  return options.find(option => option.value === value)?.label ?? '';
}

/** Value or labeled subtitle for iOS Settings → Streaming Quality (avoids ambiguous shorthand). */
export function streamingQualityDetail(settings: Pick<UserSettings, 'qualityWifi' | 'qualityCellular'>): { value?: string; subtitle?: string } {
  const wifi = optionLabel(qualityOptions, settings.qualityWifi);
  const cellular = optionLabel(qualityOptions, settings.qualityCellular);
  return wifi === cellular ? { value: wifi } : { subtitle: `Wi-Fi: ${wifi} · Cellular: ${cellular}` };
}

/** Short summary for Settings → Streaming Quality when both networks match, or labeled pair. */
export function streamingQualitySummary(settings: Pick<UserSettings, 'qualityWifi' | 'qualityCellular'>): string {
  const wifi = optionLabel(qualityOptions, settings.qualityWifi);
  const cellular = optionLabel(qualityOptions, settings.qualityCellular);
  return wifi === cellular ? wifi : `Wi-Fi: ${wifi} · Cellular: ${cellular}`;
}

/** One-line supporting summary for Android Settings → Streaming quality. */
export function streamingQualitySupporting(settings: Pick<UserSettings, 'qualityWifi' | 'qualityCellular'>): string {
  const wifi = optionLabel(qualityOptions, settings.qualityWifi);
  const cellular = optionLabel(qualityOptions, settings.qualityCellular);
  if (wifi === cellular) return `${wifi} on Wi-Fi and mobile data`;
  return `Wi-Fi: ${wifi} · Mobile data: ${cellular}`;
}

/** Short summary for iOS Settings → Volume Normalization. */
export function normalizationSummary(settings: Pick<UserSettings, 'normalization'>): string {
  return optionLabel(normalizationOptions, settings.normalization);
}

/** Supporting summary for Android Settings → Volume normalization. */
export function normalizationSupporting(settings: Pick<UserSettings, 'normalization' | 'normalizationTarget'>): string {
  const mode = optionLabel(normalizationOptions, settings.normalization);
  if (settings.normalization === 'off') return mode;
  const target = optionLabel(targetOptions, normalizationTarget(settings));
  return `${mode} · ${target}`;
}

/** Short summary for iOS Settings → Privacy (names what is shared rather than inverting "Privacy: Off"). */
export function privacySummary(settings: Pick<UserSettings, 'shareActivity' | 'shareNowPlaying'>): string {
  const activity = settings.shareActivity;
  const nowPlaying = settings.shareNowPlaying ?? false;
  if (activity && nowPlaying) return 'Sharing Both';
  if (activity) return 'Listening Activity';
  if (nowPlaying) return 'Other Apps';
  return 'Not Sharing';
}

/** Supporting summary for Android Settings → Privacy. */
export function privacySupporting(settings: Pick<UserSettings, 'shareActivity' | 'shareNowPlaying'>): string {
  const activity = settings.shareActivity;
  const nowPlaying = settings.shareNowPlaying ?? false;
  if (activity && nowPlaying) return 'Sharing listening activity and current song';
  if (activity) return 'Sharing listening activity on this server';
  if (nowPlaying) return 'Sharing current song in Subsonic apps';
  return 'Not sharing what you play';
}

/** Summary for Settings → Scrobbling on both iOS and Android (ignores unavailable services). */
export function scrobblingSummary(
  services: readonly (ScrobbleService | undefined)[],
  scrobbleEnabled: (service: ScrobbleService) => boolean,
  failure: unknown,
): string | undefined {
  const present = services.filter((item): item is ScrobbleService => Boolean(item));
  if (!present.length) return failure ? 'Unavailable' : undefined;
  const available = present.filter(service => service.available);
  if (available.some(service => service.connected && (service.needsAttention || Boolean(service.lastError)))) {
    return 'Needs Attention';
  }
  const active = available.filter(service => service.connected && scrobbleEnabled(service));
  if (active.length) return active.map(service => service.target === 'listenbrainz' ? 'ListenBrainz' : 'Last.fm').join(', ');
  if (available.some(service => service.connected)) return 'Paused';
  return 'Off';
}

/** Supporting summary for Android Settings → Library on a Squirmy server. */
export function librarySupporting(settings: Pick<UserSettings, 'libraryIncludesServerMusic' | 'showRatings'>, allowExplicit: boolean): string {
  const parts: string[] = [];
  if (settings.libraryIncludesServerMusic) parts.push('All server music');
  if (settings.showRatings) parts.push('Star ratings');
  if (!allowExplicit) parts.push('Explicit off');
  return parts.length ? parts.join(' · ') : 'Server music, star ratings, explicit content';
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

/** Under the mode section of Volume Normalization (concise single sentence, no Target Loudness repetition). */
export const normalizationModeNote = 'Plays every song at a similar volume; Automatic keeps an album’s dynamics when played in order.';

/** Under the Target Loudness section of Volume Normalization (concise single sentence). */
export function targetLoudnessNote(boosts: boolean): string {
  return boosts
    ? 'Loud matches most streaming services while Quiet preserves more dynamics, with a limiter so quiet songs turned up don’t distort.'
    : 'Loud matches most streaming services while Quiet preserves more dynamics; Squirmy turns loud songs down but never boosts quiet ones.';
}

/** Under the normalization settings (kept for Apple TV's single-note layout). */
export function normalizationNote(boosts: boolean): string {
  return `Plays every song at a similar volume. Automatic keeps an album’s own dynamics when you play it in order. Target Loudness sets that volume: Loud is about as loud as most streaming services. ${boostNote(boosts)}`;
}

/** The target's own word, where it has one (the TV's). */
export function targetNote(boosts: boolean): string {
  return `How loud songs play with volume normalization on. Loud is about as loud as most streaming services; Quiet leaves the most room for loud moments. ${boostNote(boosts)}`;
}
export const lastFmAdminNote = 'Last.fm scrobbling isn’t set up on this server. As an admin, you can add a Last.fm API key in the web app’s server settings.';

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
  const queryClient = useQueryClient();
  const [errors, setErrors] = useState<Partial<Record<SettingsSection, string>>>({});
  const setError = (section: SettingsSection, message: string | null) => {
    setErrors(current => ({ ...current, [section]: message ?? undefined }));
    if (message) announce(message);
  };
  const settings = useUserSettings();
  const scrobbling = useScrobbling();
  const update = useUpdateSettings();
  const setStatus = (status: ScrobblingStatus) => queryClient.setQueryData(queryKeys.scrobbling(), status);
  const refreshStatus = () => queryClient.invalidateQueries({ queryKey: queryKeys.scrobbling() });
  const service = (target: ScrobbleService['target']) => scrobbling.data?.services.find(item => item.target === target);

  const connectListenBrainz = useMutation({
    mutationFn: (token: string) => api!.scrobble.connectListenBrainz({ token }),
    onMutate: () => setError('listenbrainz', null),
    onSuccess: setStatus,
    onError: () => setError('listenbrainz', scrobbleFailures.token),
  });
  const disconnect = useMutation({
    mutationFn: (target: ScrobbleService['target']) => target === 'listenbrainz' ? api!.scrobble.disconnectListenBrainz() : api!.scrobble.disconnectLastFm(),
    onMutate: target => setError(target, null),
    onSuccess: setStatus,
    onError: (_error, target) => setError(target, scrobbleFailures.disconnect),
  });
  const connectLastFm = useMutation({
    mutationFn: async () => {
      const WebBrowser = await webBrowser();
      // Android returns via an intent into Expo Router, so target the Scrobbling screen directly.
      const returnTo = Linking.createURL(Platform.OS === 'android' ? 'settings-scrobbling' : 'settings');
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
    onMutate: () => setError('lastfm', null),
    onSuccess: failure => { if (failure) setError('lastfm', failure); },
    onError: () => setError('lastfm', scrobbleFailures.lastFm),
    onSettled: refreshStatus,
  });

  /** Saves a change, shown at once; a refusal puts it back and says so under `section`'s controls. */
  const save = (section: SettingsSection, change: UpdateUserSettings, onSettled?: () => unknown) => {
    setError(section, null);
    update.mutate(change, { onError: error => setError(section, saveFailure(error)), onSettled });
  };

  const settingsFailure = failureOf(settings);
  const rawScrobblingFailure = failureOf(scrobbling);
  // On the Scrobbling page, retrying after an offline error should refetch both scrobbling and settings.
  const scrobblingFailure = rawScrobblingFailure && {
    ...rawScrobblingFailure,
    retry: rawScrobblingFailure.retry ? () => {
      rawScrobblingFailure.retry?.();
      if (settingsFailure?.retry) settingsFailure.retry();
    } : null,
  };

  return {
    isAdmin: state.status === 'signedIn' && state.user.role === 'admin',
    settings: settings.data,
    /** Why the settings didn't load, with a way to try again. */
    settingsFailure,
    /** Why the scrobbling connections didn't load, with a way to try again. */
    scrobblingFailure,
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
      void Haptics.selectionAsync();
      showAlert(title, message, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Disconnect', style: 'destructive', onPress: () => disconnect.mutate(target) },
      ]);
    },
    /** What the last try in each section was refused with, shown under its controls. */
    errors,
  };
}
