import { useLocalSearchParams } from 'expo-router';
import { NamePlaylistSheet } from '../src/library/TrackSheets';

export default function NamePlaylistRoute() {
  const { mode, id, name, trackId, albumId } = useLocalSearchParams<{ mode: 'create' | 'rename'; id?: string; name?: string; trackId?: string; albumId?: string }>();
  return <NamePlaylistSheet mode={mode} id={id} name={name} trackId={trackId} albumId={albumId} />;
}
export { TrackSheetError as ErrorBoundary } from '../src/library/TrackSheets';
