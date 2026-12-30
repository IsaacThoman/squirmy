import { useQueryClient } from '@tanstack/react-query';
import { useLayoutEffect, useMemo, useReducer, useRef } from 'react';
import { useSignedInApi, type Api } from '../account/AccountProvider';
import { useLibraryStore } from '../library-store/hooks';
import { libraryStoreOf } from '../library-store/registry';
import { playbackStatus } from '../player/usePlaybackStatus';
import { beginPendingPlay, createStartGuard } from './pending';

/** A collection request can outlive its account, including requests made outside React Query. */
export function useCollectionStart() {
  const api = useSignedInApi();
  const queryClient = useQueryClient();
  const store = useLibraryStore();
  const [, changed] = useReducer((count: number) => count + 1, 0);
  const session = useMemo(() => ({ api, starts: createStartGuard(changed) }), [api]);
  const current = useRef<typeof session | null>(session);
  useLayoutEffect(() => {
    current.current = session;
    return () => { current.current = null; };
  }, [session]);
  // Scrolling a rail off screen can unmount it while the same account is still listening.
  // Its load may finish only while that exact library remains attached to the query client.
  const active = () => current.current === session ||
    (current.current === null && store !== null && libraryStoreOf(queryClient) === store);
  const run = <T>(
    key: string, load: (api: Api, live: () => boolean) => Promise<T>, ready: (result: T) => void,
    failure: string | (() => void), intent: 'play' | 'enqueue' | 'snapshot' = 'play',
  ) => {
    const { api, starts } = session;
    if (!api || current.current !== session || starts.pending(key)) return;
    const signal = intent === 'play' ? beginPendingPlay(api) : undefined;
    const live = () => !signal?.aborted && active();
    starts.run(key, () => load(api, live).then(
      result => { if (live()) ready(result); },
      () => {
        if (!live()) return;
        if (typeof failure === 'string') playbackStatus.report({ message: failure });
        else failure();
      },
    ), signal);
  };
  return { api, run, pending: session.starts.pending, queryClient, store };
}
