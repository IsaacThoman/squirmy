import { Platform } from 'react-native';
import { nativePlayingBars } from '../../modules/audio-engine';
import { usePlayerCovers } from '../player/visibility';

/** Null in a build without the native module (Expo Go). */
const Bars = nativePlayingBars();

/**
 * The bars beside the song playing, in a list: six capsules dancing to the music, low notes on
 * the left (`PlayingBarsView` in the audio engine module, which reads what the engine plays).
 * Still at uneven heights while it is paused, and under Reduce Motion. On iOS and tvOS it is a
 * SwiftUI view, for an `@expo/ui` tree; on Android a native view. Hidden from VoiceOver, since
 * the row says it plays. Under Now Playing, which leaves the screens behind it mounted, they
 * hold still and draw nothing until it starts to close.
 */
export function PlayingBars({ playing, color, scale = 1 }: { playing: boolean; color: string; scale?: number }) {
  // SwiftUI sizes its view itself; React Native lays out Android's only by its style.
  const style = Platform.OS === 'android' ? { width: 25 * scale, height: 14 * scale } : undefined;
  const covered = usePlayerCovers();
  return Bars ? <Bars playing={playing} color={color} scale={scale} covered={covered} style={style} /> : null;
}
