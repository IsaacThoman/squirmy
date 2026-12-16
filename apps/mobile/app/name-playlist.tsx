import { queryKeys, type ArtistDetail, type ArtistSongs } from '@squirmy/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { useCloseOwnSheet } from '../src/closeSheet';
import { splitId } from '../src/library/pageIds';
import { NamePlaylistSheet } from '../src/library/TrackSheets';

export default function NamePlaylistRoute() {
  const { mode, id, name, trackId, albumId, artistSongs } = useLocalSearchParams<{ mode: 'create' | 'rename'; id?: string; name?: string; trackId?: string; albumId?: string; artistSongs?: string }>();
  const client = useQueryClient();
  const close = useCloseOwnSheet();
  // Freeze the list the listener opened, even if a play or heart changes it while they name it.
  const [initialTracks] = useState(() => {
    if (!artistSongs) return;
    const [kind, artistId] = splitId(artistSongs);
    if (kind === 'top') return client.getQueryData<ArtistDetail>(queryKeys.artist(artistId))?.topTracks;
    if (kind === 'liked' || kind === 'most-listened') return client.getQueryData<ArtistSongs>(queryKeys.artistSongs(artistId, kind))?.tracks;
  });
  const missing = Boolean(artistSongs && !initialTracks?.length);
  useEffect(() => { if (missing) close(); }, [close, missing]);
  if (missing) return null;
  return <NamePlaylistSheet mode={mode} id={id} name={name} trackId={trackId} albumId={albumId} initialTracks={initialTracks} />;
}
export { TrackSheetError as ErrorBoundary } from '../src/library/TrackSheets';
