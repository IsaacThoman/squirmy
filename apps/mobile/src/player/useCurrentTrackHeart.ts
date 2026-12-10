import { useCallback, useMemo } from 'react';
import { useLibraryActions, useLiked, useLikeFailure } from '../data/library';
import { heartButton, type HeartButton } from '../library/heart';
import { useCurrentTrack } from '../playback';
import { selectionFeedback } from './design';

/**
 * The playing song's heart, shared by Now Playing and the mini-player so both show the same
 * state. `toggle` does nothing until the song's details load.
 */
export function useCurrentTrackHeart(): { heart: HeartButton; toggle: () => void } {
  const track = useCurrentTrack();
  const { setLiked } = useLibraryActions();
  const liked = useLiked('track', track?.id, track?.liked);
  const failed = useLikeFailure('track', track?.id);
  const title = track?.title ?? '';
  const heart = useMemo(() => heartButton(liked, title, failed), [failed, liked, title]);
  const toggle = useCallback(() => {
    if (!track) return;
    selectionFeedback();
    setLiked('track', track.id, !liked, track.title);
  }, [liked, setLiked, track]);
  return useMemo(() => ({ heart, toggle }), [heart, toggle]);
}
