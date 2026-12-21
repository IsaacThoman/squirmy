import { VISUALIZER_SCENES, visualizerScene, type VisualizerSceneId } from '@squirmy/client-core';
import { useSyncExternalStore } from 'react';
import { accountItem } from '../data/accountStorage';

export const visualizerOptions = VISUALIZER_SCENES.map(({ id, name }) => ({ value: id, label: name }));

type Settings = { scene: VisualizerSceneId; backdrop: boolean; landscape: boolean; syncOffsetMs: number };
const item = accountItem<Partial<Settings>>('visualizer', 'device');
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
      scene: visualizerScene(saved?.scene).id,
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
  const stored: Partial<Settings> = { scene: next.scene, backdrop: next.backdrop, landscape: next.landscape };
  if (next.syncOffsetMs !== 0) stored.syncOffsetMs = next.syncOffsetMs;
  item.writeAsync(stored);
  for (const listener of listeners) listener();
}
