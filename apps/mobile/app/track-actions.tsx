import { useLocalSearchParams } from 'expo-router';
import { TrackActionSheet } from '../src/SessionSheets';

export default function TrackActionsRoute() {
  const { id, albumId, playlistId, itemId, recent } = useLocalSearchParams<{ id: string; albumId?: string; playlistId?: string; itemId?: string; recent?: string }>();
  return <TrackActionSheet id={id} albumId={albumId} playlistId={playlistId} itemId={itemId} recent={recent === '1'} />;
}
export { SheetError as ErrorBoundary } from '../src/ScreenError';
