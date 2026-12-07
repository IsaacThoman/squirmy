import { describe, expect, it } from 'vitest';
import { appTakesBack } from './backPolicy';

const navigation = (ready: boolean, canGoBack: boolean) => ({ isReady: () => ready, canGoBack: () => canGoBack });

describe('appTakesBack', () => {
  it('keeps back while navigation is not ready', () => {
    expect(appTakesBack(navigation(false, false))).toBe(true);
  });

  it('keeps back while React Navigation can go back (a pushed page, a sheet, Library or Search to Home)', () => {
    expect(appTakesBack(navigation(true, true))).toBe(true);
  });

  it('leaves back to Android at the root, for its back-to-home preview', () => {
    expect(appTakesBack(navigation(true, false))).toBe(false);
  });
});
