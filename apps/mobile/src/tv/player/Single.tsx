import type { QueueEntry } from '@squirmy/contracts';
import { memo, useEffect, useRef, type ComponentRef, type Ref } from 'react';
import { Animated, Pressable, StyleSheet, View } from 'react-native';
import { useTrack } from '../../data/library';
import { Artwork } from '../Artwork';
import { Focusable } from '../Focusable';
import { Menu } from '../Menu';
import { useTrackMenu } from '../menus';
import { tvRadii } from '../theme';
import { coverGeometry, singleTitleWidth } from './model';
import { SongWords } from './SongWords';

const { size: coverSize, centreLeft, toSide } = coverGeometry('single');
/** How far the cover settles while the controls are away. */
const settleBy = 40;
/** Focus lifts the cover toward the viewer; its words step down out of the way. */
const wordsShift = 16;

type Props = {
  entry: QueueEntry;
  /** 0 centred, 1 with a panel open: the cover moves aside. */
  aside: Animated.Value;
  /** 1 while the controls are away: the cover settles lower. */
  settled: Animated.Value;
  panelOpen: boolean;
  /** Whether the remote's press counts, or only wakes the faded controls. */
  awake: () => boolean;
  onPlayPause: () => void;
  /** The cover's focusable view, for the focus guide that leads up to it from the controls. */
  coverRef?: Ref<ComponentRef<typeof Pressable>>;
};

/**
 * Focused, Now Playing's default layout, as the web's Now Playing: the song playing alone,
 * centred, larger than the carousel's covers, with its title and artist under it. Selecting the
 * cover plays and pauses; holding the click opens the song's menu. It is one view for every
 * song, so a new song's cover crossfades over the last one's (`crossfade`) instead of
 * flashing its placeholder.
 */
export const Single = memo(function Single({ entry, aside, settled, panelOpen, awake, onPlayPause, coverRef }: Props) {
  const track = useTrack(entry.trackId, entry.albumId);
  const menu = useTrackMenu(track);
  const shift = useRef(new Animated.Value(0)).current;
  useEffect(() => () => shift.stopAnimation(), [shift]);
  const title = track?.title ?? '';
  // Centred, a long title may run wider than the cover; beside a panel it keeps to the cover's width.
  const wordsWidth = panelOpen ? coverSize : singleTitleWidth;
  return <Animated.View pointerEvents="box-none" style={[styles.frame, {
    transform: [
      { translateX: aside.interpolate({ inputRange: [0, 1], outputRange: [0, toSide] }) },
      { translateY: settled.interpolate({ inputRange: [0, 1], outputRange: [0, settleBy] }) },
    ],
  }]}>
    <Menu actions={menu.actions} onAction={menu.onAction} title={title}>
      <Focusable
        ref={coverRef}
        accessibilityLabel={['Now playing', title, track?.artistCredit].filter(Boolean).join(', ')}
        accessibilityHint="Plays or pauses"
        focusable={!panelOpen}
        onPress={() => { if (awake()) onPlayPause(); }}
        scale={1}
        shadow={false}
        onFocusChange={focused => Animated.spring(shift, { toValue: focused ? wordsShift : 0, speed: 18, bounciness: 2, useNativeDriver: true }).start()}
        style={styles.cover}
      >
        <Artwork artwork={track?.album?.artwork} size={coverSize} radius={tvRadii.playerCover} crossfade dim={entry.state === 'failed'} />
      </Focusable>
    </Menu>
    <View pointerEvents="none" style={[styles.wordsBox, { width: wordsWidth, left: (coverSize - wordsWidth) / 2 }]}>
      <Animated.View style={{ transform: [{ translateY: shift }] }}>
        <SongWords track={track} current />
      </Animated.View>
    </View>
  </Animated.View>;
});

const styles = StyleSheet.create({
  frame: { position: 'absolute', left: centreLeft, top: 150, width: coverSize },
  cover: { width: coverSize, height: coverSize },
  wordsBox: { position: 'absolute', top: coverSize + 16 },
});
