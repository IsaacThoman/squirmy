import type { TrackSummary } from '@squirmy/contracts';
import { useMemo } from 'react';
import { titleCase } from '../dialogButtons';
import { useRunTrackAction, useTrackActions } from '../library/trackActions';
import { runTrackEntry } from '../native/menuEntries';
import { usePlaybackActions, usePlaybackSpeed, useSleepTimer } from '../playback';
import { nowPlayingMenuEntries } from './playerMenu';
import { PLAYBACK_SPEEDS } from './speed';
import { usePlayerShown } from './visibility';

/**
 * Now Playing's ⋯ as menu entries and what choosing one does: the song's actions
 * (`nowPlayingMenuEntries`) with the player's Playback Speed and Sleep Timer, each a submenu
 * with its value under its name while one is set (a speed other than 1×, a timer). The same menu opens from Now Playing and from the queue's song playing.
 */
export function useNowPlayingMenu(track: TrackSummary | null | undefined) {
  const actions = useTrackActions(track ?? undefined);
  const runAction = useRunTrackAction(false);
  const speed = usePlaybackSpeed();
  // The timer's time left counts down only while Now Playing is open: collapsed, its menus can't
  // open, and two of them (the full and the compact header's) stay mounted.
  const sleep = useSleepTimer(usePlayerShown());
  const playback = usePlaybackActions();
  const entries = useMemo(() => nowPlayingMenuEntries(actions, [
    ...speed.available ? [{
      id: 'speed:menu', title: 'Playback Speed', ...speed.rate !== 1 ? { subtitle: `${speed.rate}×` } : {}, icon: 'gauge.with.dots.needle.67percent',
      children: PLAYBACK_SPEEDS.map(value => ({ id: `speed:${value}`, title: `${value}×`, ...value === speed.rate ? { checked: true } : {} })),
    }] : [],
    ...sleep.canSet ? [{
      id: 'sleep:menu', title: 'Sleep Timer', ...sleep.label ? { subtitle: sleep.label } : {}, icon: 'moon.zzz',
      ...sleep.spoken ? { label: sleep.spoken } : {},
      children: [
        ...sleep.choices.map(choice => ({ id: `sleep:${choice.id}`, title: titleCase(choice.label), ...choice.id === sleep.chosen ? { checked: true } : {} })),
        ...sleep.timer ? [{ id: 'sleep:off-section', title: '', inline: true, children: [{ id: 'sleep:off', title: 'Turn Off Timer', icon: 'moon.zzz' }] }] : [],
      ],
    }] : [],
  ]), [actions, sleep.canSet, sleep.choices, sleep.chosen, sleep.label, sleep.spoken, sleep.timer, speed.available, speed.rate]);
  const select = (id: string) => {
    if (id.startsWith('speed:')) return speed.setRate(Number(id.slice(6)));
    if (id === 'sleep:off') return playback.setSleepTimer(null);
    if (id.startsWith('sleep:')) {
      const choice = sleep.choices.find(option => `sleep:${option.id}` === id);
      if (choice) playback.setSleepTimer(choice.request);
      return;
    }
    runTrackEntry(actions, id, runAction);
  };
  return { entries, select };
}
