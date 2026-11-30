import type { TrackSummary } from '@squirmy/contracts';
import { useCanPlay } from '../downloads/DownloadsProvider';
import { usePlaybackActions } from '../playback';
import { Lockup } from './Lockup';
import { Menu } from './Menu';
import { useOpenPage, useTrackMenu } from './menus';

/**
 * A song as a cover in a shelf (Home's song rows, an album's Similar songs). As a song's row
 * does on the phone, choosing the one playing (or paused) pauses or resumes it rather than
 * starting it over, and one that can't play opens its album.
 */
export function SongTile({ track, onPlay }: { track: TrackSummary; onPlay: () => void }) {
  const playable = useCanPlay(track);
  const { toggleIfCurrent } = usePlaybackActions();
  const openPage = useOpenPage();
  const { actions, onAction } = useTrackMenu(track);
  const press = () => {
    if (toggleIfCurrent(track.id)) return;
    if (playable) onPlay();
    else if (track.album) openPage('album', track.album.id);
  };
  return <Menu actions={actions} onAction={onAction} title={track.title}>
    <Lockup artwork={track.album?.artwork} title={track.title} subtitle={track.artistCredit} explicit={track.explicit ?? false}
      dim={!playable} onPress={press} />
  </Menu>;
}
