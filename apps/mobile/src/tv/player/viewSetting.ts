import {
  cycleMilkdropPreset, likedMilkdropPresets, milkdropCycleSource, milkdropPresetPool,
  nextMilkdropPreset, randomMilkdropPreset, toggleLikedMilkdropPreset,
  type MilkdropCycleSource, type VisualizerModeId,
} from '@squirmy/client-core';
import { useEffect, useMemo, useState } from 'react';
import { accountItem } from '../../data/accountStorage';
import { useUpdateSettings, useUserSettings } from '../../data/queries';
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
    ...'code' in value && value.code === true && { code: true },
  };
}

export function useNowPlayingView() {
  const [initial] = useState(() => viewItem.read());
  const [view, update] = useState(() => readView(initial));
  const { backdrop, mode, presetId, autoCycle, cycleSeconds, cycleSource, randomize } = useVisualizerSettings();
  const userSettings = useUserSettings();
  const updateSettings = useUpdateSettings();
  const rawLikedIds = userSettings.data?.likedMilkdropPresets;
  const likedPresets = useMemo(() => likedMilkdropPresets(rawLikedIds), [rawLikedIds]);
  const likedPresetIds = useMemo(() => likedPresets.map(preset => preset.id), [likedPresets]);
  const likedSet = useMemo(() => new Set(likedPresetIds), [likedPresetIds]);
  const pool = milkdropPresetPool(cycleSource, likedPresetIds);
  const selectPreset = (id: string) => setVisualizerSettings({ presetId: id });
  useEffect(() => {
    if (initial === 'visualizer' || initial === 'visualizerLyrics') {
      setVisualizerSettings({ backdrop: true });
      viewItem.write(readView(initial));
    }
  }, [initial]);
  return {
    view, backdrop, mode, presetId, autoCycle, cycleSeconds, cycleSource, randomize,
    likedPresets,
    isLiked: (id: string) => likedSet.has(id),
    toggleLiked: (id: string) => updateSettings.mutate({
      likedMilkdropPresets: toggleLikedMilkdropPreset(rawLikedIds, id),
    }),
    setView(next: PlayerView) {
      update(next);
      viewItem.write(next);
    },
    setMode: (mode: VisualizerModeId) => setVisualizerSettings({ mode, backdrop: true }),
    setCycleSource(source: MilkdropCycleSource) {
      const next = milkdropCycleSource(source);
      if (next === 'liked' && likedPresets.length > 0 && !likedSet.has(presetId)) {
        const chosen = randomize ? randomMilkdropPreset(undefined, Math.random, likedPresets) : likedPresets[0]!;
        setVisualizerSettings({ cycleSource: next, presetId: chosen.id });
        return;
      }
      setVisualizerSettings({ cycleSource: next });
    },
    toggleRandomize: () => setVisualizerSettings({ randomize: !randomize }),
    selectPreset,
    nextPreset: () => selectPreset(nextMilkdropPreset(presetId, 1, pool).id),
    prevPreset: () => selectPreset(nextMilkdropPreset(presetId, -1, pool).id),
    randomPreset: () => selectPreset(randomMilkdropPreset(presetId, Math.random, pool).id),
    cycleNextPreset: () => selectPreset(cycleMilkdropPreset(presetId, { source: cycleSource, likedIds: likedPresetIds, randomize }).id),
    toggleAutoCycle: () => setVisualizerSettings({ autoCycle: !autoCycle }),
    toggleLiquid: () => setVisualizerSettings({ backdrop: !backdrop }),
  };
}
