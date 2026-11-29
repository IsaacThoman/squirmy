import type { MixDetail, PlaybackContext, TrackSummary } from '@squirmy/contracts';
import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { usePlaybackActions } from '../../playback';
import { compactCardHeight, SongCard } from '../screens/ResultCard';
import { Shelf } from '../Shelf';
import { similarRows, similarShelf } from './collectionHeader';
import { SeeAllTile } from './SeeAllTile';

const cardWidth = 560;
const rowGap = 40;
const columnHeight = compactCardHeight * similarRows + rowGap * (similarRows - 1);

/**
 * The end of an album page: the first songs of its Similar songs mix, from other albums, as
 * compact song cards in columns along a shelf, as an artist's top songs are, then See All for
 * the mix's page. A song plays the whole mix from there; holding the click opens its menu.
 */
export function SimilarSongs({ mix, albumId, onSeeAll }: { mix: MixDetail; albumId: string; onSeeAll: () => void }) {
  const { playTracks, toggleIfCurrent } = usePlaybackActions();
  const items = useMemo(() => similarShelf(mix, albumId), [albumId, mix]);
  const context = useMemo((): PlaybackContext => ({ type: 'mix', id: mix.id, title: mix.name }), [mix.id, mix.name]);
  const play = (track: TrackSummary) => {
    // The song playing (or paused) pauses or resumes rather than starting over, as its row does.
    if (!toggleIfCurrent(track.id)) playTracks(mix.tracks, { start: mix.tracks.indexOf(track), context });
  };
  return <Shelf title="Similar songs" items={items} keyOf={item => item.key}
    render={item => item.kind === 'songs'
      ? <View style={styles.column}>
        {item.tracks.map(track => <SongCard key={track.id} track={track} compact width={cardWidth} subtitle={track.artistCredit}
          onPress={() => play(track)} />)}
      </View>
      : <SeeAllTile size={200} height={columnHeight} onPress={onSeeAll} />} />;
}

const styles = StyleSheet.create({
  column: { gap: rowGap },
});
