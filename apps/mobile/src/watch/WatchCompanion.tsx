import { artworkUrl, followsJam, streamUrl, type SessionClientSnapshot, type TrackStore } from '@squirmy/client-core';
import { queryKeys, type TrackSummary } from '@squirmy/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { uuid } from 'expo';
import { Directory, DownloadTask, File, Paths } from 'expo-file-system';
import { getNetworkStateAsync, NetworkStateType } from 'expo-network';
import { useCallback, useEffect, useMemo, useRef, useState, type PropsWithChildren } from 'react';
import { Platform } from 'react-native';
import WatchConnectivity, { type WatchContext, type WatchStatus } from '../../modules/watch-connectivity';
import { useAccount, useAccountKey, useServerUrl, useSignedInApi } from '../account/AccountProvider';
import { useTrackStore } from '../data/library';
import { useUserSettings } from '../data/queries';
import { useRealtime } from '../data/realtime';
import { useViewer } from '../downloads/DownloadsProvider';
import { extensionFor, sizeMatches } from '../downloads/model';
import { useAppActive, usePlaybackState, useSessionRuntime } from '../playback';
import { playbackStatus } from '../player/usePlaybackStatus';
import { canDownloadToWatch, watchTracksToSend } from './downloads';
import { WatchDownloadsContext, WatchStatusContext, type WatchDownload, type WatchDownloadStatus } from './downloadsContext';

type Native = NonNullable<typeof WatchConnectivity>;
/** Apple Watch follows this iPhone's own session, including when it plays separately. */
export function WatchCompanion({ children }: PropsWithChildren) {
  if (!WatchConnectivity || Platform.OS !== 'ios' || Platform.isPad || Platform.isTV) return children;
  return <Companion native={WatchConnectivity}>{children}</Companion>;
}

type Preparation = { accountId: string; state: 'preparing' | 'failed' };
type Pending = { task?: DownloadTask; allowsCellularAccess?: boolean };
const trackBatchSize = 500;

function nowPlayingForWatch(
  { session, queue }: Pick<SessionClientSnapshot, 'session' | 'queue'>,
  track: TrackSummary | undefined,
  deviceName: string | undefined,
  serverUrl: string,
): WatchContext['nowPlaying'] {
  if (!session.current || !track) return;
  const present = (entry: { state: string; blocked?: boolean }) => entry.state !== 'failed' && !entry.blocked;
  const canSkipBack = session.current.state !== 'preparing' || queue.playedInCycle.some(present);
  const canSkipForward = queue.manual.some(present) || queue.queue.some(present)
    || (session.repeat === 'all' && (queue.playedInCycle.some(present)
      || (!session.fromManual && present(session.current))))
    || (session.autoplay && queue.autoplayQueue.some(present));
  const artwork = artworkUrl(serverUrl, track.album?.artwork, 300);
  const durationMs = session.current.durationMs || track.durationMs;
  const canTogglePlay = !followsJam(session);
  return {
    title: track.title,
    artist: track.artistCredit,
    ...(artwork?.startsWith('https://') ? { artworkURL: artwork } : {}),
    isPlaying: session.playing,
    rate: session.stalled ? 0 : session.rate,
    positionMs: session.positionMs,
    updatedAtMs: session.anchorAt,
    ...(durationMs > 0 ? { durationMs } : {}),
    deviceName,
    canTogglePlay,
    canSkipBack: canTogglePlay && canSkipBack,
    canSkipForward: canTogglePlay && canSkipForward,
  };
}

/** Use the same track cache as the iPhone player when a watch lookup arrives before the next render. */
function waitForTrack(tracks: TrackStore, id: string, albumId: string | null, timeoutMs: number): Promise<TrackSummary | undefined> {
  const cached = tracks.get(id, albumId);
  if (cached || timeoutMs <= 0) return Promise.resolve(cached);
  return new Promise(resolve => {
    const finish = (track?: TrackSummary) => {
      clearTimeout(timer);
      unsubscribe();
      resolve(track);
    };
    const unsubscribe = tracks.subscribe(() => {
      const track = tracks.peek(id, albumId);
      if (track) finish(track);
    });
    const timer = setTimeout(() => finish(), timeoutMs);
  });
}

