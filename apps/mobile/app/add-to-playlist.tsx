import { useLocalSearchParams } from 'expo-router';
import { AddToPlaylistSheet } from '../src/library/TrackSheets';

/** One song (`trackId`, on `albumId`), or with no `trackId` every song of `albumId`. */
export default function AddToPlaylistRoute() {
  const { trackId, albumId } = useLocalSearchParams<{ trackId?: string; albumId?: string }>();
  return <AddToPlaylistSheet trackId={trackId} albumId={albumId} />;
}
export { TrackSheetError as ErrorBoundary } from '../src/library/TrackSheets';
