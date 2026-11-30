import { Capsule, HStack } from '@expo/ui/swift-ui';
import { accessibilityHidden, animation, Animation, foregroundStyle, frame } from '@expo/ui/swift-ui/modifiers';
import { useEffect, useState } from 'react';
import { useReducedMotion } from 'react-native-reanimated';
import { playingBars as bars, playingBarsSize } from '../playingBars';

const { barWidth, gap, height } = playingBarsSize;
/** As good as forever: a song row is long gone before this many bounces. */
const bounces = 100_000;

/**
 * The bars beside the song playing (`playingBars`), in a list: moving while it plays, still at
 * uneven heights while it is paused, as Apple's are. SwiftUI runs them, repeating on its own,
 * with nothing sent from JavaScript once they start. They stand still under Reduce Motion.
 * Hidden from VoiceOver; the row says it plays.
 */
export function PlayingBars({ playing, color }: { playing: boolean; color: string }) {
  const reduceMotion = useReducedMotion();
  const moving = playing && !reduceMotion;
  // Drawn low first, then sent high: the change is what SwiftUI animates, and repeats.
  const [up, setUp] = useState(false);
  useEffect(() => {
    if (!moving) return;
    const request = requestAnimationFrame(() => setUp(true));
    return () => {
      cancelAnimationFrame(request);
      setUp(false);
    };
  }, [moving]);
  // A new view when it stops or starts, so a repeating animation never carries over into the still bars.
  return <HStack key={moving ? 'moving' : 'still'} spacing={gap} alignment="bottom"
    modifiers={[frame({ width: barWidth * bars.length + gap * (bars.length - 1), height, alignment: 'bottom' }), accessibilityHidden(true)]}>
    {bars.map((bar, index) => <Capsule key={index} modifiers={[
      foregroundStyle(color),
      frame({ width: barWidth, height: moving ? (up ? bar.high : bar.low) : bar.rest }),
      ...(moving ? [animation(Animation.easeInOut({ duration: bar.seconds }).repeat({ repeatCount: bounces, autoreverses: true }), up)] : []),
    ]} />)}
  </HStack>;
}
