import type { TrackSummary } from '@squirmy/contracts';
import { titleCase } from '../dialogButtons';
import { useRunTrackAction, useTrackActions } from '../library/trackActions';
import { runTrackEntry } from '../native/menuEntries';
import { usePlaybackActions, usePlaybackSpeed, useSleepTimer } from '../playback';
import { nowPlayingMenuEntries } from './playerMenu';
import { PLAYBACK_SPEEDS } from './speed';

/**
 * Now Playing's ⋯ as menu entries and what choosing one does: the song's actions
 * (`nowPlayingMenuEntries`) with the player's Playback Speed and Sleep Timer, each a submenu
 * with its value under its name while one is set (a speed other than 1×, a timer). The same menu opens from Now Playing and from the queue's song playing.
 */
export function useNowPlayingMenu(track: TrackSummary | null | undefined) {
  const actions = useTrackActions(track ?? undefined);
  const runAction = useRunTrackAction(false);
  const speed = usePlaybackSpeed();
  const sleep = useSleepTimer();
  const playback = usePlaybackActions();
  const playerEntries = [
    ...speed.available ? [{
      id: 'speed:menu', title: 'Playback Speed', ...speed.rate !== 1 ? { subtitle: `${speed.rate}×` } : {}, icon: 'gauge.with.dots.needle.67percent',
      children: PLAYBACK_SPEEDS.map(value => ({ id: `speed:${value}`, title: `${value}×`, ...value === speed.rate ? { icon: 'checkmark' } : {} })),
    }] : [],
    ...sleep.canSet ? [{
      id: 'sleep:menu', title: 'Sleep Timer', ...sleep.label ? { subtitle: sleep.label } : {}, icon: 'moon.zzz',
      ...sleep.spoken ? { label: sleep.spoken } : {},
      children: [
        ...sleep.choices.map(choice => ({ id: `sleep:${choice.id}`, title: titleCase(choice.label), ...choice.id === sleep.chosen ? { icon: 'checkmark' } : {} })),
        ...sleep.timer ? [{ id: 'sleep:off-section', title: '', inline: true, children: [{ id: 'sleep:off', title: 'Turn Off Timer', icon: 'moon.zzz' }] }] : [],
      ],
    }] : [],
  ];
  const entries = nowPlayingMenuEntries(actions, playerEntries);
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
