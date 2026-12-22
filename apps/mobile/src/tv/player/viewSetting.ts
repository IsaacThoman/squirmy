import { nextMilkdropPreset, randomMilkdropPreset, type VisualizerModeId } from '@squirmy/client-core';
import { useEffect, useState } from 'react';
import { accountItem } from '../../data/accountStorage';
import { setVisualizerSettings, useVisualizerSettings } from '../../player/visualizerSettings';
import type { PlayerView } from './model';

const viewItem = accountItem<PlayerView | string>('tvNowPlayingView', 'device');

/** Earlier versions kept Liquid and the detail pane in a single string. */
export function readView(value: unknown): PlayerView {
  if (value === 'visualizerLyrics') return { panel: 'lyrics' };
  if (value === 'lyrics' || value === 'queue') return { panel: value };
  if (!value || typeof value !== 'object') return { panel: 'none' };
  const panel = 'panel' in value ? value.panel : null;
  const artwork = 'artwork' in value ? value.artwork : null;
  return {
    panel: panel === 'queue' ? 'queue' : panel === 'lyrics' || panel === 'both' ? 'lyrics' : 'none',
    artwork: artwork === 'center' || artwork === 'hidden' || artwork === 'compact' ? artwork : undefined,
  };
}

export function useNowPlayingView() {
  const [initial] = useState(() => viewItem.read());
  const [view, update] = useState(() => readView(initial));
  const { backdrop, mode, presetId, autoCycle, cycleSeconds } = useVisualizerSettings();
  const selectPreset = (id: string) => setVisualizerSettings({ presetId: id });
  useEffect(() => {
    if (initial === 'visualizer' || initial === 'visualizerLyrics') {
      setVisualizerSettings({ backdrop: true });
      viewItem.write(readView(initial));
    }
  }, [initial]);
  return {
    view, backdrop, mode, presetId, autoCycle, cycleSeconds,
    setView(next: PlayerView) {
      update(next);
      viewItem.write(next);
    },
    setMode: (mode: VisualizerModeId) => setVisualizerSettings({ mode, backdrop: true }),
    selectPreset,
    nextPreset: () => selectPreset(nextMilkdropPreset(presetId).id),
    prevPreset: () => selectPreset(nextMilkdropPreset(presetId, -1).id),
    randomPreset: () => selectPreset(randomMilkdropPreset(presetId).id),
    toggleAutoCycle: () => setVisualizerSettings({ autoCycle: !autoCycle }),
    toggleLiquid: () => setVisualizerSettings({ backdrop: !backdrop }),
  };
}
