import { describe, expect, it } from 'vitest';
import { listHeart } from './liked';

describe('listHeart', () => {
  it('fills a liked song\'s heart in the liked purple and outlines the rest', () => {
    expect(listHeart(true, 'Glass Orchard')).toMatchObject({ icon: 'heart.fill', selected: true, tone: 'liked' });
    const off = listHeart(false, 'Glass Orchard');
    expect(off).toMatchObject({ icon: 'heart', selected: false });
    expect(off.tone).toBeUndefined();
  });

  it('shows a failed save or removal in red until the library reflects the requested state', () => {
    expect(listHeart(false, 'Glass Orchard', true)).toMatchObject({ tone: 'danger', selected: false });
    expect(listHeart(true, 'Glass Orchard', false)).toMatchObject({ tone: 'danger', selected: true });
    expect(listHeart(false, 'Glass Orchard', false)).toEqual(listHeart(false, 'Glass Orchard'));
    expect(listHeart(true, 'Glass Orchard', true)).toEqual(listHeart(true, 'Glass Orchard'));
  });
});
