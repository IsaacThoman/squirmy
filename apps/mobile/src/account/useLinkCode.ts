import { ApiError, startPlexLink, type PlexServerChoice } from '@squirmy/client-core';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useAccount, type LibraryChoice } from './AccountProvider';
import { signInErrorMessage } from './auth';
import { fetchWithTimeout } from './server';
import { clientDevice } from './storage';

type CodeSession<T> = { code: string; poll: (signal: AbortSignal) => Promise<T | null> };

/** One code per screen. Keep the secret in the session closure and never overlap polls. */
function useLinkCode<T>(start: (() => Promise<CodeSession<T>>) | null, interval: number, server: string, accept: (result: T) => void) {
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const approved = useEffectEvent(accept);
  useEffect(() => {
    if (!start) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    const fail = (reason: unknown) => {
      if (!signal.aborted) setError(reason instanceof ApiError ? reason.message : signInErrorMessage(reason, server));
    };
    void start().then(session => {
      if (signal.aborted) return;
      setCode(session.code);
      const poll = () => {
        void session.poll(signal).then(result => {
          if (signal.aborted) return;
          if (result === null) timer = setTimeout(poll, interval);
          else approved(result);
        }, fail);
      };
      timer = setTimeout(poll, interval);
    }, fail);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [start, interval, server]);
  return { code, error };
}

async function startPlex() {
  const device = await clientDevice();
  return startPlexLink({ deviceId: device.id, fetch: fetchWithTimeout(15000) });
}

export function usePlexLinkCode(onServers: (servers: PlexServerChoice[]) => void, enabled = true) {
  return useLinkCode(enabled ? startPlex : null, 3000, 'Plex', onServers);
}

export function useQuickConnectCode(onChoice: (choice: LibraryChoice) => void) {
  const account = useAccount();
  // Keep the same pairing session through account metadata changes and the pop animation.
  const [quickConnect] = useState(() => account.quickConnect);
  return useLinkCode(quickConnect, 5000, 'Jellyfin', result => {
    if (result.choose) onChoice(result.choose);
  });
}

/** A linked server can have several addresses. Cancel just this connection to try the next. */
export function usePlexConnection(onChoice: (choice: LibraryChoice) => void, onBack: () => void) {
  const { linkPlex } = useAccount();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const connection = useRef<AbortController | null>(null);
  useEffect(() => () => connection.current?.abort(), []);
  const choose = async (server: PlexServerChoice) => {
    if (connection.current) return;
    const controller = new AbortController();
    connection.current = controller;
    const { signal } = controller;
    setBusy(true);
    setError('');
    try {
      const result = await linkPlex(server, signal);
      if (result?.choose && !signal.aborted) onChoice(result.choose);
    } catch (cause) {
      if (!signal.aborted) setError(cause instanceof ApiError ? cause.message : signInErrorMessage(cause, server.name));
    } finally {
      if (connection.current === controller) connection.current = null;
      if (!signal.aborted) setBusy(false);
    }
  };
  const back = () => {
    if (connection.current) {
      connection.current.abort();
      connection.current = null;
      setBusy(false);
    } else onBack();
  };
  return { busy, error, choose, back };
}
