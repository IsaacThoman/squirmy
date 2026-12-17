import { useSyncExternalStore } from 'react';
import { AccessibilityInfo } from 'react-native';
import { accountItem } from '../data/accountStorage';
import { readIdleStage, type IdleStage } from './settingsModel';

export type { IdleStage };
type Appearance = { blur: boolean; vibrant: boolean; idleStage: IdleStage };

// The TV has its own device preferences. Lights Out lasts only until the app exits.
const item = accountItem<Appearance>('backdropStyle', 'device');
const listeners = new Set<() => void>();
let stored: Appearance | undefined;
let lightsOut = false;

function current(): Appearance {
  if (!stored) {
    const value = item.read();
    stored = {
      blur: value?.blur !== false,
      vibrant: value?.vibrant !== false,
      idleStage: readIdleStage(value?.idleStage),
    };
  }
  return stored;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function setting<T>(read: () => T, write: (next: T) => void) {
  function set(next: T) {
    if (read() === next) return;
    write(next);
    for (const listener of listeners) listener();
  }
  return function useSetting(): [T, typeof set] {
    return [useSyncExternalStore(subscribe, read), set];
  };
}

function preference<K extends keyof Appearance>(key: K) {
  return setting(() => current()[key], next => {
    stored = { ...current(), [key]: next };
    item.write(stored);
  });
}

export const useBackgroundBlurSetting = preference('blur');
export const useVibrantBackdropSetting = preference('vibrant');
export const useIdleStageSetting = preference('idleStage');
export const useLightsOut = setting(() => lightsOut, next => { lightsOut = next; });

const subscribers = new Set<() => void>();
const flags = { motion: false, transparency: false, darker: false, high: false, invert: false };
let accessibility = { reduceMotion: false, reduceTransparency: false, increaseContrast: false };
let stop: (() => void) | undefined;

// Share the native reads and event listeners across all the tiles on screen.
function watchAccessibility() {
  const info = AccessibilityInfo;
  const options = [
    ['motion', 'reduceMotionChanged', info?.isReduceMotionEnabled],
    ['transparency', 'reduceTransparencyChanged', info?.isReduceTransparencyEnabled],
    ['darker', 'darkerSystemColorsChanged', info?.isDarkerSystemColorsEnabled],
    ['high', 'highTextContrastChanged', info?.isHighTextContrastEnabled],
    ['invert', 'invertColorsChanged', info?.isInvertColorsEnabled],
  ] as const;
  const cleanups = options.map(([key, event, read]) => {
    let pending = true;
    const update = (value: boolean) => {
      pending = false;
      flags[key] = value;
      const { motion: reduceMotion, transparency: reduceTransparency } = flags;
      const increaseContrast = flags.darker || flags.high || flags.invert;
      if (accessibility.reduceMotion === reduceMotion && accessibility.reduceTransparency === reduceTransparency
        && accessibility.increaseContrast === increaseContrast) return;
      accessibility = { reduceMotion, reduceTransparency, increaseContrast };
      for (const notify of subscribers) notify();
    };
    const subscription = info?.addEventListener?.(event, update);
    // Only some builds expose all the native queries. A change wins over a late initial read.
    void Promise.resolve().then(() => read?.call(info)).then(value => {
      if (pending && typeof value === 'boolean') update(value);
    }).catch(() => undefined);
    return () => { pending = false; subscription?.remove(); };
  });
  return () => cleanups.forEach(cleanup => cleanup());
}

function subscribeAccessibility(listener: () => void) {
  subscribers.add(listener);
  stop ??= watchAccessibility();
  return () => {
    subscribers.delete(listener);
    if (!subscribers.size) {
      stop?.();
      stop = undefined;
    }
  };
}

export function useTvAccessibility() {
  return useSyncExternalStore(subscribeAccessibility, () => accessibility);
}

let target: { id: string; play: () => void } | undefined;

export function setFocusPlayTarget(id: string, play: () => void) {
  target = { id, play };
}

/** A delayed blur from the previous tile must not clear the new target. */
export function clearFocusPlayTarget(id: string) {
  if (target?.id === id) target = undefined;
}

export function triggerFocusPlay(): boolean {
  if (!target) return false;
  target.play();
  return true;
}
