import { formatDuration } from '@squirmy/client-core';
import type { HeartButton } from '../library/heart';

export function libraryToggle(heart: HeartButton, title: string) {
  return {
    accessibilityRole: 'togglebutton' as const,
    accessibilityLabel: heart.failed ? heart.label : `In library, ${title}`,
    selected: heart.selected,
  };
}

export const volumePercent = (value: number) => `${Math.round(value * 100)}%`;

export function playbackPositionLabel(positionMs: number, durationMs: number) {
  return `${formatDuration(positionMs)} of ${formatDuration(durationMs)}, Playback position`;
}
