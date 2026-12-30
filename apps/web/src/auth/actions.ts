import { useDesktop } from '@/desktop/context'
import { ApiError } from '@squirmy/client-core'
import { queryKeys } from '@squirmy/contracts/runtime'
import type { DeleteAccountRequest, User } from '@squirmy/contracts'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useContext } from 'react'
import { forgetPersistedCache, resumePersisting } from '@/api/persist'
import { useApi } from '@/api/services'
import { loadFailure } from '@/components/ui/load-failure'
import type { DeleteAccountProps } from '@/components/settings/DeleteAccountDialog'
import { ExternalSessionContext } from './external-context'
import { setSignedInUser, setSigningOut, setSignOutPending } from './session'

/**
 * Ends this browser's session. The pages kept for the next visit are deleted, then the page
 * reloads at sign-in, which drops the rest from memory: cached data, the socket, the audio engine.
 *
 * When the server can't be reached, this browser signs out all the same, as the iOS app does:
 * sign-in shows at once and says why, and the server is told the next time the app asks it who
 * is signed in. Without a reload, since the page would load to "Can’t reach the server".
 */
export function useLogout(): () => void {
  const api = useApi()
  const desktop = useDesktop()
  const queryClient = useQueryClient()
  const external = useContext(ExternalSessionContext)
  const { mutate } = useMutation({
    // Local sign-out must run even when Query has paused requests until reconnect.
    networkMode: 'always',
    mutationFn: async () => {
      setSigningOut(true)
      // A 401 means the server has ended the session already.
      const reached = await api.auth.logout().then(() => true, (error: unknown) => error instanceof ApiError && error.status === 401)
      await forgetPersistedCache(queryClient.getQueryData<User | null>(queryKeys.me())?.id)
      return reached
    },
    onSuccess: reached => {
      if (desktop) {
        setSigningOut(false)
        resumePersisting()
        void desktop.clearAuthSession()
        return
      }
      if (reached) return window.location.replace('/login')
      setSigningOut(false)
      setSignOutPending(true)
      setSignedInUser(queryClient, null, 'unreachable')
      resumePersisting()
    },
    onError: () => setSigningOut(false),
  })
  return () => {
    if (external?.session) {
      void external.disconnect()
      return
    }
    mutate()
  }
}

/**
 * Deleting the signed-in account: what it asks for, read while the dialog is open, and the
 * deletion. Once the account is gone this browser forgets what it kept of it and sign-in
 * says why it is showing.
 */
export function useAccountDeletion(open: boolean): Pick<DeleteAccountProps, 'deletion' | 'failure' | 'onDelete'> {
  const api = useApi()
  const desktop = useDesktop()
  const queryClient = useQueryClient()
  const deletion = useQuery({ queryKey: [...queryKeys.me(), 'deletion'], queryFn: () => api.auth.deletion(), enabled: open, gcTime: 0 })
  return {
    deletion: deletion.data,
    failure: loadFailure(deletion, 'Couldn’t check what deleting your account needs'),
    onDelete: async (request: DeleteAccountRequest) => {
      const userId = queryClient.getQueryData<User | null>(queryKeys.me())?.id
      // The server closes this browser's socket as it deletes the account: no "session ended" for that.
      setSigningOut(true)
      try {
        await api.auth.deleteAccount(request)
      } catch (error) {
        setSigningOut(false)
        throw error
      }
      await forgetPersistedCache(userId)
      if (desktop) await desktop.clearAuthSession()
      setSignedInUser(queryClient, null, 'deleted')
      resumePersisting()
      setSigningOut(false)
    },
  }
}
