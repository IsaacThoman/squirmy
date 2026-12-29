import type { EngineStatus, PlayerEngine, SessionClientSnapshot } from '@squirmy/client-core';
import NowPlaying, { type NowPlayingItem } from '../../../modules/now-playing';
import { noFavorite, sameFavorite, type FavoriteState } from './favorite';
import { NativeEngine } from './NativeEngine';

export type { NowPlayingItem };

type PlaybackSnapshot = Pick<SessionClientSnapshot, 'isActiveDevice' | 'session' | 'queue'>;

function localEntry({ isActiveDevice, session: { current } }: PlaybackSnapshot) {
  return isActiveDevice && current && !current.blocked && current.state !== 'failed' ? current : null;
}

/**
 * What the lock screen and Control Center buttons ask for. The caller maps each one to a
 * session command; nothing here touches the engine.
 */
export type RemoteControls = {
  /** An inactive Connect receiver may already have a muted engine prepared for handoff. */
  snapshot?: () => PlaybackSnapshot;
  carPlayConnected?: () => boolean;
  onHide?: () => void;
  onShuffle?: (value: boolean) => void;
  onRepeat?: (value: 'off' | 'one' | 'all') => void;
  onPlay: () => void;
  onPause: () => void;
  onNext: () => void;
  onPrevious: () => void;
  onSeek: (positionMs: number) => void;
  /**
   * The star (Apple Music's favorite), which is the heart. `favoriteFor` says how it shows
   * for an entry; a tap asks `onFavorite` for the other way, saved or not.
   */
  favoriteFor?: (entryId: string) => FavoriteState;
  onFavorite?: (entryId: string, saved: boolean) => void;
};

/**
 * Mirrors `engine` on the lock screen: the loaded entry's metadata from `itemFor`, and its
 * elapsed time and play state from every status. Returns `refresh`, for when an entry's
 * metadata arrives later, `refreshFavorite`, for when its heart changes, `hold`, which shows
 * an entry that is not loaded yet (the server is fetching it) as buffering at its start, and
 * `disconnect`, which clears the lock screen. Android's MediaSession reads the player clock.
 */
