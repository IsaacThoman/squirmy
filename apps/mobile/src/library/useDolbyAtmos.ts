import { ApiError, canFetch, type Viewer } from '@squirmy/client-core';
import { queryKeys, type AlbumDetail } from '@squirmy/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useSignedInApi } from '../account/AccountProvider';
import { announce } from '../inlineFeedback';
import type { RowAction } from './BrowseControls';
import { useStartGuard } from './pending';

const requesting = 'Fetching Dolby Atmos…';
const requested = 'Dolby Atmos requested.';

function requestFailure(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'not_available') return 'Dolby Atmos isn’t available for this album.';
    if (error.code === 'already_available') return 'Dolby Atmos is already on the server.';
  }
  return 'Couldn’t fetch Dolby Atmos. Try again.';
}

/** The album page's request and inline feedback, shared by iOS and Apple TV. */
export function useDolbyAtmos(album: Pick<AlbumDetail, 'id' | 'dolbyAtmosAvailable'> | undefined, viewer: Viewer | null | undefined) {
  const api = useSignedInApi();
  const queryClient = useQueryClient();
  const start = useStartGuard();
  const request = useMutation({
    mutationFn: (id: string) => api!.acquisition.acquireAlbum(id, { origin: 'library', spatial: 'dolby_atmos' }),
    onMutate: () => announce(requesting),
    onSuccess: () => announce(requested),
    onError: error => announce(requestFailure(error)),
    onSettled: (_response, _error, id) => { void queryClient.invalidateQueries({ queryKey: queryKeys.album(id) }); },
  });

  const action: RowAction | undefined = api && album?.dolbyAtmosAvailable && canFetch(viewer) && !start.pending(album.id) ? {
    title: 'Get Dolby Atmos', icon: 'arrow.down.circle',
    onPress: () => { start.run(album.id, () => request.mutateAsync(album.id)); },
  } : undefined;
  const status = album && request.variables === album.id
    ? request.isPending ? requesting : request.isSuccess ? requested : requestFailure(request.error)
    : null;
  return { action, status };
}
