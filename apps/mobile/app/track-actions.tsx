import { useLocalSearchParams } from 'expo-router';
import { TrackActionSheet } from '../src/library/TrackSheets';

export default function TrackActionsRoute() {
  const { id, albumId, playlistId, itemId, from } = useLocalSearchParams<{ id: string; albumId?: string; playlistId?: string; itemId?: string; from?: string }>();
  return <TrackActionSheet id={id} albumId={albumId} playlistId={playlistId} itemId={itemId} nowPlaying={from === 'nowPlaying'} />;
}
export { TrackSheetError as ErrorBoundary } from '../src/library/TrackSheets';
