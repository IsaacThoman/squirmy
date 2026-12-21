import { VISUALIZER_SCENES, visualizerScene, type VisualizerSceneId } from '@squirmy/client-core';
import { useSyncExternalStore } from 'react';
import { accountItem } from '../data/accountStorage';

export const visualizerOptions = VISUALIZER_SCENES.map(({ id, name }) => ({ value: id, label: name }));

type Settings = { scene: VisualizerSceneId; backdrop: boolean; landscape: boolean };
const item = accountItem<Settings>('visualizer', 'device');
const listeners = new Set<() => void>();
let settings: Settings | undefined;

function current(): Settings {
  if (!settings) {
    const saved = item.read();
    settings = {
      scene: visualizerScene(saved?.scene).id,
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
