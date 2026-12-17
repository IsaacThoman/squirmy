import { useRef } from 'react';
import { useTVEventHandler } from 'react-native';
import { useCurrentTrackId, usePlaybackActions } from '../../playback';
import { triggerFocusPlay } from '../appearance';

/** A press can arrive as its down and its up; one toggle per press. */
const pressGapMs = 300;

/**
 * The Siri Remote's play/pause button plays and pauses anywhere in the app, as it does in the
 * system's music app. Now Playing's own controls handle the rest of the remote.
 */
export function RemoteTransport() {
  const actions = usePlaybackActions();
  // The session entry exists even while its metadata is loading or playback is paused.
  const current = useCurrentTrackId();
  const latest = useRef({ actions, current });
  latest.current = { actions, current };
  const last = useRef(0);
  useTVEventHandler(event => {
    if (event.eventType !== 'playPause') return;
    const now = Date.now();
    if (now - last.current < pressGapMs) return;
    last.current = now;
    if (!latest.current.current && triggerFocusPlay()) return;
    latest.current.actions.playPause();
  });
  return null;
}