export function connectNowPlaying(
  engine: PlayerEngine,
  itemFor: (entryId: string) => NowPlayingItem | null,
  controls: RemoteControls,
): {
  readonly waitingForItem: boolean;
  refresh: () => void;
  refreshFavorite: () => void;
  hold: (entryId: string | null) => void;
  disconnect: () => void;
} {
  const native = NowPlaying;
  const nativeEngine = engine instanceof NativeEngine ? engine : undefined;
  const mediaSession = nativeEngine?.androidNowPlaying;
  const remoteSource = mediaSession ?? native;
  if (!remoteSource) return { waitingForItem: false, refresh: () => undefined, refreshFavorite: () => undefined, hold: () => undefined, disconnect: () => undefined };
  let shown: string | null = null;
  let shownVersion: number | undefined;
  let held: string | null = null;
  let queueKey = '';
  let waiting: string | null = null;
  const syncQueue = () => {
    if (!shown || mediaSession || !native) return;
    const snapshot = controls.snapshot?.();
    if (!snapshot || snapshot.session.current?.id !== shown) return;
    const { session, queue } = snapshot;
    const index = controls.carPlayConnected?.() ? queue.playedInCycle.length : null;
    const count = index === null ? null
      : index + 1 + queue.manual.length + queue.queue.length + (session.autoplay ? queue.autoplayQueue.length : 0);
    const key = `${shown}:${index}:${count}:${session.shuffle}:${session.repeat}`;
    if (queueKey === key) return;
    queueKey = key;
    void native.setQueue(index, count, session.shuffle, session.repeat);
  };
  // What the star shows, so a heart change sends only what changed.
  let favorite = noFavorite;

  const showFavorite = () => {
    const next = shown && controls.favoriteFor ? controls.favoriteFor(shown) : noFavorite;
    if (sameFavorite(next, favorite)) return;
    favorite = next;
    if (mediaSession && shown) void mediaSession.setNowPlayingFavorite(shown, next.available, next.active, next.label);
    else void native?.setFavorite(next.available, next.active, next.label);
  };
  const hide = () => {
    if (shown) {
      if (mediaSession) void mediaSession.clearNowPlaying();
      else void native?.clear();
    }
    if (shown || waiting) controls.onHide?.();
    shown = null;
    waiting = null;
    queueKey = '';
    shownVersion = undefined;
    // Clearing hides the star too.
    favorite = noFavorite;
  };

  const show = (engineStatus: EngineStatus, force = false) => {
    const snapshot = controls.snapshot?.();
    const current = snapshot && localEntry(snapshot);
    if (snapshot && !current) return hide();
    // Media3 ignores the held song's metadata until the old item has been unloaded.
    const loading = held && (!engineStatus.entryId || (!mediaSession && current && current.id !== engineStatus.entryId));
    const status: EngineStatus = loading ? { entryId: held, state: 'loading', positionMs: 0 } : engineStatus;
    if (!status.entryId || (current && current.id !== status.entryId)) return hide();
    // Silence has no loaded Media3 item. Each replacement needs its own metadata and heart.
    const version = mediaSession && !loading ? nativeEngine?.androidMediaItemVersion : undefined;
    const changed = status.entryId !== shown || version !== shownVersion;
    if (force || changed) {
      const item = itemFor(status.entryId);
      if (!item) {
        if (shown && shown !== status.entryId) hide();
        waiting = status.entryId;
        return;
      }
      waiting = null;
      if (mediaSession) {
        if (changed) favorite = noFavorite;
        void mediaSession.setNowPlayingItem(status.entryId, item);
      } else void native?.setItem({ ...item, entryId: status.entryId });
      shown = status.entryId;
      shownVersion = version;
      showFavorite();
      syncQueue();
    }
    // While buffering the clock stands still, so the lock screen should not run ahead.
    if (!mediaSession) void native?.setPlayback(status.state === 'playing', status.positionMs, status.rate);
  };

  const commands = remoteSource.addListener('onRemoteCommand', remote => {
    if (remote.command === 'play') return controls.onPlay();
    const snapshot = controls.snapshot?.();
    if (snapshot && !snapshot.isActiveDevice) return;
    switch (remote.command) {
      case 'pause': return controls.onPause();
      case 'togglePlayPause': {
        // A restored paused song also loads. Only a request to play makes a load pausable.
        if (snapshot) return snapshot.session.playing ? controls.onPause() : controls.onPlay();
        const { state } = engine.getStatus();
        const playing = held !== null || state === 'playing' || state === 'buffering'
          || (state === 'loading' && engine instanceof NativeEngine && engine.isTryingToPlay());
        return playing ? controls.onPause() : controls.onPlay();
      }
      case 'shuffle': return controls.onShuffle?.(remote.value);
      case 'repeat': return controls.onRepeat?.(remote.value);
      case 'next': return controls.onNext();
      case 'previous': return controls.onPrevious();
      case 'seek': return controls.onSeek(remote.positionMs);
      case 'favorite': {
        // Read again rather than trusting the star: a heart may have changed since it was drawn.
        const now = shown && controls.favoriteFor?.(shown);
        if (shown && now && now.available) controls.onFavorite?.(shown, !now.active);
        return;
      }
    }
  });
  const unsubscribe = engine.subscribe(event => {
    if (event.type === 'status') show(event.status);
  });
  show(engine.getStatus());

  return {
    get waitingForItem() { return waiting !== null; },
    refresh: () => show(engine.getStatus(), true),
    refreshFavorite: showFavorite,
    hold: entryId => {
      const snapshot = controls.snapshot?.();
      // Ownership can change with no new engine event (already prepared or paused).
      const expected = snapshot ? localEntry(snapshot)?.id ?? null : null;
      if (entryId !== held || (snapshot && expected !== (shown ?? waiting))) {
        held = entryId;
        show(engine.getStatus());
      }
      syncQueue();
    },
    disconnect: () => {
      commands.remove();
      unsubscribe();
      hide();
      held = null;
    },
  };
}
