import { useState } from 'react'
import { useMediaQuery } from '@/lib/use-media-query'
import type { Player } from '@/player/player-context'
import { jamError } from './listen-together'
import { useVisualizerPreference } from './use-visualizer-preference'

/**
 * The guests' QR code in the corner of full screen. This browser remembers the choice, so the
 * screen in the living room shows the next session's code too. `jam` is the session whose code is up.
 */
export function useGuestCode({ state, controls }: Player, tv: boolean) {
  const [wanted, setWanted] = useVisualizerPreference('guestCode')
  // The code stands beside the controls, where a portrait screen has no room.
  const fits = useMediaQuery('(orientation: landscape)') && tv
  const [starting, setStarting] = useState(false)
  const available = fits && Boolean(state.canJam) && !state.detached
  const hosting = Boolean(state.jam)
  const start = async () => {
    if (starting) return
    setStarting(true)
    const result = await controls.jam({ action: 'start' })
    setStarting(false)
    if (result.ok) setWanted('on')
    else controls.tell({ message: jamError(result), tone: 'error' })
  }
  return {
    available, hosting,
    jam: available && wanted ? state.jam : undefined,
    toggle: () => {
      if (hosting) setWanted(wanted ? null : 'on')
      else void start()
    },
  }
}
