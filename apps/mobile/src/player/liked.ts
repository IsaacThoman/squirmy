import { heartButton } from '../library/heart';
import type { ListHeart } from '../../modules/lists';

/**
 * A liked heart's colour on Now Playing, its queue and its lyrics: the app's purple (the plain
 * palettes' `accent` in `theme.ts`), where the artwork palette's accent turns white or black. One
 * rule everywhere: a liked heart is filled purple, an unliked one outlined in the text colour.
 * Over the player's backdrop (`colorField.ts`: dark enough for white text, light enough for
 * black) the light purple keeps 7:1 or more and the dark one 4:1 or more. Increase Contrast takes
 * a step further from the backdrop.
 */
export const likedColors = {
  dark: { normal: '#CBC1FF', contrast: '#DDD6FF' },
  light: { normal: '#5B439E', contrast: '#45307F' },
} as const;

export function likedColor(appearance: 'dark' | 'light', increaseContrast = false): string {
  const colors = likedColors[appearance];
  return increaseContrast ? colors.contrast : colors.normal;
}

/** A song's heart in a native list over the player's backdrop: filled in `liked` while saved. */
export function listHeart(liked: boolean, name: string, failure?: boolean): ListHeart {
  const heart = heartButton(liked, name, failure);
  return {
    icon: heart.icon, label: heart.label, selected: heart.selected,
    ...heart.failed ? { tone: 'danger' as const } : heart.selected ? { tone: 'liked' as const } : {},
  };
}
