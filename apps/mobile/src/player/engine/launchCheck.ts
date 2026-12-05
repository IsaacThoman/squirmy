import { File, Paths } from 'expo-file-system';
import NativeAudio from '../../../modules/audio-engine';
import { startEngine } from '.';

/** Written to the app's documents folder; `.github/scripts/launch-check.sh` waits for it. */
export const launchCheckFile = 'launch-check.json';

/**
 * CI's launch smoke test opens the iOS and tvOS apps in a simulator with `-SquirmyLaunchCheck`
 * and no server. The engine is otherwise started at sign-in, so the app starts it at once here
 * (`startEngine`, as sign-in does) and writes which engine runs. An engine that deadlocks or
 * crashes as it starts never writes the file, and the job fails. Without the argument this does
 * nothing.
 */
export function runLaunchCheck(): void {
  const native = NativeAudio;
  if (!native?.launchCheck) return;
  void startEngine().then(started => {
    const engine = started ? 'native' : 'failed';
    const state = started ? native.getStatus().state : null;
    new File(Paths.document, launchCheckFile).writeSync(JSON.stringify({ engine, state }));
  });
}
