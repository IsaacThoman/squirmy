import { ApiError } from '@squirmy/client-core';
import type { AuthResponse, TvPairing } from '@squirmy/contracts';
import { useEffect, useEffectEvent, useState } from 'react';
import { useAccount } from '../account/AccountProvider';
import { clientDevice } from '../account/storage';

type Pairing = { code?: TvPairing; error?: string; finishing?: boolean };

export function usePairing(attempt: number) {
  const { api, acceptTvSession } = useAccount();
  const accept = useEffectEvent((source: typeof api, session: AuthResponse, signal: AbortSignal) => {
    if (source === api) return acceptTvSession(session, signal);
  });
  const [pairing, setPairing] = useState<Pairing>({});
  useEffect(() => {
    if (!api) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    let code: TvPairing;
    let interval: number;
    let deadline: number;

    function failed(error: unknown) {
      if (signal.aborted) return;
      setPairing({ error: error instanceof ApiError && error.status > 0
        ? error.message : 'Couldn’t reach the server. Try again.' });
    }

    function schedule() {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        setPairing({ error: 'This code has expired. Request a new one to try again.' });
        return;
      }
      timer = setTimeout(() => {
        if (Date.now() >= deadline) {
          setPairing({ error: 'This code has expired. Request a new one to try again.' });
        } else {
          void poll();
        }
      }, Math.max(0, Math.min(interval * 1000, remaining)));
    }

    async function poll() {
      let response;
      try {
        response = await api!.auth.pollTvPairing({ deviceCode: code.deviceCode }, { signal });
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof ApiError && (error.status === 0 || error.status === 429 || error.status >= 500)) {
          interval = error.status === 429 ? 60 : Math.min(60, Math.max(1, interval) * 2);
          schedule();
          return;
        }
        failed(error);
        return;
      }
      if (signal.aborted) return;
      if (response.status === 'approved') {
        setPairing({ finishing: true });
        try {
          await accept(api, response.session, signal);
        } catch (error) {
          failed(error);
        }
        return;
      }
      interval = Math.max(1, response.intervalSeconds || interval || 5);
      schedule();
    }

    setPairing({});
    void (async () => {
      const device = await clientDevice();
      if (signal.aborted) return;
      code = await api.auth.startTvPairing({ device: { ...device, kind: 'tv' } }, { signal });
      if (signal.aborted) return;
      interval = Math.max(1, code.intervalSeconds || 5);
      deadline = Date.now() + code.expiresInSeconds * 1000;
      setPairing({ code });
      schedule();
    })().catch(failed);

    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [api, attempt]);
  return pairing;
}
