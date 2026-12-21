import type { TrackSummary } from '@squirmy/contracts';
import { memo, useState, type ComponentRef, type Ref } from 'react';
import type { Pressable } from 'react-native';
import { useCanPlay } from '../downloads/DownloadsProvider';
import { usePlaybackActions } from '../playback';
import { Lockup } from './Lockup';
import { Menu } from './Menu';
import { useOpenPage, useTrackMenu } from './menus';

/**
 * A song as a cover in a shelf (Home's song rows, an album's Similar songs). As a song's row
 * does on the phone, choosing the one playing (or paused) restarts it from the beginning, and
 * one that can't play opens its album.
 */
export const SongTile = memo(function SongTile({ focusRef, track, onPlay }: { focusRef?: Ref<ComponentRef<typeof Pressable>>; track: TrackSummary; onPlay: () => void }) {
  const playable = useCanPlay(track);
  const { restartIfCurrent } = usePlaybackActions();
  const openPage = useOpenPage();
  const [focused, setFocused] = useState(false);
  const { actions, onAction } = useTrackMenu(track, { playlists: focused ? 'deferred' : false });
  const press = () => {
    if (playable && restartIfCurrent(track.id)) return;
    if (playable) onPlay();
    else if (track.album) openPage('album', track.album.id);
  };
  return <Menu actions={actions} onAction={onAction} title={track.title}>
    <Lockup focusRef={focusRef} artwork={track.album?.artwork} title={track.title} subtitle={track.artistCredit} explicit={track.explicit ?? false}
      dim={!playable} onFocusChange={setFocused} onPress={press} />
  </Menu>;
});
