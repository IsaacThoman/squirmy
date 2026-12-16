import type { TrackSummary } from '@squirmy/contracts';
import { useRouter } from 'expo-router';
import { useMemo } from 'react';
import { titleCase } from '../dialogButtons';
import { useRunTrackAction, useTrackActions } from '../library/trackActions';
import { runTrackEntry } from '../native/menuEntries';
import { usePlaybackActions, usePlaybackSpeed, useSessionSelection, useSleepTimer } from '../playback';
import { guestCount, jamFailure } from './jam';
import { nowPlayingMenuEntries } from './playerMenu';
import { PLAYBACK_SPEEDS } from './speed';
import { playbackStatus } from './usePlaybackStatus';
import { usePlayerShown } from './visibility';

/**
 * Now Playing's ⋯ as menu entries and what choosing one does: the song's actions
 * (`nowPlayingMenuEntries`), Listen Together, Playback Devices, then Playback Speed and Sleep Timer, each a submenu
 * with its value under its name while one is set (a speed other than 1×, a timer). The same menu opens from Now Playing and from the queue's song playing.
 */
export function useNowPlayingMenu(track: TrackSummary | null | undefined) {
  const router = useRouter();
  const actions = useTrackActions(track ?? undefined);
  const runAction = useRunTrackAction(false);
  const speed = usePlaybackSpeed();
  // The timer's time left counts down only while Now Playing is open: collapsed, its menus can't
  // open, and two of them (the full and the compact header's) stay mounted.
  const sleep = useSleepTimer(usePlayerShown());
  const playback = usePlaybackActions();
  // This shortcut leaves the iPhone's output button free to open AirPlay on a tap.
  const jam = useSessionSelection(({ session, canJam, detached }) => canJam && !detached ? session.jam ?? null : undefined, Object.is);
  const entries = useMemo(() => nowPlayingMenuEntries(actions, [
    ...jam !== undefined ? [{
      id: 'jam', title: jam ? 'Listening Together' : 'Listen Together', icon: 'person.2.fill',
      subtitle: jam ? titleCase(guestCount(jam)) : 'Share a QR Code or Link',
    }] : [],
    // A tap on the route button opens AirPlay while this device plays. Keep the Squirmy
    // device picker reachable without knowing to hold that button, whichever device plays.
    { id: 'devices', title: 'Playback Devices', icon: 'laptopcomputer.and.iphone' },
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
  ]), [actions, jam, sleep.canSet, sleep.choices, sleep.chosen, sleep.label, sleep.spoken, sleep.timer, speed.available, speed.rate]);
  const select = (id: string) => {
    if (id === 'jam') {
      const open = () => router.push('/listen-together');
      if (jam) return open();
      if (jam === null) void playback.jam({ action: 'start' }).then(reply => {
        if (reply.ok) open();
        else playbackStatus.report({ message: jamFailure(reply.error) });
      });
      return;
    }
    if (id === 'devices') return router.push('/devices');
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
