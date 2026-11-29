import type { StationSummary } from '@squirmy/contracts';
import { useRef, useState } from 'react';
import { useSignedInApi } from '../account/AccountProvider';
import { useRealtime } from '../data/realtime';
import { useBriefFailures } from '../inlineFeedback';
import { usePlaybackActions } from '../playback';
import { playbackStatus } from '../player/usePlaybackStatus';

export function useStationPlayback() {
  const api = useSignedInApi();
  const { offline } = useRealtime();
  const { playRadio } = usePlaybackActions();
  const busy = useRef(false);
  const [starting, setStarting] = useState<string | null>(null);
  const feedback = useBriefFailures<true>();

  const play = async (station: StationSummary) => {
    if (!api || offline || busy.current) return;
    busy.current = true;
    setStarting(station.id);
    feedback.drop(station.id);
    try {
      playRadio(await api.radio.preset({ ...station.preset, startTrackId: station.startTrackId }));
    } catch {
      feedback.fail(station.id, true);
      playbackStatus.report({ message: `Couldn’t start ${station.title}. Try again.` });
    } finally {
      busy.current = false;
      setStarting(null);
    }
  };

  return { play, starting, offline, failures: feedback.failures };
}

export type StationPlayback = ReturnType<typeof useStationPlayback>;
