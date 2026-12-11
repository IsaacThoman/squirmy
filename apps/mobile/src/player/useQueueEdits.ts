import { useMemo } from 'react';
import { useAccount } from '../account/AccountProvider';
import { useJam } from '../playback';
import { queueEdits, type QueueEdits } from './queueList';

/** What the listener may change of the queue now (`queueEdits`): all of it, but in someone else's jam. */
export function useQueueEdits(): QueueEdits {
  const jam = useJam();
  const { state } = useAccount();
  const userId = state.status === 'signedIn' ? state.user?.id ?? null : null;
  return useMemo(() => queueEdits(jam, userId), [jam, userId]);
}
