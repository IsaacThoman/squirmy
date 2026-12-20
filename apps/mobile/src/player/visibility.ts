import { useState } from 'react';
import { Platform } from 'react-native';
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

// At 98.5% the iPhone player still has several points to travel. Attaching MediaPlayer and
// building the first hidden lyric lines there can stall the cover just short of its destination.
const settledAt = Platform.OS === 'ios' ? 0.999 : 0.985;

/**
 * Whether Now Playing is fully open and at rest (neither expanding, dragging nor collapsing).
 * Background preparation, such as mounting hidden lyrics, waits for this so opening and closing
 * transitions keep every frame. With `untilClosed`, keep a control that has already come
 * on screen through a downward pull, even if the pull is cancelled.
 */
export function usePlayerSettled({ untilClosed = false } = {}): boolean {
  const { motion } = usePlayerTransition();
  const [settled, setSettled] = useState(() =>
    motion.active.get() && motion.expanding.get() && !motion.dragging.get() && motion.lead.get() > settledAt && motion.follow.get() > settledAt);
  useAnimatedReaction(
    () => {
      if (!motion.active.value) return false;
      if (motion.expanding.value && !motion.dragging.value && motion.lead.value > settledAt && motion.follow.value > settledAt) return true;
      return untilClosed ? null : false;
    },
    (now, before) => {
      if (now !== null && now !== before) scheduleOnRN(setSettled, now);
    },
  );
  return settled;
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
