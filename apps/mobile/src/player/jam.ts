import { plural } from '@squirmy/client-core';
import { queryKeys, type JamInfo, type JamRequest } from '@squirmy/contracts';
import { useQuery } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';
import { useEffect, useRef, useState } from 'react';
import { useSignedInApi } from '../account/AccountProvider';
import { announce } from '../inlineFeedback';
import { usePlaybackActions } from '../playback';

export { jamDescription, jamLibraryLabel, jamLibraryNote } from '@squirmy/client-core';

export function guestCount(jam: JamInfo): string {
  return jam.members.length === 1 ? 'Waiting for guests' : plural(jam.members.length - 1, 'guest');
}

/** The host's secret link, kept only while something shows it. A new link comes with a new session id, and so a new query. */
export function useJamLink(id: string) {
  const api = useSignedInApi();
  return useQuery({ queryKey: queryKeys.jamLink(id), queryFn: () => api!.sessions.jamLink(), enabled: Boolean(api), retry: false, gcTime: 0 });
}

export function jamFailure(error: string): string {
  switch (error) {
    case 'offline': return 'Can’t do that while offline.';
    case 'unsupported': return 'Update your Squirmy server to let guests control playback.';
    case 'timeout': return 'The server didn’t answer. Try again.';
    case 'rate_limited': return 'Wait a moment and try again.';
    case 'not_in_jam': return 'That listening session has ended.';
    case 'jam_detached': return 'This device plays separately. Rejoin your other devices first.';
    default: return 'Something went wrong. Try again.';
  }
}

/** Show refusals in the sheet. A late reply must not reopen a dismissed device picker. */
export function useJamRun() {
  const actions = usePlaybackActions();
  const [busy, setBusy] = useState<JamRequest | null>(null);
  const [failure, setFailure] = useState<{ request: JamRequest; message: string } | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const run = async (request: JamRequest, then?: () => void) => {
    if (busy) return;
    if (request.action !== 'setLibraryEdits') void Haptics.selectionAsync();
    setBusy(request);
    setFailure(null);
    const result = await actions.jam(request);
    if (!mounted.current) return;
    setBusy(null);
    if (!result.ok) {
      const message = jamFailure(result.error);
      setFailure({ request, message });
      announce(message);
      return;
    }
    then?.();
  };
  return { busy, failure: failure?.message, failedRequest: failure?.request, run };
}
