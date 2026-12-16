import type { JamResult } from '@squirmy/client-core'
import { createContext, useContext } from 'react'

/** Opens the Listen together dialog from anywhere under `ListenTogetherProvider`. */
export const JamDialogContext = createContext<(() => void) | null>(null)

/** Null outside the provider (a fixture rendering the player alone), where nothing offers it. */
export function useOpenJam(): (() => void) | null {
  return useContext(JamDialogContext)
}

/** What a refused jam request says. */
export function jamError(result: Extract<JamResult, { ok: false }>): string {
  switch (result.error) {
    case 'offline': return 'Can’t do that while offline.'
    case 'unsupported': return 'Update your Squirmy server to let guests control playback.'
    case 'timeout': return 'The server didn’t answer. Try again.'
    case 'rate_limited': return 'Wait a moment and try again.'
    case 'not_in_jam': return 'That listening session has ended.'
    case 'jam_detached': return 'This tab plays separately. Rejoin your other devices first.'
    default: return 'Something went wrong. Try again.'
  }
}
