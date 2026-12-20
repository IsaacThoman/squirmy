import { canFetch, type Viewer } from '@squirmy/client-core';
import type { AlbumDetail } from '@squirmy/contracts';
import { queryKeys } from '@squirmy/contracts/runtime';
import { useQuery } from '@tanstack/react-query';
import { useSignedInApi } from '../account/AccountProvider';

/**
 * Loads the formats an album can be acquired in from active providers so the album's native
 * format menu already has on-demand options populated when opened.
 */
export function useAlbumFormats(
  album: Pick<AlbumDetail, 'id' | 'canAcquireFormats'> | undefined,
  viewer: Viewer | null | undefined,
) {
  const api = useSignedInApi();
  const albumId = album?.id ?? '';
  const enabled = Boolean(api && album?.canAcquireFormats && canFetch(viewer));

  return useQuery({
    queryKey: queryKeys.albumFormats(albumId),
    queryFn: () => api!.acquisition.albumFormats(albumId),
    enabled,
    staleTime: 60_000,
    retry: false,
  });
}
