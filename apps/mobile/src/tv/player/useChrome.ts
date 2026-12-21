import { useCallback, useEffect, useRef, useState } from 'react';
import { Animated, useTVEventHandler, type TVRemoteEvent } from 'react-native';
import { tvMenuModule } from '../../../modules/tv-menu';
import { idleAfterMs, type Chrome } from './model';

/** A press this soon after the controls came back only brought them back. */
const wakeGraceMs = 350;

export type ChromeMotion = {
  /** What is on screen now; changes rarely, so it is state. */
  chrome: Chrome;
  /** The controls rows: shown only while `chrome` is `shown`. */
  controls: Animated.Value;
  /** The scrubber: hidden only when idle. */
  scrubber: Animated.Value;
  /** 1 while idle: the covers settle lower into the space the controls left. */
  settled: Animated.Value;
  /** Whether a press should act, or only bring the controls back. */
  awake: () => boolean;
  /** The scrubber stays interactive after Menu. Only waking from idle consumes a press. */
  scrubberAwake: () => boolean;
  wake: () => void;
  /** Menu's first press: the controls go, the scrubber stays. */
  hide: () => void;
};

/**
 * The controls of Now Playing come and go as the system's music app's do. After `idleAfterMs`
 * without a press while `idle` is allowed (music playing), everything but the covers and titles
 * fades and the covers settle lower; Menu hides the controls but leaves the scrubber. Any press
 * brings everything back. A press only wakes what was hidden, so a visible scrubber still acts.
 */
export function useChrome(active: boolean, idle: boolean): ChromeMotion {
  const [chrome, setChrome] = useState<Chrome>('shown');
  const controls = useRef(new Animated.Value(1)).current;
  const scrubber = useRef(new Animated.Value(1)).current;
  const settled = useRef(new Animated.Value(0)).current;
  const now = useRef<Chrome>('shown');
  const wokeAt = useRef(-Infinity);
  const wokeFromIdleAt = useRef(-Infinity);
  const menuOpen = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const canIdle = active && idle;
  const activeRef = useRef(active);
  activeRef.current = active;
  const allowed = useRef(canIdle);
  allowed.current = canIdle;

  const show = useCallback((next: Chrome) => {
    if (now.current === next) return;
    now.current = next;
    setChrome(next);
    const duration = next === 'shown' ? 250 : 800;
    Animated.parallel([
      Animated.timing(controls, { toValue: next === 'shown' ? 1 : 0, duration, useNativeDriver: true }),
      Animated.timing(scrubber, { toValue: next === 'idle' ? 0 : 1, duration, useNativeDriver: true }),
      Animated.spring(settled, { toValue: next === 'idle' ? 1 : 0, speed: 6, bounciness: 0, useNativeDriver: true }),
    ]).start();
  }, [controls, scrubber, settled]);

  const restart = useCallback(() => {
    clearTimeout(timer.current);
    if (!allowed.current || menuOpen.current) return;
    timer.current = setTimeout(() => { if (allowed.current) show('idle'); }, idleAfterMs);
  }, [show]);

  const wake = useCallback(() => {
    if (now.current !== 'shown') {
      wokeAt.current = Date.now();
      if (now.current === 'idle') wokeFromIdleAt.current = wokeAt.current;
      show('shown');
    }
    restart();
  }, [restart, show]);

  // Native menus take over remote events. Keep their anchors in place until dismissal.
  useEffect(() => {
    const native = tvMenuModule();
    if (!native) return;
    const update = ({ open }: { open: boolean }) => {
      menuOpen.current = open;
      if (open) show('shown');
      restart();
    };
    update({ open: native.isMenuOpen() });
    const subscription = native.addListener('menuOpenChanged', update);
    return () => subscription.remove();
  }, [restart, show]);

  // Moving focus to the scrubber after Menu or following the sung line isn't a remote press.
  useTVEventHandler(useCallback((event: TVRemoteEvent) => {
    if (!activeRef.current) return;
    if (event.eventType !== 'menu' && event.eventType !== 'focus' && event.eventType !== 'blur') wake();
  }, [wake]));

  // Paused or off screen, the controls come back and stay; playing again starts the count.
  useEffect(() => {
    if (canIdle) restart();
    else if (now.current === 'idle') wake();
    else clearTimeout(timer.current);
  }, [canIdle, restart, wake]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const awake = useCallback(() => now.current === 'shown' && Date.now() - wokeAt.current > wakeGraceMs, []);
  const scrubberAwake = useCallback(() => now.current !== 'idle' && Date.now() - wokeFromIdleAt.current > wakeGraceMs, []);
  const hide = useCallback(() => {
    if (menuOpen.current) return;
    show('menu');
    restart();
  }, [restart, show]);
  return { chrome, controls, scrubber, settled, awake, scrubberAwake, wake, hide };
}
