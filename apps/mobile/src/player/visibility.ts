import { useState } from 'react';
import { useAnimatedReaction } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { coversScreen } from './covers';
import { useOptionalPlayerTransition, usePlayerTransition } from './transition';

/**
 * Whether Now Playing is on screen: true from the moment it starts to open until it is
 * back in the mini-player. What only it shows, such as its clock, can stop meanwhile.
 */
export function usePlayerShown(): boolean {
  const { motion } = usePlayerTransition();
  const [shown, setShown] = useState(() => motion.active.get());
  useAnimatedReaction(() => motion.active.value, (now, before) => {
    if (now !== before) scheduleOnRN(setShown, now);
  });
  return shown;
}

/**
 * Whether Now Playing hides the screen under it (`coversScreen`); false outside the player's
 * transition. With `enabled` false it follows nothing and stays false: a list with no song
 * playing in it renders nothing again as the player opens and closes.
 */
export function usePlayerCovers(enabled = true): boolean {
  const motion = useOptionalPlayerTransition()?.motion;
  const [covers, setCovers] = useState(false);
  useAnimatedReaction(() => (motion && enabled ? coversScreen(motion) : false), (now, before) => {
    if (now !== before) scheduleOnRN(setCovers, now);
  }, [enabled]);
  return covers;
}
