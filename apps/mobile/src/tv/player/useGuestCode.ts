import { Alert } from 'react-native';
import { useRef } from 'react';
import { usePlaybackState } from '../../playback';
import { jamFailure } from '../../player/jam';
import { playbackStatus } from '../../player/usePlaybackStatus';
import type { PlayerView } from './model';

export type GuestSession = {
  hosting: boolean;
  /** The session whose code is in the corner: a new link comes with a new id. */
  code: string | undefined;
  start: () => void;
  toggleCode: () => void;
  end: () => void;
};

/**
 * Listen Together from Now Playing. Starting a session puts its QR code in the corner. This Apple
 * TV remembers whether to show the code, so the next session's appears too. Null where a session
 * can't run: an older server, offline, or while this Apple TV plays separately.
 */
export function useGuestCode(view: PlayerView, setView: (view: PlayerView) => void): GuestSession | null {
  const { jam, canJam, detached, actions } = usePlaybackState();
  const busy = useRef(false);
  const run = async (action: 'start' | 'end') => {
    if (busy.current) return false;
    busy.current = true;
    const result = await actions.jam({ action });
    busy.current = false;
    if (!result.ok) playbackStatus.report({ message: jamFailure(result.error) });
    return result.ok;
  };
  const latest = useRef(view);
  latest.current = view;
  const showCode = (code: boolean) => setView({ ...latest.current, code });
  if (!canJam || detached) return null;
  return {
    hosting: Boolean(jam),
    code: view.code ? jam?.id : undefined,
    start: () => void run('start').then(started => { if (started) showCode(true); }),
    toggleCode: () => showCode(!view.code),
    end: () => Alert.alert('End this session?', 'Guests will disconnect and the link will stop working. Your playback and queue stay as they are.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'End session', style: 'destructive', onPress: () => void run('end') },
    ]),
  };
}
