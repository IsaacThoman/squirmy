import { ApiError } from '@squirmy/client-core';
import * as Linking from 'expo-linking';
import { router, useRootNavigationState } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { scheduleOnUI } from 'react-native-worklets';
import AppIntents, { type IntentRequest } from '../../modules/app-intents';
import { useAccount, useServerUrl, useSignedInApi } from '../account/AccountProvider';
import { useTrackStore } from '../data/library';
import { useHome } from '../data/queries';
import { useRealtime } from '../data/realtime';
import { useAvailabilityNow, useDownloadManager, useViewer } from '../downloads/DownloadsProvider';
import { pageHref } from '../library/links';
import { useCurrentTrack, usePlaybackActions, useSessionRuntime, useSessionSelection, type PlaybackActions } from '../playback';
import { present, settle, usePlayerTransition } from '../player/transition';
import { useStreamingCache } from '../streamingCache/context';
import { nextDownloadActivity, type DownloadActivity } from './downloadActivity';
import { donationFor, IntentRefusal, intentText, runIntent, type IntentDeps } from './intents';
import { widgetLink, type WidgetLink } from './links';
import { useMediaSuggestions } from './mediaSuggestions';
import { snapshotKey, suggestedMediaItems, suggestedMediaKey, surfaceSnapshot } from './snapshot';
import { Waiters } from '../waiters';

type Native = NonNullable<typeof AppIntents>;

/** How long a request waits for the account and the session client of an app launched for it. */
const startWaitMs = 10_000;
/** How long an answer waits for a command to reach the server, and for a play to sound. */
const commandWaitMs = 6000;
const playbackWaitMs = 12_000;
/** Widgets are written once the session has been still this long. */
const writeDelayMs = 400;
/** How long a cold-start `now-playing` deep link waits for the session to restore a current track. */
const nowPlayingLinkWaitMs = 5000;

/**
 * Squirmy outside the app, on iOS: answers Siri, Shortcuts and the widgets' buttons, writes
 * what the widgets show, tells Siri what was played, keeps the downloads Live Activity, and
 * follows the widgets' links. Renders nothing.
 */
export function SystemSurfaces() {
  const { state } = useAccount();
  return AppIntents && state.status !== 'restoring' ? <Surfaces native={AppIntents} /> : null;
}

