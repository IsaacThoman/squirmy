import {
  DEFAULT_MILKDROP_CYCLE_SECONDS, milkdropCycleSource, milkdropPreset, visualizerMode,
  type MilkdropCycleSource, type VisualizerModeId,
} from '@squirmy/client-core';
import { useSyncExternalStore } from 'react';
import { accountItem } from '../data/accountStorage';

type Settings = {
  backdrop: boolean;
  landscape: boolean;
  syncOffsetMs: number;
  mode: VisualizerModeId;
  presetId: string;
  autoCycle: boolean;
  cycleSeconds: number;
  cycleSource: MilkdropCycleSource;
  randomize: boolean;
};
const item = accountItem<Partial<Settings>>('visualizer', 'device');
const listeners = new Set<() => void>();
let settings: Settings | undefined;

function clampOffset(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(-250, Math.min(250, Math.round(value)))
    : 0;
}

function normalize(saved: Partial<Settings> | null): Settings {
  return {
    backdrop: saved?.backdrop === true,
    landscape: saved?.landscape === true,
    syncOffsetMs: clampOffset(saved?.syncOffsetMs),
    mode: visualizerMode(saved?.mode).id,
    presetId: milkdropPreset(saved?.presetId).id,
    autoCycle: saved?.autoCycle !== false,
    cycleSeconds: saved?.cycleSeconds && [15, 30, 60, 120].includes(saved.cycleSeconds)
      ? saved.cycleSeconds : DEFAULT_MILKDROP_CYCLE_SECONDS,
    cycleSource: milkdropCycleSource(saved?.cycleSource),
    randomize: saved?.randomize === true,
  };
}

function current(): Settings {
  return settings ??= normalize(item.read());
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
  const next = normalize({ ...current(), ...patch });
  settings = next;
  const stored: Partial<Settings> = { backdrop: next.backdrop, landscape: next.landscape };
  if (next.syncOffsetMs !== 0) stored.syncOffsetMs = next.syncOffsetMs;
  if (next.mode !== 'liquid') stored.mode = next.mode;
  if (next.presetId !== milkdropPreset(0).id) stored.presetId = next.presetId;
  if (!next.autoCycle) stored.autoCycle = false;
  if (next.cycleSeconds !== DEFAULT_MILKDROP_CYCLE_SECONDS) stored.cycleSeconds = next.cycleSeconds;
  if (next.cycleSource !== 'all') stored.cycleSource = next.cycleSource;
  if (next.randomize) stored.randomize = true;
  item.writeAsync(stored);
  for (const listener of listeners) listener();
}
