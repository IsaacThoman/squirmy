import { useRouter, useSegments, type Href } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTVEventHandler } from 'react-native';
import { tvMenuModule } from '../../modules/tv-menu';
import { useIsPlaying } from '../playback';
import { IdleTimer, shouldReturn, useIdleReturnSetting, type IdleScene } from './idleReturn';
import { useSidebarChrome } from './Sidebar';

/**
 * Goes back to Now Playing after the time set in Settings without the remote, while music plays,
 * as opening it from the sidebar does (it opens as it was left: lyrics, queue or the cover alone).
 * Any press, swipe or move of focus starts the count again. It waits while something is open
 * over the tabs (a panel, sign-in), on Search (its keyboard), with the sidebar open, and while a
 * context menu is held open. The tab left keeps its pages, so the sidebar leads back to them.
 */
export function IdleReturn() {
  const router = useRouter();
  const segments: readonly string[] = useSegments();
  const playing = useIsPlaying();
  const sidebar = useSidebarChrome();
  const [afterMs] = useIdleReturnSetting();
  // Context and button menus keep the remote to themselves until dismissed; track them natively.
  const [menuHeld, setMenuHeld] = useState(() => tvMenuModule()?.isMenuOpen() ?? false);
  const scene: IdleScene = {
    playing,
    onNowPlaying: segments[0] === '(tabs)' && segments[1] === 'now-playing',
    busy: segments[0] !== '(tabs)' || segments[1] === '(search)' || Boolean(sidebar?.isOpen) || menuHeld,
  };
  const latest = useRef({ scene, afterMs, router });
  latest.current = { scene, afterMs, router };
  const timer = useRef<IdleTimer | null>(null);

  useEffect(() => {
    const idle = new IdleTimer(latest.current.afterMs, () => {
      const { scene: now, afterMs: after, router: go } = latest.current;
      if (!shouldReturn(after, now)) return false;
      go.navigate('/(tabs)/now-playing' as Href);
      return true;
    });
    timer.current = idle;
    return () => idle.stop();
  }, []);
  useEffect(() => {
    const native = tvMenuModule();
    if (!native) return;
    setMenuHeld(native.isMenuOpen());
    const subscription = native.addListener('menuOpenChanged', ({ open }) => {
      setMenuHeld(open);
      timer.current?.touch();
    });
    return () => subscription.remove();
  }, []);
  useEffect(() => timer.current?.setAfter(afterMs), [afterMs]);
  useEffect(() => timer.current?.recheck(), [scene.playing, scene.onNowPlaying, scene.busy]);

  useTVEventHandler(useCallback(() => {
    timer.current?.touch();
  }, []));
  return null;
}
