import { beforeEach, describe, expect, it, vi } from 'vitest';

const keyboardDismiss = vi.fn();
const nativeDismiss = vi.fn();
const platform = { OS: 'ios' as 'ios' | 'android' };

vi.mock('react-native', () => ({
  Keyboard: { dismiss: keyboardDismiss },
  Platform: platform,
}));

vi.mock('../modules/now-playing', () => ({
  default: { dismissKeyboard: nativeDismiss },
}));

const { dismissKeyboard, onKeyboardDismiss } = await import('./keyboard');

describe('dismissKeyboard', () => {
  beforeEach(() => {
    platform.OS = 'ios';
    keyboardDismiss.mockClear();
    nativeDismiss.mockClear();
  });

  it('dismisses React Native inputs, native iOS responders, and registered SearchField listeners', () => {
    const listener = vi.fn();
    const stop = onKeyboardDismiss(listener);

    dismissKeyboard();

    expect(keyboardDismiss).toHaveBeenCalledTimes(1);
    expect(nativeDismiss).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledTimes(1);

    stop();
    dismissKeyboard();

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('skips the iOS native responder call on Android', () => {
    platform.OS = 'android';
    const listener = vi.fn();
    const stop = onKeyboardDismiss(listener);

    dismissKeyboard();

    expect(keyboardDismiss).toHaveBeenCalledTimes(1);
    expect(nativeDismiss).not.toHaveBeenCalled();
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
  });
});
