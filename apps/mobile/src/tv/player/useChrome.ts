import { useCallback, useEffect, useRef, useState } from 'react';
import { Animated, useTVEventHandler, type TVRemoteEvent } from 'react-native';
import { useTvAccessibility } from '../appearance';
import { idleAfterMs, type Chrome } from './model';

/** The release of the click that woke the stage must not activate the newly focused control. */
const wakeGraceMs = 350;

export function useChrome(idle: boolean) {
  const [chrome, setChrome] = useState<Chrome>('shown');
  const { reduceMotion } = useTvAccessibility();
  const controls = useRef(new Animated.Value(1)).current;
  const settled = useRef(new Animated.Value(0)).current;
  const now = useRef<Chrome>('shown');
  const wokeAt = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const show = useCallback((next: Chrome) => {
    if (now.current === next) return;
    now.current = next;
    setChrome(next);
  }, []);
  useEffect(() => {
    const visible = chrome === 'shown';
    const animation = Animated.parallel([
      Animated.timing(controls, { toValue: visible ? 1 : 0, duration: reduceMotion ? 0 : visible ? 240 : 640, useNativeDriver: true }),
      Animated.timing(settled, { toValue: chrome === 'idle' ? 1 : 0, duration: reduceMotion ? 0 : visible ? 340 : 850, useNativeDriver: true }),
    ]);
    animation.start();
    return () => animation.stop();
  }, [chrome, controls, reduceMotion, settled]);

  const restart = useCallback(() => {
    clearTimeout(timer.current);
    if (idle) timer.current = setTimeout(() => show('idle'), idleAfterMs);
  }, [idle, show]);
  const wake = useCallback(() => {
    if (now.current !== 'shown') {
      wokeAt.current = Date.now();
      show('shown');
    }
    restart();
  }, [restart, show]);

  // Moving focus to the wake target when the deck disappears isn't a remote press.
  useTVEventHandler(useCallback(({ eventType }: TVRemoteEvent) => {
    if (eventType === 'focus') {
      if (now.current === 'shown') restart();
    } else if (eventType !== 'menu' && eventType !== 'blur') wake();
  }, [restart, wake]));
  useEffect(() => {
    restart();
    if (!idle && now.current === 'idle') show('shown');
    return () => clearTimeout(timer.current);
  }, [idle, restart, show]);

  const awake = useCallback(() => now.current === 'shown' && Date.now() - wokeAt.current > wakeGraceMs, []);
  const hide = useCallback(() => {
    clearTimeout(timer.current);
    show('menu');
  }, [show]);
  return { chrome, controls, settled, awake, hide, wake };
}
