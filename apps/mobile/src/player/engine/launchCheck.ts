import { File, Paths } from 'expo-file-system';
import NativeAudio from '../../../modules/audio-engine';
import { runningEngine } from '.';

/** Written to the app's documents folder; `.github/scripts/launch-check.sh` waits for it. */
export const launchCheckFile = 'launch-check.json';

/**
 * CI's launch smoke test opens the iOS and tvOS apps in a simulator with `-SquirmyLaunchCheck`
 * and no server. The engine is otherwise made only for the first song after sign-in, so the
 * app starts it at once here, the way playback does, and writes which engine runs. An engine
 * that deadlocks or crashes as it starts never writes the file, and the job fails. Without the
 * argument this does nothing.
 */
export function runLaunchCheck(): void {
  if (!NativeAudio?.launchCheck) return;
  const engine = runningEngine();
  const state = engine === 'native' ? NativeAudio.getStatus().state : null;
  new File(Paths.document, launchCheckFile).writeSync(JSON.stringify({ engine, state }));
}
