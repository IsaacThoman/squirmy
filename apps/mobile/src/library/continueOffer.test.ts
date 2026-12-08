import { describe, expect, it } from 'vitest';
import { offerContinue, takeContinueOffer } from './continueOffer';

describe('continue offer', () => {
  it('goes to the sheet of the song that offered it, once', () => {
    const run = () => {};
    offerContinue('a', run, 1000);
    expect(takeContinueOffer('a', 1200)).toBe(run);
    expect(takeContinueOffer('a', 1300)).toBeNull();
  });

  it('is not shown on another song, and that sheet clears it', () => {
    offerContinue('a', () => {}, 1000);
    expect(takeContinueOffer('b', 1100)).toBeNull();
    expect(takeContinueOffer('a', 1200)).toBeNull();
  });

  it('goes stale when the sheet opens long after', () => {
    offerContinue('a', () => {}, 1000);
    expect(takeContinueOffer('a', 5000)).toBeNull();
  });

  it('is withdrawn by a row with nothing to offer', () => {
    offerContinue('a', () => {}, 1000);
    offerContinue('a', null, 1100);
    expect(takeContinueOffer('a', 1200)).toBeNull();
  });
});
