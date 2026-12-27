import { useInfiniteQuery } from '@tanstack/react-query';
import { queryKeys } from '@squirmy/contracts/runtime';
import { useAccount, useSignedInApi } from './AccountProvider';

export function useUploads(enabled = true) {
  const api = useSignedInApi();
  return useInfiniteQuery({
    queryKey: queryKeys.uploads(),
    queryFn: ({ pageParam }) => api!.uploads.list({ cursor: pageParam, limit: 50 }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextCursor ?? undefined,
    enabled: Boolean(api) && enabled,
  });
}

export function useShowsUploads(enabled: boolean): boolean {
  const { state } = useAccount();
  const mayUpload = state.status === 'signedIn' && (state.user.role === 'admin' || state.user.canUpload);
  const uploads = useUploads(enabled && !mayUpload);
  return enabled && (mayUpload || uploads.data?.pages.some(page => page.items.length > 0) === true);
}
