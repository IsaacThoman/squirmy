import { useEffect, useState } from 'react'
import type { PlayerStatus, PlayerStatusAction } from '@/player/status'

/**
 * Undo belongs to a particular queue edit, not the transport. The two local
 * renderers share only a short-lived action ID. The callback stays in main.
 */
const channelName = 'squirmy.desktop.player-notice'
type Offer = { id: string; label: string; message: string }

export function useShareNoticeAction(status?: PlayerStatus | null) {
  useEffect(() => {
    const action = status?.action
    if (!action || typeof BroadcastChannel === 'undefined') return
    const channel = new BroadcastChannel(channelName)
    const offer: Offer = { id: crypto.randomUUID(), label: action.label, message: status.message }
    const publish = () => channel.postMessage(offer)
    let available = true
    channel.onmessage = ({ data }) => {
      if (!available) return
      if (data === 'read') publish()
      if (data === offer.id) {
        available = false
        channel.postMessage(null)
        action.run()
      }
    }
    publish()
    return () => {
      channel.postMessage(null)
      channel.close()
    }
  }, [status])
}

export function useMiniNoticeAction(message?: string | null): PlayerStatusAction | undefined {
  const [offer, setOffer] = useState<(Offer & PlayerStatusAction) | null>(null)
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return
    const channel = new BroadcastChannel(channelName)
    channel.onmessage = ({ data }: MessageEvent<Offer | null>) => {
      setOffer(data && { ...data, run: () => channel.postMessage(data.id) })
    }
    channel.postMessage('read')
    return () => channel.close()
  }, [])
  return offer && offer.message === message ? offer : undefined
}
