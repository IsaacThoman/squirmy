import type { AlbumPlaybackProps } from './AlbumButtons';

export type PlayButtonsState = {
  /** Something in the collection plays for this viewer. */
  plays: boolean;
  /** Its songs are on their way: the buttons keep their place, disabled, so the rows don't move when they come. */
  awaiting?: boolean;
  /** How the collection stands in the session (`useCollectionPlayback`). */
  playback: 'playing' | 'paused' | null;
  /** The rest of a long list is loading before it plays. */
  busy?: 'play' | 'shuffle' | null;
};

/**
 * Play and Shuffle under a collection page's header, the same on iOS and Android and as on web:
 * Play is Pause while the collection plays and goes on from where it was once paused; Shuffle
 * always starts it again. None when nothing on it plays.
 */
export function playButtons({ plays, awaiting = false, playback, busy = null }: PlayButtonsState, run: {
  play: (shuffle: boolean) => void; resume: () => void; pause: () => void;
}): AlbumPlaybackProps['actions'] {
  if (!plays && !awaiting) return [];
  const disabled = !plays;
  const onPress = playback === 'playing' ? run.pause : playback === 'paused' ? run.resume : () => run.play(false);
  return [
    { ...playback === 'playing' ? { label: 'Pause', symbol: 'pause.fill' } : { label: 'Play', symbol: 'play.fill' }, main: true, disabled, busy: busy === 'play', onPress },
    { label: 'Shuffle', symbol: 'shuffle', disabled, busy: busy === 'shuffle', onPress: () => run.play(true) },
  ];
}
