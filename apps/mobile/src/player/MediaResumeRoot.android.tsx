import { QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useRef, useState, useSyncExternalStore, type PropsWithChildren } from 'react';
import NativeAudio from '../../modules/audio-engine';
import { AccountProvider, createQueryClient, useAccountKey } from '../account/AccountProvider';
import { LibraryProvider } from '../data/library';
import { RealtimeProvider, useRealtime } from '../data/realtime';
import { DownloadsProvider } from '../downloads/DownloadsProvider';
import { LibraryStoreProvider } from '../library-store/LibraryStoreProvider';
import { useLibraryStore } from '../library-store/hooks';
import { PlaybackProvider, usePlaybackActions, useSessionRuntime, useSessionSelection } from '../playback';
import { StreamingCacheProvider } from '../streamingCache/StreamingCacheProvider';

type ResumeRequest = { account: string; entryId: string; requestId?: string };

// React Native suspends JS timers without a foreground Activity or a running headless task.
// This task lasts as long as the playback surface, including reconnects between songs.
let surfaceLifetime: Promise<void> | undefined;
export const keepResumeRuntime = () => surfaceLifetime ?? Promise.resolve();

/** Mounted without an Activity only when the user presses Play on Android's cold resumption card. */
export default function MediaResumeRoot(request: ResumeRequest) {
  const [client] = useState(createQueryClient);
  useEffect(() => {
    let release!: () => void;
    const lifetime = new Promise<void>(resolve => { release = resolve; });
    surfaceLifetime = lifetime;
    NativeAudio?.startMediaResumeTask?.();
    return () => {
      release();
      if (surfaceLifetime === lifetime) surfaceLifetime = undefined;
    };
  }, []);
  return <QueryClientProvider client={client}><AccountProvider><RealtimeProvider><LibraryStoreProvider>
    <LibraryProvider><DownloadsProvider><StreamingCacheProvider>
      <BackgroundPlayback {...request} />
    </StreamingCacheProvider></DownloadsProvider></LibraryProvider>
  </LibraryStoreProvider></RealtimeProvider></AccountProvider></QueryClientProvider>;
}

const noStore = () => () => {};

function BackgroundPlayback(request: ResumeRequest) {
  // Restoring a paused session can open a file before Play. Its saved metadata can predate
  // a block in the library, so wait for the device read, never for a network sync.
  const store = useLibraryStore();
  const ready = useSyncExternalStore(store?.subscribe ?? noStore, () => !store || store.index.loaded);
  return ready ? <PlaybackProvider><Resume {...request} /></PlaybackProvider> : null;
}

/** Mount the foreground playback client after the background one releases the shared engine. */
export function ActivityResume({ children }: PropsWithChildren) {
  const [request, setRequest] = useState<ResumeRequest | null>(null);
  const [waiting, setWaiting] = useState(() => !!surfaceLifetime);
  useEffect(() => {
    const pending = NativeAudio?.takeActivityResume?.();
    if (pending) setRequest(pending);
    // ReactSurface.stop() schedules a JS unmount. Its PlaybackProvider still has to
    // detach the session and stop the engine, even if the user already paused.
    if (surfaceLifetime) void surfaceLifetime.then(() => setWaiting(false));
    else setWaiting(false);
  }, []);
  if (waiting) return null;
  return <PlaybackProvider>{request && <Resume {...request} />}{children}</PlaybackProvider>;
}

function Resume(request: ResumeRequest) {
  const account = useAccountKey();
  const runtime = useSessionRuntime();
  const id = useSessionSelection(({ session, isActiveDevice }) =>
    !session.activeDeviceId || isActiveDevice ? session.current?.id : undefined, Object.is);
  const { holdOpen, offline } = useRealtime();
  const connected = useSessionSelection(snapshot => snapshot.connection === 'online', Object.is);
  const { resumeHere } = usePlaybackActions();
  const handled = useRef(false);
  const [waiting, setWaiting] = useState(true);
  useEffect(() => {
    if (!waiting) return;
    const release = holdOpen();
    const timeout = setTimeout(() => {
      if (!handled.current) {
        handled.current = true;
        if (request.requestId) NativeAudio?.clearPendingMediaResume?.(request.requestId);
      }
      setWaiting(false);
    }, 15000);
    return () => { clearTimeout(timeout); release(); };
  }, [waiting, holdOpen, request.requestId]);
  useEffect(() => {
    if (!waiting || handled.current) return;
    if (account !== null && account !== request.account) {
      handled.current = true;
      if (request.requestId) NativeAudio?.clearPendingMediaResume?.(request.requestId);
      setWaiting(false);
      return;
    }
    if (!runtime || (!offline && !connected) || account !== request.account) return;
    handled.current = true;
    if (id === request.entryId && resumeHere()) {
      if (connected) void runtime.settled('playback', 15_000).then(() => setWaiting(false));
      else setWaiting(false);
    } else {
      if (request.requestId) NativeAudio?.clearPendingMediaResume?.(request.requestId);
      setWaiting(false);
    }
  }, [account, connected, id, offline, request.account, request.entryId, request.requestId, resumeHere, runtime, waiting]);
  return null;
}
