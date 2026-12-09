import { describe, expect, it } from 'vitest';
import { homeRailHeading } from './homeHeading';

describe('homeRailHeading', () => {
  it('titles the rail Because you listened to, the artist under it', () => {
    expect(homeRailHeading({ id: 'because-you-listened', title: 'Because you listened to Glass Orchard' }))
      .toEqual({ title: 'Because you listened to', subtitle: 'Glass Orchard' });
  });

  it('keeps other headings whole', () => {
    expect(homeRailHeading({ id: 'made-for-you', title: 'Made for you' })).toEqual({ title: 'Made for you' });
    expect(homeRailHeading({ id: 'because-you-listened', title: 'Something else' })).toEqual({ title: 'Something else' });
  });
});
