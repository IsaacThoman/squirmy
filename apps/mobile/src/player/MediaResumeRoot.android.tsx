import { QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import NativeAudio from '../../modules/audio-engine';
import { AccountProvider, createQueryClient, useAccountKey } from '../account/AccountProvider';
import { LibraryProvider } from '../data/library';
import { RealtimeProvider, useRealtime } from '../data/realtime';
import { DownloadsProvider } from '../downloads/DownloadsProvider';
import { PlaybackProvider, usePlaybackActions, useSessionRuntime, useSessionSelection } from '../playback';
import { StreamingCacheProvider } from '../streamingCache/StreamingCacheProvider';

type ResumeRequest = { account: string; entryId: string };

// React Native suspends JS timers without a foreground Activity or a running headless task.
// This task lasts as long as the playback surface, including reconnects between songs.
let surfaceLifetime: Promise<void> = Promise.resolve();
export const keepResumeRuntime = () => surfaceLifetime;

/** Mounted without an Activity only when the user presses Play on Android's cold resumption card. */
export default function MediaResumeRoot(request: ResumeRequest) {
  const [client] = useState(createQueryClient);
  useEffect(() => {
    let release!: () => void;
    surfaceLifetime = new Promise(resolve => { release = resolve; });
    NativeAudio?.startMediaResumeTask?.();
    return () => { release(); surfaceLifetime = Promise.resolve(); };
  }, []);
  return <QueryClientProvider client={client}><AccountProvider><RealtimeProvider><LibraryProvider>
    <DownloadsProvider><StreamingCacheProvider><PlaybackProvider>
      <Resume {...request} />
    </PlaybackProvider></StreamingCacheProvider></DownloadsProvider>
  </LibraryProvider></RealtimeProvider></AccountProvider></QueryClientProvider>;
}

/** The foreground client takes over a system-initiated Play if the user opens the app during it. */
export function ActivityResume() {
  const [request, setRequest] = useState<ResumeRequest | null>(null);
  useEffect(() => {
    const pending = NativeAudio?.takeActivityResume?.();
    if (pending) setRequest(pending);
  }, []);
  return request && <Resume {...request} />;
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
    const timeout = setTimeout(() => setWaiting(false), 15000);
    return () => { clearTimeout(timeout); release(); };
  }, [waiting, holdOpen]);
  useEffect(() => {
    if (!waiting || handled.current || !runtime || (!offline && !connected) || account !== request.account) return;
    handled.current = true;
    if (id === request.entryId && resumeHere() && connected) {
      void runtime.settled('playback', 15_000).then(() => setWaiting(false));
    } else setWaiting(false);
  }, [account, connected, id, offline, request.account, request.entryId, resumeHere, runtime, waiting]);
  return null;
}
