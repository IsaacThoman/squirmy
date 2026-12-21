import { isDesktopRuntime } from '@/lib/desktop'
import { queryKeys } from '@squirmy/contracts/runtime'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useSetupStatus } from '@/auth/session'
import { useApi } from './services'

/** The server's error codes for a library folder path; forms show them on the folder field. */
export const rootPathErrors = {
  relative_path: 'path',
  not_a_directory: 'path',
  path_not_found: 'path',
  permission_denied: 'path',
  duplicate_root: 'path',
  nested_root: 'path',
}

/** Lists a directory on the server for the folder picker; its home directory without a path. */
export function useFolderListing(path: string | undefined, enabled = true) {
  const api = useApi()
  return useQuery({
    queryKey: [...queryKeys.admin(), 'fs', path ?? null],
    queryFn: () => api.admin.directories({ path }),
    enabled,
    retry: false,
  })
}

/**
 * Offers a native OS folder picker when running locally against a supervised desktop server.
 * Resolves to `{ onPickNative, pickingNative }` ready to spread onto `FolderPicker`.
 */
export function useNativeFolderPicker(onBrowse: (path: string) => void) {
  const api = useApi()
  const supervised = useSetupStatus().data?.supervised && !isDesktopRuntime()
  const hostStatus = useQuery({
    queryKey: [...queryKeys.admin(), 'host', 'status'],
    queryFn: () => api.admin.hostStatus(),
    enabled: supervised,
    staleTime: 30_000,
    retry: false,
  })
  const pick = useMutation({
    mutationFn: () => api.admin.hostPickFolder({ title: 'Choose music folder' }),
    meta: { inline: true },
  })
  const canPickNative = supervised && Boolean(hostStatus.data?.isLocalClient)
  const onPickNative = canPickNative
    ? async () => {
        const result = await pick.mutateAsync()
        if (!result.cancelled && result.path) onBrowse(result.path)
      }
    : undefined
  return { onPickNative, pickingNative: pick.isPending, checkingNative: supervised && hostStatus.isPending }
}
