import type { EngineStatus, PlayerEngine } from '@squirmy/client-core';
import NowPlaying, { type NowPlayingItem } from '../../../modules/now-playing';
import { noFavorite, sameFavorite, type FavoriteState } from './favorite';
import { NativeEngine } from './NativeEngine';

export type { NowPlayingItem };

/**
 * What the lock screen and Control Center buttons ask for. The caller maps each one to a
 * session command; nothing here touches the engine.
 */
export type RemoteControls = {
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
): { refresh: () => void; refreshFavorite: () => void; hold: (entryId: string | null) => void; disconnect: () => void } {
  const native = NowPlaying;
  const mediaSession = engine instanceof NativeEngine ? engine.androidNowPlaying : undefined;
  const remoteSource = mediaSession ?? native;
  if (!remoteSource) return { refresh: () => undefined, refreshFavorite: () => undefined, hold: () => undefined, disconnect: () => undefined };
  let shown: string | null = null;
  let shownOnSilence = false;
  let held: string | null = null;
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
    shown = null;
    shownOnSilence = false;
    // Clearing hides the star too.
    favorite = noFavorite;
  };

  const show = (engineStatus: EngineStatus, force = false) => {
    const status: EngineStatus = !engineStatus.entryId && held ? { entryId: held, state: 'loading', positionMs: 0 } : engineStatus;
    if (!status.entryId) return hide();
    // Media3 replaces the silence source on load. Even for the same entry, the new item
    // needs its own metadata and favorite. Apple's lock screen survives that handoff.
    const onSilence = Boolean(mediaSession && !engineStatus.entryId);
    const changed = status.entryId !== shown || onSilence !== shownOnSilence;
    if (force || changed) {
      const item = itemFor(status.entryId);
      if (!item) return;
      if (mediaSession) {
        if (changed) favorite = noFavorite;
        void mediaSession.setNowPlayingItem(status.entryId, item);
      } else void native?.setItem(item);
      shown = status.entryId;
      shownOnSilence = onSilence;
      showFavorite();
    }
    // While buffering the clock stands still, so the lock screen should not run ahead.
    if (!mediaSession) void native?.setPlayback(status.state === 'playing', status.positionMs, status.rate);
  };

  const commands = remoteSource.addListener('onRemoteCommand', remote => {
    switch (remote.command) {
      case 'play': return controls.onPlay();
      case 'pause': return controls.onPause();
      case 'togglePlayPause': {
        const { state } = engine.getStatus();
        return held || state === 'playing' || state === 'buffering' || state === 'loading' ? controls.onPause() : controls.onPlay();
      }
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
    refresh: () => show(engine.getStatus(), true),
    refreshFavorite: showFavorite,
    hold: entryId => {
      if (entryId === held) return;
      held = entryId;
      show(engine.getStatus());
    },
    disconnect: () => {
      commands.remove();
      unsubscribe();
      hide();
      held = null;
    },
  };
}
