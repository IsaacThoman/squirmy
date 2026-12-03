import { createElement, isValidElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({
  os: 'ios' as 'ios' | 'android' | 'web',
  initialWindowMetrics: null as { insets: { top: number; right: number; bottom: number; left: number }; frame: { x: number; y: number; width: number; height: number } } | null,
  SafeAreaInsetsContext: { Provider: Symbol('SafeAreaInsetsContext.Provider') },
}));

vi.mock('react-native', () => ({
  Platform: { get OS() { return env.os; } },
}));

vi.mock('react-native-safe-area-context', () => ({
  get initialWindowMetrics() { return env.initialWindowMetrics; },
  SafeAreaInsetsContext: env.SafeAreaInsetsContext,
}));

import { headlessSafeAreaInsets, withHeadlessSafeArea } from './headlessRoot';

const Root = () => null;

afterEach(() => {
  env.os = 'ios';
  env.initialWindowMetrics = null;
});

describe('withHeadlessSafeArea', () => {
  it('seeds zero safe-area insets on iOS when launched without a window', () => {
    const Wrapped = withHeadlessSafeArea(Root);
    expect(Wrapped).not.toBe(Root);
    expect(typeof Wrapped).toBe('function');
    const tree = (Wrapped as () => unknown)();
    expect(isValidElement(tree)).toBe(true);
    if (!isValidElement<{ value: unknown; children: unknown }>(tree)) return;
    expect(tree.type).toBe(env.SafeAreaInsetsContext.Provider);
    expect(tree.props.value).toEqual(headlessSafeAreaInsets);
    expect(tree.props.children).toEqual(createElement(Root));
  });

  it('leaves the root untouched on iOS when a window already exists', () => {
    env.initialWindowMetrics = {
      insets: { top: 59, right: 0, bottom: 34, left: 0 },
      frame: { x: 0, y: 0, width: 393, height: 852 },
    };
    expect(withHeadlessSafeArea(Root)).toBe(Root);
  });

  it('leaves the root untouched outside iOS', () => {
    env.os = 'android';
    expect(withHeadlessSafeArea(Root)).toBe(Root);
    env.os = 'web';
    expect(withHeadlessSafeArea(Root)).toBe(Root);
  });
});
