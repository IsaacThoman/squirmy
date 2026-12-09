import { describe, expect, it } from 'vitest';
import { likedColor, likedColors, listHeart } from './liked';

describe('listHeart', () => {
  it('fills a liked song\'s heart in the liked purple and outlines the rest', () => {
    expect(listHeart(true, 'Glass Orchard')).toMatchObject({ icon: 'heart.fill', selected: true, tone: 'liked' });
    const off = listHeart(false, 'Glass Orchard');
    expect(off).toMatchObject({ icon: 'heart', selected: false });
    expect(off.tone).toBeUndefined();
  });

  it('shows a save that failed in red', () => {
    expect(listHeart(false, 'Glass Orchard', false)).toMatchObject({ tone: 'danger' });
  });
});

describe('likedColor', () => {
  it('steps further from the backdrop with Increase Contrast', () => {
    expect(likedColor('dark')).toBe(likedColors.dark.normal);
    expect(likedColor('dark', true)).toBe(likedColors.dark.contrast);
    expect(likedColor('light', true)).toBe(likedColors.light.contrast);
  });
});
