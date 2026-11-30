import { useSignedInApi } from '../account/AccountProvider';
import { useBriefFailures } from '../inlineFeedback';
import { usePlaybackActions } from '../playback';
import { playbackStatus } from '../player/usePlaybackStatus';
import { useStartGuard } from './pending';
import { radioStartingNotice } from './trackActionList';

/**
 * Starts an artist's radio from a menu or a button that does not wait for it (Search's artist
 * menu, the TV's artist page): the player's status line says it is on its way, and that it
 * failed if it does, with the artist's entry saying so for a few seconds (`failed`). A radio
 * already starting is not started again. The phone and the TV alike.
 */
export function useArtistRadio() {
  const api = useSignedInApi();
  const actions = usePlaybackActions();
  const starts = useStartGuard();
  const failures = useBriefFailures<true>();
  return {
    start: (artist: { id: string; name: string }) => {
      if (!api) return;
      failures.drop(artist.id);
      starts.run(artist.id, () => {
        const starting = playbackStatus.report(radioStartingNotice);
        return api.radio.artist(artist.id).then(radio => {
          playbackStatus.withdraw(starting);
          actions.playRadio(radio);
        }, () => {
          failures.fail(artist.id, true);
          playbackStatus.report({ message: `Couldn’t start a radio for ${artist.name}` });
        });
      });
    },
    starting: (id: string) => starts.pending(id),
    failed: (id: string) => failures.failures.has(id),
  };
}
