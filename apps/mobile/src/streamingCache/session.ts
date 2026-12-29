import type { SessionClient } from '@squirmy/client-core';
import type { QueueEntry, SessionQueue, SessionState } from '@squirmy/contracts';
import type { StreamingCache } from './manager';
import { nothingNear, outlookOf, type Outlook } from './model';

type Seen = {
  role: Outlook['role'];
  session: SessionState;
  queue: SessionQueue;
  anchorFinite: boolean;
};

function sameCurrent(a: QueueEntry | null, b: QueueEntry | null): boolean {
  return a === b || (
    a !== null && b !== null
    && a.id === b.id
    && a.trackId === b.trackId
    && a.albumId === b.albumId
    && a.durationMs === b.durationMs
    && a.state === b.state
    && Boolean(a.blocked) === Boolean(b.blocked)
  );
}

function sameSleepTimer(a: SessionState['sleepTimer'], b: SessionState['sleepTimer']): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  return a.kind !== 'time' || (b.kind === 'time' && a.endsAt === b.endsAt && a.durationMs === b.durationMs);
}

function sameOutlookInputs(previous: Seen, next: Seen): boolean {
  if (previous.role !== next.role || previous.anchorFinite !== next.anchorFinite) return false;
  const a = previous.session;
  const b = next.session;
  if (a !== b && (
    a.playing !== b.playing
    || a.shuffle !== b.shuffle
    || a.repeat !== b.repeat
    || a.autoplay !== b.autoplay
    || a.fromManual !== b.fromManual
    || !sameCurrent(a.current, b.current)
    || !sameSleepTimer(a.sleepTimer, b.sleepTimer)
  )) {
    return false;
  }
  const qa = previous.queue;
  const qb = next.queue;
  return qa === qb || (
    qa.manual === qb.manual
    && qa.queue === qb.queue
    && qa.autoplayQueue === qb.autoplayQueue
    && qa.playedInCycle === qb.playedInCycle
    && qa.playOrder === qb.playOrder
  );
}

/**
 * Ties the cache to the playback session until the returned function is called: the cache
 * learns what plays next from every session change, and the client forgets where a track
 * plays from when its file arrives or goes, so the next load (and the preload, when it is
 * that track) uses the file.
 */
export function followSession(cache: StreamingCache, client: SessionClient): () => void {
  let seen: Seen | null = null;
  const look = () => {
    const { session, queue, isActiveDevice } = client.getSnapshot();
    const role: Outlook['role'] = isActiveDevice ? 'active' : session.activeDeviceId === null ? 'idle' : 'remote';
    const next: Seen = { role, session, queue, anchorFinite: Number.isFinite(session.anchorAt) };
    // Unrelated snapshots (volumes, signals, position ticks, devices) cannot change the
    // lookahead; skipping them avoids re-running `outlookOf`'s 5-step queue reductions.
    if (seen && sameOutlookInputs(seen, next)) {
      seen = next;
      return;
    }
    seen = next;
    cache.setOutlook(outlookOf({ ...session, ...queue }, role));
  };
  look();
  const stopLooking = client.subscribe(look);
  const stopForgetting = cache.onFilesChanged(trackId => client.forgetPlayback(trackId));
  return () => {
    stopLooking();
    stopForgetting();
    seen = null;
    cache.setOutlook(nothingNear);
  };
}
