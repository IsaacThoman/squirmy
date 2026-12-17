import { useContext, useSyncExternalStore } from 'react';
import { formatBytes, plural } from '@squirmy/client-core';
import { tapFeedback } from '../library/shared';
import { StreamingCacheContext } from './context';
import { cacheNote as cacheNoteFor, clearCacheMessage, type CacheDevice } from './model';
import type { CacheSummary } from './manager';
import { deviceNoun } from '../thisDevice';
import { showAlert } from '../dialog';

export { limitOptions } from './model';

const device: CacheDevice = deviceNoun();

export const cacheNote = cacheNoteFor(device);

/** Under an account kept for switching back to, in Settings → Storage. */
export const accountNote = `Kept on this ${device} while you use another account, so switching back finds its downloads and library as they were.`;
export const signedOutNote = `Signed out. Its downloads stay on this ${device} until you sign in again or remove them.`;

const nothing: CacheSummary = { usedBytes: 0, count: 0 };
const noSubscription = () => () => undefined;
const noSummary = () => nothing;

/** Settings → Storage: the streaming cache's size limit, what it holds now, and Clear. */
export function useStorageSection() {
  const { cache, limitBytes, setLimit } = useContext(StreamingCacheContext);
  const summary = useSyncExternalStore(cache?.subscribe ?? noSubscription, cache?.summary ?? noSummary);
  return {
    limitBytes,
    setLimit,
    used: summary.count ? `${plural(summary.count, 'song')} · ${formatBytes(summary.usedBytes)}` : 'Nothing yet',
    shortUsed: summary.count ? formatBytes(summary.usedBytes) : 'Empty',
    empty: !summary.count,
    // One tap would empty what plays offline, so it asks first, as Sign out does.
    clear: () => {
      tapFeedback();
      showAlert('Clear streaming cache?', clearCacheMessage(summary, device), [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Clear Cache', style: 'destructive', onPress: () => cache?.clear() },
      ]);
    },
  };
}