function Surfaces({ native }: { native: Native }) {
  const { state } = useAccount();
  const api = useSignedInApi();
  const serverUrl = useServerUrl();
  const { offline, holdOpen } = useRealtime();
  const viewer = useViewer();
  const { canPlay } = useAvailabilityNow();
  const tracks = useTrackStore();
  const runtime = useSessionRuntime();
  const actions = usePlaybackActions();
  const track = useCurrentTrack();
  // Read only what widgets and Siri donations show: queue edits, volume changes, audio route
  // updates and other devices' heartbeats do not re-render this root listener.
  const playback = useSessionSelection(snapshot => {
    const { session, devices, isActiveDevice } = snapshot;
    const remoteDevice = session.activeDeviceId && !isActiveDevice
      ? devices.find(device => device.id === session.activeDeviceId)?.name ?? null
      : null;
    return {
      current: session.current,
      playing: session.playing,
      positionMs: session.positionMs,
      anchorAt: session.anchorAt,
      context: session.context,
      remoteDevice,
    };
  }, (a, b) => a.current === b.current && a.playing === b.playing && a.positionMs === b.positionMs
    && a.anchorAt === b.anchorAt && a.context === b.context && a.remoteDevice === b.remoteDevice);
  const downloads = useDownloadManager();
  const cache = useStreamingCache();
  const mediaSuggestions = useMediaSuggestions();
  const suggestionsEnabled = Boolean(native.hasMediaSuggestions && mediaSuggestions);
  // Jump Back In needs fresh Home data even while the app shows another tab.
  const home = useHome(native.hasWidgets || suggestionsEnabled).data;
  const { motion, close } = usePlayerTransition();

  // Requests read the app as it is when they run, not as it was when they arrived.
  const live = useRef({ state, api, serverUrl, offline, viewer, canPlay, tracks, runtime, actions, current: playback.current, playing: playback.playing });
  live.current = { state, api, serverUrl, offline, viewer, canPlay, tracks, runtime, actions, current: playback.current, playing: playback.playing };
  const [waiters] = useState(() => new Waiters());
  useEffect(() => waiters.notify());

  useEffect(() => {
    const answer = async ({ id, action, payload }: IntentRequest) => {
      const release = holdOpen();
      try {
        // An app launched for this request is still restoring the account, then the session.
        await waiters.until(() => live.current.state.status !== 'restoring', startWaitMs);
        if (live.current.state.status !== 'signedIn') throw new IntentRefusal(intentText.signedOut);
        const lookup = action === 'search' || action === 'lookup';
        if (!lookup) await waiters.until(() => live.current.runtime !== null, startWaitMs);
        const deps = intentDeps(live.current);
        const session = live.current.runtime;
        if (!lookup && !session) throw new IntentRefusal(intentText.offline);
        const outcome = await runIntent(action, payload, deps);
        if (outcome.wait !== 'none' && session) {
          await session.settled(outcome.wait, outcome.wait === 'playback' ? playbackWaitMs : commandWaitMs);
          // iOS reloads a widget once its button's intent is answered: it should find the change.
          await writeWidgets.current();
        }
        native.respond(id, outcome.result, null);
      } catch (error) {
        native.respond(id, null, refusal(error));
      } finally {
        release();
      }
    };
    const subscription = native.addListener('onRequest', request => void answer(request));
    native.setListening(true);
    return () => {
      native.setListening(false);
      subscription.remove();
    };
  }, [holdOpen, native, waiters]);

  // The widgets: written when what they show changes, Home's Jump back in included.
  const { current, playing, positionMs, context, remoteDevice } = playback;
  const signedIn = state.status === 'signedIn';
  const written = useRef<string | null>(null);
  const writeWidgets = useRef(async () => undefined as void);
  writeWidgets.current = async () => {
    if (state.status === 'restoring' || !native.hasWidgets) return;
    const built = surfaceSnapshot({
      signedIn, serverUrl, now: Date.now(), home,
      playing: {
        current, track, playing,
        positionMs: live.current.runtime?.positionMs() ?? positionMs,
        device: remoteDevice,
      },
      keptArtwork: artworkId => downloads?.artworkUri(artworkId) ?? cache?.artworkUri(artworkId) ?? null,
    });
    const key = snapshotKey(built);
    if (key === written.current) return;
    written.current = key;
    await native.setSnapshot(built.snapshot, built.artwork).catch(() => {
      written.current = null;
    });
  };
  useEffect(() => {
    const timer = setTimeout(() => void writeWidgets.current(), writeDelayMs);
    return () => clearTimeout(timer);
  }, [cache, current, downloads, home, native, playback, playing, positionMs, remoteDevice, serverUrl, signedIn, state.status, track]);

  // What the session plays from, for Siri's suggestions; not what a relaunch restored.
  const donated = useRef<string | null | undefined>(undefined);
  const donationMeta = useRef({ track, home, serverUrl, downloads, cache });
  donationMeta.current = { track, home, serverUrl, downloads, cache };
  useEffect(() => {
    if (!signedIn) return;
    const { track: currentTrack, home: currentHome, serverUrl: currentServerUrl, downloads: currentDownloads, cache: currentCache } = donationMeta.current;
    const item = donationFor(context, {
      track: currentTrack,
      home: currentHome,
      serverUrl: currentServerUrl,
      keptArtwork: artworkId => currentDownloads?.artworkUri(artworkId) ?? currentCache?.artworkUri(artworkId) ?? null,
    });
    const key = item?.id ?? null;
    const first = donated.current === undefined;
    if (key === donated.current) return;
    donated.current = key;
    if (item && !first) {
      native.donate(item).catch(() => undefined);
      if (suggestionsEnabled) native.donateMediaSuggestion?.(item).catch(() => undefined);
    }
  }, [context, native, signedIn, suggestionsEnabled]);

  // SiriKit Lock Screen and Control Center media suggestions: Jump back in and Made for you when
  // opted in from Settings; cleared whenever turned off or signed out.
  const suggestionsWritten = useRef<string | null>(null);
  useEffect(() => {
    if (!native.hasMediaSuggestions || state.status === 'restoring') return;
    if (!signedIn || !mediaSuggestions) {
      if (suggestionsWritten.current !== 'cleared') {
        suggestionsWritten.current = 'cleared';
        native.clearMediaSuggestions?.().catch(() => { suggestionsWritten.current = null; });
      }
      return;
    }
    const timer = setTimeout(() => {
      const items = suggestedMediaItems({
        home,
        serverUrl,
        keptArtwork: artworkId => downloads?.artworkUri(artworkId) ?? cache?.artworkUri(artworkId) ?? null,
      });
      const key = suggestedMediaKey(items);
      if (key === suggestionsWritten.current) return;
      suggestionsWritten.current = key;
      native.setMediaSuggestions?.(items).catch(() => { suggestionsWritten.current = null; });
    }, writeDelayMs);
    return () => clearTimeout(timer);
  }, [cache, downloads, home, mediaSuggestions, native, serverUrl, signedIn, state.status]);

  // The downloads Live Activity, from the manager's counts.
  // Starts `undefined` so cold launch still sends `null` once to dismiss any activity left behind.
  const activity = useRef<DownloadActivity | undefined>(undefined);
  useEffect(() => {
    if (!native.hasWidgets || state.status === 'restoring') return;
    const send = (next: DownloadActivity) => {
      const previous = activity.current;
      if (previous !== undefined && JSON.stringify(next?.state ?? null) === JSON.stringify(previous?.state ?? null)) return;
      activity.current = next;
      native.setDownloadActivity(next?.state ?? null).catch(() => undefined);
    };
    if (!downloads) return send(null);
    const update = () => send(nextDownloadActivity(activity.current ?? null, downloads.summary().collections.map(row => ({
      id: row.id, title: row.title, download: downloads.collection(row.id),
    }))));
    update();
    return downloads.subscribe(update);
  }, [downloads, native, state.status]);

  // Links from the widgets and the Live Activity, followed once the app is signed in and its
  // screens are up: a tile's page in the Home tab, Downloads, or Now Playing.
  const navigationReady = Boolean(useRootNavigationState()?.key);
  const pendingLink = useRef<{ link: WidgetLink; expiresAt?: number } | null>(null);
  const linkTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const followLink = useRef(() => undefined as void);
  followLink.current = () => {
    const pending = pendingLink.current;
    if (!pending || !navigationReady || state.status === 'restoring') return;
    if (state.status !== 'signedIn') {
      clearTimeout(linkTimer.current);
      pendingLink.current = null;
      return;
    }
    const { link } = pending;
    if (link.kind === 'nowPlaying') {
      if (pending.expiresAt !== undefined && Date.now() >= pending.expiresAt) {
        clearTimeout(linkTimer.current);
        pendingLink.current = null;
        return;
      }
      if (!live.current.current) return;
      clearTimeout(linkTimer.current);
      pendingLink.current = null;
      scheduleOnUI(() => {
        'worklet';
        if (!motion.active.value) present(motion, null);
        settle(motion, true);
      });
      return;
    }
    clearTimeout(linkTimer.current);
    pendingLink.current = null;
    // Now Playing would cover the page.
    close();
    router.push(link.kind === 'downloads' ? '/downloads' : pageHref('home', link.page, link.id));
  };
  useEffect(() => followLink.current(), [navigationReady, state.status, current]);
  useEffect(() => {
    const take = (url: string | null) => {
      const link = url ? widgetLink(url) : null;
      if (!link) return;
      clearTimeout(linkTimer.current);
      if (link.kind === 'nowPlaying') {
        pendingLink.current = { link, expiresAt: Date.now() + nowPlayingLinkWaitMs };
        linkTimer.current = setTimeout(() => {
          if (pendingLink.current?.link === link) pendingLink.current = null;
        }, nowPlayingLinkWaitMs);
      } else {
        pendingLink.current = { link };
      }
      followLink.current();
    };
    void Linking.getInitialURL().then(take);
    const subscription = Linking.addEventListener('url', ({ url }) => take(url));
    return () => {
      clearTimeout(linkTimer.current);
      subscription.remove();
    };
  }, []);

  return null;
}

type Live = {
  api: IntentDeps['api'];
  serverUrl: string;
  offline: boolean;
  viewer: IntentDeps['viewer'];
  canPlay: IntentDeps['canPlay'];
  playing: boolean;
  tracks: ReturnType<typeof useTrackStore>;
  actions: PlaybackActions;
};

function intentDeps({ api, serverUrl, offline, viewer, canPlay, playing, tracks, actions }: Live): IntentDeps {
  return {
    api, serverUrl, offline, viewer, canPlay, playing,
    prime: list => tracks.prime(list),
    actions,
  };
}

/** What Siri says when a request fails. */
function refusal(error: unknown): string {
  if (error instanceof IntentRefusal) return error.message;
  if (error instanceof ApiError) {
    if (error.status === 0) return intentText.offline;
    if (error.status === 404 || error.status === 410) return intentText.notFound;
  }
  return intentText.unknown;
}
