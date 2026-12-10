import { describe, expect, it } from 'vitest';
import { homeRailHeading } from './homeHeading';

describe('homeRailHeading', () => {
  it('keeps Similar to and the artist in one title', () => {
    expect(homeRailHeading({ id: 'because-you-listened', title: 'Similar to Glass Orchard' })).toEqual({ title: 'Similar to Glass Orchard' });
  });

  it('reads an older server’s Because you listened to as Similar to', () => {
    expect(homeRailHeading({ id: 'because-you-listened', title: 'Because you listened to Glass Orchard' }))
      .toEqual({ title: 'Similar to Glass Orchard' });
    expect(homeRailHeading({ id: 'because-you-listened', title: 'Because you listened to bôa' })).toEqual({ title: 'Similar to bôa' });
  });

  it('keeps other headings whole', () => {
    expect(homeRailHeading({ id: 'made-for-you', title: 'Made for you' })).toEqual({ title: 'Made for you' });
    expect(homeRailHeading({ id: 'because-you-listened', title: 'Something else' })).toEqual({ title: 'Something else' });
    expect(homeRailHeading({ id: 'made-for-you', title: 'Because you listened to Glass Orchard' }))
      .toEqual({ title: 'Because you listened to Glass Orchard' });
  });
});