function Companion({ native, children }: PropsWithChildren<{ native: Native }>) {
  const { state, accounts } = useAccount();
  const accountKey = useAccountKey();
  // The saved account's opaque id is stable across sign-out and carries no server address.
  const accountId = accounts.find(account => account.key === accountKey)?.id ?? null;
  const api = useSignedInApi();
  const serverUrl = useServerUrl();
  const viewer = useViewer();
  const wifiOnly = useUserSettings().data?.downloadOnWifiOnly ?? true;
  const { holdOpen, offline, onChanges, socket } = useRealtime();
  const queryClient = useQueryClient();
  const active = useAppActive();
  const { session, actions, track, queue, output, thisDeviceId } = usePlaybackState();
  const tracks = useTrackStore();
  const sessionRuntime = useSessionRuntime();
  const runtime = sessionRuntime?.account === accountKey ? sessionRuntime : null;
  const [status, setStatus] = useState<WatchStatus | null>(null);
  const [preparing, setPreparing] = useState<ReadonlyMap<string, Preparation>>(() => new Map());
  const [trackBlocks, setTrackBlocks] = useState<{ accountId: string; ids: string[] } | null>(null);
  const [blockRevision, setBlockRevision] = useState(0);
  const pending = useRef<Pending | null>(null);
  const jobs = useRef(Promise.resolve());

  useEffect(() => {
    let active = true;
    const subscription = native.addListener('onStatus', setStatus);
    void native.getStatus().then(next => { if (active) setStatus(next); }, () => undefined);
    return () => {
      active = false;
      subscription.remove();
    };
  }, [native]);

  const currentTransfers = useMemo(() => status?.transfers.filter(transfer => transfer.accountId === accountId) ?? [],
    [accountId, status]);
  const transferKey = [...new Set(currentTransfers.map(transfer => transfer.id))].sort().join(',');
  // Revalidate policy for files the Watch knows about. Only changed block flags prompt a query
  // while connected. Reopening the app also checks blocks changed elsewhere while suspended.
  useEffect(() => {
    if (!socket || !accountId || !status?.isWatchAppInstalled) return;
    const catchUp = () => {
      setBlockRevision(revision => revision + 1);
      // The phone might have missed changes while it was suspended, even if it never went offline.
      void queryClient.refetchQueries({ queryKey: queryKeys.me(), type: 'active' }, { cancelRefetch: false });
    };
    socket.on('connect', catchUp);
    return () => { socket.off('connect', catchUp); };
  }, [accountId, queryClient, socket, status?.isWatchAppInstalled]);

  useEffect(() => onChanges(plan => {
    if (plan.fields.some(change => change.entity === 'track' && change.fields.blocked !== undefined)) {
      setBlockRevision(revision => revision + 1);
    }
  }), [onChanges]);
  useEffect(() => {
    if (!accountId || !api || offline || !transferKey) return;
    let current = true;
    const ids = transferKey.split(',');
    const refresh = async () => {
      const blocked: string[] = [];
      for (let start = 0; current && start < ids.length; start += trackBatchSize) {
        const result = await api.catalog.trackSummaries({ tracks: ids.slice(start, start + trackBatchSize).map(id => ({ id })) });
        result.tracks.forEach((summary, index) => {
          if (summary.blocked) blocked.push(result.requestedIds[index] ?? summary.id);
        });
      }
      if (current) setTrackBlocks({ accountId, ids: blocked });
    };
    // A collection's files enter the transfer list one by one.
    const timer = setTimeout(() => void refresh().catch(() => undefined), 350);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [accountId, active, api, blockRevision, offline, transferKey]);

  const restoring = state.status === 'restoring';
  const policy: WatchContext = {
    schema: 1,
    ...(restoring ? {} : { knownAccountIds: accounts.map(account => account.id).sort() }),
    ...(accountId ? {
      accountId,
      ...(viewer ? { allowsExplicit: viewer.allowsExplicit, blockedArtistIds: Array.from(viewer.blockedArtistIds ?? []) } : {}),
      ...(trackBlocks?.accountId === accountId ? { blockedTrackIds: trackBlocks.ids } : {}),
    } : {}),
  };
  const current = { accountId, api, actions, offline, viewer, serverUrl, wifiOnly, runtime, status, policy, restoring, output, thisDeviceId, tracks };
  const live = useRef(current);
  live.current = current;
  const nowPlaying = runtime ? nowPlayingForWatch({ session, queue }, track, output.name, serverUrl) : undefined;
  const snapshotKey = JSON.stringify({ ...policy, nowPlaying });
  useEffect(() => {
    // During an account switch, the new context replaces the old one after restoration.
    let current = true;
    if (restoring || !accountId || !runtime) native.setListening(false);
    if (restoring) return;
    const next = JSON.parse(snapshotKey) as WatchContext;
    if (next.nowPlaying) {
      next.nowPlaying.positionMs = runtime?.positionMs() ?? next.nowPlaying.positionMs;
      next.nowPlaying.updatedAtMs = Date.now();
    }
    void native.setContext(next).then(() => {
      if (current && runtime && live.current.runtime === runtime && live.current.accountId === next.accountId) {
        native.setListening(true);
      }
    }, () => undefined);
    return () => { current = false; };
  }, [accountId, native, restoring, runtime, snapshotKey]);

  useEffect(() => {
    const subscription = native.addListener('onCommand', command => {
      const release = holdOpen();
      const timeLeft = () => command.expiresAtMs - Date.now();
      const respond = async () => {
        // The phone normally parks its socket in the background unless it's playing. Holding it
        // open lets remote commands go through the same SessionClient when another device plays.
        const before = live.current;
        if (timeLeft() <= 0 || before.restoring || !before.runtime) return false;
        if (command.action !== 'refresh' && before.accountId !== command.accountId) return false;
        const { connection, isActiveDevice } = before.runtime.snapshot();
        const localOffline = isActiveDevice && before.offline && connection !== 'online';
        if (connection !== 'online' && !localOffline
            && !await before.runtime.settled('connection', Math.min(timeLeft(), 2400))) return false;
        const latest = live.current;
        if (timeLeft() <= 0 || latest.restoring || latest.accountId !== before.accountId || latest.runtime !== before.runtime) return false;
        if (command.action !== 'refresh') {
          if (followsJam(latest.runtime.snapshot().session)) return false;
          if (localOffline && latest.runtime.snapshot().connection !== 'online') return Boolean(latest.actions[command.action]());
          return latest.runtime.dispatchConfirmed({ type: command.action }, Math.min(timeLeft(), 2400));
        }

        const runtime = latest.runtime;
        const entry = runtime.snapshot().session.current;
        const track = entry ? await waitForTrack(latest.tracks, entry.trackId, entry.albumId, Math.min(timeLeft(), 900)) : undefined;
        const published = live.current;
        const snapshot = runtime.snapshot();
        if (timeLeft() <= 0 || published.restoring || published.runtime !== runtime || published.accountId !== latest.accountId
          || snapshot.session.current?.id !== entry?.id || (entry && !track)) return false;
        const active = snapshot.session.activeDeviceId;
        const deviceName = active === published.output.id ? published.output.name
          : active === null ? undefined
          : active === published.thisDeviceId ? 'This iPhone'
          : snapshot.devices.find(device => device.id === active)?.name ?? snapshot.away?.device?.name ?? 'Another device';
        const nowPlaying = nowPlayingForWatch(snapshot, track, deviceName, published.serverUrl);
        if (nowPlaying) {
          nowPlaying.positionMs = runtime.positionMs();
          nowPlaying.updatedAtMs = Date.now();
        }
        await native.setContext({ ...published.policy, nowPlaying });
        return true;
      };
      void respond().then(ok => native.respond(command.requestId, ok), () => native.respond(command.requestId, false))
        .finally(release);
    });
    return () => {
      native.setListening(false);
      subscription.remove();
    };
  }, [holdOpen, native]);

  useEffect(() => {
    if (!accountId) return;
    return () => {
      pending.current?.task?.cancel();
    };
  }, [accountId]);

  useEffect(() => {
    if (wifiOnly && pending.current?.allowsCellularAccess) pending.current.task?.cancel();
  }, [wifiOnly]);

  const send = useCallback<WatchDownload>((tracks, title, scope = 'song') => {
    const initial = live.current;
    if (!initial.accountId || !initial.api || initial.offline || !initial.status?.isWatchAppInstalled) return;
    const accountId = initial.accountId;
    const report = (message: string) => {
      if (live.current.accountId === accountId) playbackStatus.report({ message, detail: title });
    };
    jobs.current = jobs.current.then(async () => {
      const belongs = () => live.current.accountId === accountId;
      if (!belongs()) return;
      const latest = await native.getStatus();
      if (!belongs()) return;
      if (!latest.isWatchAppInstalled) {
        report('Install Squirmy on your Apple Watch to download');
        return;
      }
      const activeTracks = watchTracksToSend(tracks, latest.transfers, accountId, scope, live.current.viewer);
      if (!activeTracks.length) {
        report('No new songs to send to Apple Watch');
        return;
      }
      const update = (id: string, state: Preparation['state'] | null) => setPreparing(current => {
        const key = `${accountId}:${id}`;
        const next = new Map(current);
        if (state) next.set(key, { accountId, state });
        else next.delete(key);
        return next;
      });
      report('Preparing for Apple Watch');
      for (const track of activeTracks) update(track.id, 'preparing');
      let failures = 0;
      let needsWifi = false;
      for (const track of activeTracks) {
        if (!belongs()) {
          update(track.id, null);
          continue;
        }
        const prepare: Pending = {};
        pending.current = prepare;
        let file: File | undefined;
        let state: Preparation['state'] | null = null;
        try {
          if (live.current.wifiOnly && !needsWifi) {
            const network = await getNetworkStateAsync().catch(() => null);
            needsWifi = network?.type !== NetworkStateType.WIFI && network?.type !== NetworkStateType.ETHERNET;
          }
          if (!belongs()) continue;
          if (live.current.wifiOnly && needsWifi) {
            state = 'failed';
            continue;
          }
          const client = live.current.api;
          if (!client || !canDownloadToWatch(track, live.current.viewer)) throw new Error('Track unavailable');
          const descriptor = await client.streaming.playback(track.id, {
            albumId: track.album?.id, quality: 'high', codecs: 'aac', download: true, intent: 'download',
          });
          if (!belongs()) continue;
          const filenameExtension = extensionFor(descriptor);
          const stage = new Directory(Paths.cache, 'watch-preparations');
          stage.create({ idempotent: true, intermediates: true });
          file = new File(stage, `${uuid.v4()}.${filenameExtension}`);
          prepare.allowsCellularAccess = !live.current.wifiOnly;
          const task = new DownloadTask(streamUrl(live.current.serverUrl, descriptor), file, {
            sessionType: 'background', deferBackgroundSessionCompletion: true,
            allowsCellularAccess: prepare.allowsCellularAccess,
          });
          prepare.task = task;
          const completed = await task.downloadAsync();
          const byteCount = Number(completed?.size ?? 0);
          if (!completed || !sizeMatches(byteCount, [descriptor.bytes])) throw new Error('Incomplete download');
          if (!belongs()) continue;
          await native.enqueueFile(file.uri, {
            accountId, id: track.id, title: track.title, artist: track.artistCredit,
            ...(track.album ? { album: track.album.title } : {}),
            durationMs: descriptor.durationMs || track.durationMs,
            filenameExtension, byteCount, artistIds: track.artists.map(artist => artist.id), explicit: track.explicit === true,
          });
        } catch {
          if (belongs()) {
            failures++;
            state = 'failed';
          }
        } finally {
          pending.current = null;
          if (file?.exists) {
            try { file.delete(); } catch { /* Cache files can be reclaimed by iOS. */ }
          }
          void prepare.task?.acknowledgeBackgroundCompletionAsync().catch(() => undefined);
          update(track.id, state);
        }
      }
      report(needsWifi ? 'Connect to Wi-Fi to download to Apple Watch'
        : failures ? 'Some Apple Watch downloads couldn’t be queued' : 'Queued for Apple Watch');
    }).catch(() => report('Couldn’t download to Apple Watch'));
  }, [native]);

  const watchStatus = useMemo<WatchDownloadStatus | null>(() => {
    if (!status) return null;
    const accountPreparations = Array.from(preparing.values()).filter(download => download.accountId === accountId);
    return {
      ...status,
      transfers: currentTransfers.filter(transfer => transfer.state !== 'failed' || !preparing.has(`${accountId}:${transfer.id}`)),
      preparing: accountPreparations.filter(download => download.state === 'preparing').length,
      preparationFailed: accountPreparations.filter(download => download.state === 'failed').length,
    };
  }, [accountId, currentTransfers, preparing, status]);

  return <WatchDownloadsContext.Provider value={status?.isWatchAppInstalled && !offline && accountId ? send : null}>
    <WatchStatusContext.Provider value={watchStatus}>{children}</WatchStatusContext.Provider>
  </WatchDownloadsContext.Provider>;
}
