import { playingBars, playingBarsSize, type PlayingBar } from '../playingBars';

/** How much larger the TV's bars are than the phone's: its body text is 29 pt to the phone's 17. */
export const tvBarsScale = 1.7;

/** Points along one bounce; enough that the eased curve reads as smooth at the bars' size. */
const samples = 24;

/** Whether the bars move: only while the song plays, and never under Reduce Motion. */
export function barsMove(playing: boolean, reduceMotion: boolean): boolean {
  return playing && !reduceMotion;
}

/** The bars' frame at a scale: each bar's width, the gap, the tallest bar and the whole width. */
export function barsFrame(scale = tvBarsScale) {
  const barWidth = playingBarsSize.barWidth * scale;
  const gap = playingBarsSize.gap * scale;
  const height = playingBarsSize.height * scale;
  return { barWidth, gap, height, width: barWidth * playingBars.length + gap * (playingBars.length - 1) };
}

/**
 * A bar's height through one bounce, as `phase` runs from 0 to 1: eased between its low and
 * high heights over `2 × seconds`, starting (and ending) at its rest height, so a bar that
 * starts or stops moving does so from where it stood.
 */
export function barHeight(bar: PlayingBar, phase: number, scale = tvBarsScale): number {
  // Where on the curve the bar stands at rest; the bounce is shifted to start there.
  const restAt = Math.acos(1 - 2 * (bar.rest - bar.low) / (bar.high - bar.low)) / (2 * Math.PI);
  const turn = 2 * Math.PI * (phase + restAt);
  return (bar.low + (bar.high - bar.low) * (1 - Math.cos(turn)) / 2) * scale;
}

/**
 * How to draw a bar of each height as a capsule of fixed parts, so a native-driven transform
 * can move it: a round cap at the bottom, a body over it scaled from its bottom, and a round
 * cap on top that rides down to the body's height. Scaling one rounded view would flatten its
 * ends. Each list is sampled along one bounce, for `Animated` interpolation from the phase.
 */
export function barTrack(bar: PlayingBar, scale = tvBarsScale) {
  const { barWidth, height } = barsFrame(scale);
  const body = height - barWidth;
  const phases = Array.from({ length: samples + 1 }, (_, index) => index / samples);
  const heights = phases.map(phase => barHeight(bar, phase, scale));
  const bodyScale = heights.map(h => Math.max(0, h - barWidth) / body);
  return {
    phases,
    heights,
    bodyScale,
    // A view scales from its centre: moved down by the half it lost, it keeps its bottom.
    bodyShift: bodyScale.map(s => body * (1 - s) / 2),
    capShift: heights.map(h => height - h),
    seconds: bar.seconds * 2,
  };
}

export { playingBars };
