import { useLocalSearchParams } from 'expo-router';
import { TrackCreditsSheet } from '../src/library/TrackSheets';

export default function TrackCreditsRoute() {
  const { id, albumId } = useLocalSearchParams<{ id: string; albumId?: string }>();
  return <TrackCreditsSheet id={id} albumId={albumId} />;
}
export { TrackSheetError as ErrorBoundary } from '../src/library/TrackSheets';
