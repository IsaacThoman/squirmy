import { useSyncExternalStore } from 'react';
import { accountItem } from '../data/accountStorage';

type Settings = { backdrop: boolean; landscape: boolean; syncOffsetMs: number };
const item = accountItem<Settings>('visualizer', 'device');
const listeners = new Set<() => void>();
let settings: Settings | undefined;

function clampOffset(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(-250, Math.min(250, Math.round(value)))
    : 0;
}

function current(): Settings {
  if (!settings) {
    const saved = item.read();
    settings = {
      backdrop: saved?.backdrop === true,
      landscape: saved?.landscape === true,
      syncOffsetMs: clampOffset(saved?.syncOffsetMs),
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
  const next = { ...current(), ...patch };
  next.syncOffsetMs = clampOffset(next.syncOffsetMs);
  settings = next;
  const stored: Partial<Settings> = { backdrop: next.backdrop, landscape: next.landscape };
  if (next.syncOffsetMs !== 0) stored.syncOffsetMs = next.syncOffsetMs;
  item.writeAsync(stored as Settings);
  for (const listener of listeners) listener();
}
