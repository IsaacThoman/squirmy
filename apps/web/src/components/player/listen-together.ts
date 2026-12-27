import type { JamResult } from '@squirmy/client-core'
import { queryKeys } from '@squirmy/contracts/runtime'
import { useQuery } from '@tanstack/react-query'
import { createContext, useContext } from 'react'
import { useApi } from '@/api/services'
import { isDesktopRuntime } from '@/lib/desktop'

/** Opens the Listen together dialog from anywhere under `ListenTogetherProvider`. */
export const JamDialogContext = createContext<(() => void) | null>(null)

/** Null outside the provider (a fixture rendering the player alone), where nothing offers it. */
export function useOpenJam(): (() => void) | null {
  return useContext(JamDialogContext)
}

/** The host's secret link, kept only while something shows it. A new link comes with a new session id, and so a new query. */
export function useJamLink(id: string) {
  const api = useApi()
  return useQuery({ queryKey: queryKeys.jamLink(id), queryFn: () => api.sessions.jamLink(), retry: false, gcTime: 0 })
}

/** What a refused jam request says. */
export function jamError(result: Extract<JamResult, { ok: false }>): string {
  switch (result.error) {
    case 'offline': return 'Can’t do that while offline.'
    case 'unsupported': return 'Update your Squirmy server to let guests control playback.'
    case 'timeout': return 'The server didn’t answer. Try again.'
    case 'rate_limited': return 'Wait a moment and try again.'
    case 'not_in_jam': return 'That listening session has ended.'
    case 'jam_detached': return isDesktopRuntime() ? 'You’re playing separately here. Rejoin your other devices first.' : 'This tab plays separately. Rejoin your other devices first.'
    default: return 'Something went wrong. Try again.'
  }
}
