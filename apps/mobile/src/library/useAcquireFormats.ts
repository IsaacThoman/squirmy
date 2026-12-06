import { canFetch, type Viewer } from '@squirmy/client-core';
import { queryKeys, type AlbumDetail, type AudioTier } from '@squirmy/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useSignedInApi } from '../account/AccountProvider';
import { announce } from '../inlineFeedback';
import { acquireFormatFailure, formatOption, type FormatOption } from './acquireFormats';
import type { RowAction } from './BrowseControls';
import { useStartGuard } from './pending';

const fetching = (label: string) => `Fetching ${label}…`;
const requested = (label: string) => `${label} requested.`;

/** The picker and its album-page feedback, shared by iOS and Apple TV. */
export function useAcquireFormats(album: Pick<AlbumDetail, 'id' | 'canAcquireFormats'> | undefined, viewer: Viewer | null | undefined) {
  const api = useSignedInApi();
  const queryClient = useQueryClient();
  const start = useStartGuard();
  const [openAlbum, setOpenAlbum] = useState<string | null>(null);
  const albumId = album?.id ?? '';
  const canChoose = Boolean(api && album?.canAcquireFormats && canFetch(viewer));
  const open = canChoose && openAlbum === albumId;
  const formats = useQuery({
    queryKey: queryKeys.albumFormats(albumId),
    queryFn: () => api!.acquisition.albumFormats(albumId),
    enabled: open,
    staleTime: 30_000,
    retry: false,
  });
  const request = useMutation({
    mutationFn: ({ id, tier }: { id: string; tier: AudioTier; label: string }) =>
      api!.acquisition.acquireAlbum(id, { origin: 'library', tier }),
    onMutate: ({ label }) => announce(fetching(label)),
    onSuccess: (_response, { label }) => announce(requested(label)),
    onError: (error, { label }) => announce(acquireFormatFailure(label, error)),
    onSettled: (_response, _error, { id }) => { void queryClient.invalidateQueries({ queryKey: queryKeys.album(id) }); },
  });

  const close = () => setOpenAlbum(null);
  const pending = start.pending(albumId);
  const action: RowAction | undefined = canChoose ? {
    title: 'Get another format…', icon: 'arrow.down.circle',
    onPress: () => setOpenAlbum(albumId),
  } : undefined;
  const status = request.variables?.id === albumId
    ? pending || request.isPending ? fetching(request.variables.label)
      : request.isSuccess ? requested(request.variables.label) : acquireFormatFailure(request.variables.label, request.error)
    : null;

  const select = (option: FormatOption) => {
    if (!open || option.disabled) return;
    start.run(albumId, () => {
      close();
      return request.mutateAsync({ id: albumId, tier: option.tier, label: option.label });
    });
  };
  return {
    action, status,
    picker: {
      open, close, select,
      loading: formats.isPending || (formats.isError && formats.isFetching),
      failed: formats.isError,
      options: formats.data?.items.map(format => formatOption(format, pending || formats.isFetching)) ?? [],
      retry: () => void formats.refetch(),
    },
  };
}
