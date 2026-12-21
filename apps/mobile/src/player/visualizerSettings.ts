import { useSyncExternalStore } from 'react';
import { accountItem } from '../data/accountStorage';

type Settings = { backdrop: boolean; landscape: boolean };
const item = accountItem<Settings>('visualizer', 'device');
const listeners = new Set<() => void>();
let settings: Settings | undefined;

function current(): Settings {
  if (!settings) {
    const saved = item.read();
    settings = {
      backdrop: saved?.backdrop === true,
      landscape: saved?.landscape === true,
    };
  }
  return settings;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Device-local. Opening a visualizer never enables the always-on effects. */
export function useVisualizerSettings() {
  return useSyncExternalStore(subscribe, current);
}

export function setVisualizerSettings(patch: Partial<Settings>) {
  settings = { ...current(), ...patch };
  item.writeAsync(settings);
  for (const listener of listeners) listener();
}
