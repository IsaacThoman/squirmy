import { heartButton } from '../library/heart';
import type { ListHeart } from '../../modules/lists';

/**
 * A song's heart in the queue's native list: filled in the palette's `liked` purple while saved
 * (`theme.ts`, the same rule as every song row), outlined otherwise, red when saving it failed.
 */
export function listHeart(liked: boolean, name: string, failure?: boolean): ListHeart {
  const heart = heartButton(liked, name, failure);
  return {
    icon: heart.icon, label: heart.label, selected: heart.selected,
    ...heart.failed ? { tone: 'danger' as const } : heart.selected ? { tone: 'liked' as const } : {},
  };
}
