import type { CustomMixRun, MixSummary } from '@squirmy/contracts';
import * as Haptics from 'expo-haptics';
import { useCallback, useState } from 'react';
import { Platform } from 'react-native';
import { loadFailure } from '../data/errors';
import { useCustomMixActions } from '../data/library';
import { showAlert } from '../dialog';
import { playbackStatus } from '../player/usePlaybackStatus';
import { runChoice } from './mixActions';

type Mix = Pick<MixSummary, 'id' | 'name'>;

/**
 * What a mix's menus run, on its page, its tile and the TV: each waits for the server and says
 * how it went in the player's status line (the app has no toasts). `busy` names the mix a
 * command is still running for, so its button shows a spinner and taps meanwhile are ignored.
 */
export function useMixCommands() {
  const actions = useCustomMixActions();
  const [busy, setBusy] = useState<string | null>(null);
  const failed = (what: string) => (error: unknown) => {
    if (!actions.isCurrentSession()) return;
    const { connection, description } = loadFailure(error);
    playbackStatus.report({ message: what, detail: connection ? 'Check your connection to the server.' : description });
  };
  const running = useCallback(<T,>(mix: Mix, work: () => Promise<T>): Promise<T | undefined> => {
    setBusy(mix.id);
    return work().finally(() => setBusy(current => (current === mix.id ? null : current)));
  }, []);
  const done = (message: string, detail: string, action?: { label: string; run: () => void }) => {
    if (!actions.isCurrentSession()) return;
    if (!Platform.isTV) void Promise.resolve(Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)).catch(() => undefined);
    playbackStatus.report({ message, detail, ...action && { action } });
  };

  return {
    busy,
    /** Makes the mix again now, with fresh picks. */
    refresh: (mix: Mix) => {
      if (busy) return;
      void running(mix, () => actions.refresh(mix.id)).then(
        refreshed => refreshed && done('Refreshed', refreshed.name),
        failed(`Couldn’t refresh “${mix.name}”`),
      );
    },
    /** Saves the mix's songs as a playlist that stays as it is; `open` opens it from the status line. */
    snapshot: (mix: Mix, open?: (playlistId: string) => void) => {
      if (busy) return;
      void running(mix, () => actions.snapshot(mix.id)).then(
        playlist => playlist && done('Saved as a playlist', playlist.name, open && { label: 'Open', run: () => { if (actions.isCurrentSession()) open(playlist.id); } }),
        failed(`Couldn’t save “${mix.name}” as a playlist`),
      );
    },
    /** Asks, then puts back a past run of the mix. */
    restore: (mix: Mix, run: CustomMixRun) => {
      const { title } = runChoice(run);
      showAlert(`Restore the run of ${title}?`, `“${mix.name}” goes back to those ${run.trackCount} songs.`, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Restore', onPress: () => void running(mix, () => actions.restore(mix.id, run.id)).then(
          restored => restored && done('Restored', restored.name),
          failed(`Couldn’t restore “${mix.name}”`),
        ) },
      ]);
    },
    /** Asks, then deletes the mix; `onDeleted` runs once the server has (the page goes back). */
    remove: (mix: Mix, onDeleted?: () => void) => {
      showAlert(`Delete “${mix.name}”?`, 'This can’t be undone.', [
        { text: 'Cancel', style: 'cancel' },
        { text: Platform.OS === 'android' ? 'Delete' : 'Delete Mix', style: 'destructive', onPress: () => void running(mix, () => actions.remove(mix.id)).then(
          () => { if (actions.isCurrentSession()) onDeleted?.(); },
          failed(`Couldn’t delete “${mix.name}”`),
        ) },
      ]);
    },
  };
}
