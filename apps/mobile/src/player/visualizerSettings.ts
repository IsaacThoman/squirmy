import {
  DEFAULT_VISUALIZER_MODE,
  isVisualizerMode,
  nextVisualizerMode,
  prevVisualizerMode,
  type VisualizerModeId,
} from '@squirmy/visualizers';
import { useSyncExternalStore } from 'react';
import { accountItem } from '../data/accountStorage';

export type VisualizerSettings = {
  /** Active full-screen visualizer preset. */
  mode: VisualizerModeId;
  /** Optional live Liquid Aura GPU backdrop behind Now Playing (iOS, Android, Apple TV). */
  ambientBackdrop: boolean;
  /** Automatically launch full-screen desk visualizer when rotating a phone sideways in Now Playing. */
  landscapeVisualizer: boolean;
  /** Show synced lyrics over the full-screen visualizer when available. */
  showLyrics: boolean;
};

const DEFAULTS: VisualizerSettings = {
  mode: DEFAULT_VISUALIZER_MODE,
  ambientBackdrop: false,
  landscapeVisualizer: true,
  showLyrics: true,
};

const storageItem = accountItem<Partial<VisualizerSettings>>('visualizerSettings', 'device');
const listeners = new Set<() => void>();
let cached: VisualizerSettings | undefined;

export function parseVisualizerSettings(raw: unknown): VisualizerSettings {
  if (!raw || typeof raw !== 'object') return DEFAULTS;
  const obj = raw as Record<string, unknown>;
  return {
    mode: isVisualizerMode(obj.mode) ? obj.mode : DEFAULTS.mode,
    ambientBackdrop: typeof obj.ambientBackdrop === 'boolean' ? obj.ambientBackdrop : DEFAULTS.ambientBackdrop,
    landscapeVisualizer: typeof obj.landscapeVisualizer === 'boolean' ? obj.landscapeVisualizer : DEFAULTS.landscapeVisualizer,
    showLyrics: typeof obj.showLyrics === 'boolean' ? obj.showLyrics : DEFAULTS.showLyrics,
  };
}

export function getVisualizerSettings(): VisualizerSettings {
  cached ??= parseVisualizerSettings(storageItem.read());
  return cached;
}

function updateSettings(patch: Partial<VisualizerSettings>): VisualizerSettings {
  const prev = getVisualizerSettings();
  const next: VisualizerSettings = { ...prev, ...patch };
  if (
    next.mode === prev.mode
    && next.ambientBackdrop === prev.ambientBackdrop
    && next.landscapeVisualizer === prev.landscapeVisualizer
    && next.showLyrics === prev.showLyrics
  ) {
    return prev;
  }
  cached = next;
  storageItem.write(next);
  for (const listener of [...listeners]) listener();
  return next;
}

export function setVisualizerMode(mode: VisualizerModeId): void {
  updateSettings({ mode });
}

export function cycleVisualizerMode(direction: 1 | -1 = 1): VisualizerModeId {
  const current = getVisualizerSettings().mode;
  const next = direction > 0 ? nextVisualizerMode(current) : prevVisualizerMode(current);
  updateSettings({ mode: next });
  return next;
}

export function setAmbientBackdrop(ambientBackdrop: boolean): void {
  updateSettings({ ambientBackdrop });
}

export function setLandscapeVisualizer(landscapeVisualizer: boolean): void {
  updateSettings({ landscapeVisualizer });
}

export function setVisualizerShowLyrics(showLyrics: boolean): void {
  updateSettings({ showLyrics });
}

export function resetVisualizerSettingsCache(): void {
  cached = undefined;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useVisualizerSettings(): VisualizerSettings {
  return useSyncExternalStore(subscribe, getVisualizerSettings);
}
