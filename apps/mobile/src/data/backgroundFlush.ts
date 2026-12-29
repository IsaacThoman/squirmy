import { AppState } from 'react-native';
import { getCarPlayState, subscribeCarPlay } from '../carplay/state';

/**
 * A locked phone may already be in the background when CarPlay goes away. Flush on
 * disconnect too, since playback can keep changing while another car app is in front.
 */
export function onBackgroundFlush(flush: () => void): () => void {
  const app = AppState.addEventListener('change', status => {
    if (status !== 'active') flush();
  });
  let previous = getCarPlayState();
  const stopCarPlay = subscribeCarPlay(() => {
    const next = getCarPlayState();
    if ((previous.active && !next.active) || (previous.connected && !next.connected)) flush();
    previous = next;
  });
  return () => {
    stopCarPlay();
    app.remove();
  };
}
