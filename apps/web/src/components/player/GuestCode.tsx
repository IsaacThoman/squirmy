import { guestCodeColors, guestCodeShape } from '@squirmy/client-core/guest-code'
import type { Artwork } from '@squirmy/contracts'
import { QrCode } from 'lucide-react'
import { useMemo } from 'react'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { useJamLink } from './listen-together'
import type { useGuestCode } from './use-guest-code'

/** Full screen's button for the code in its corner. Without a session to join, it starts one. */
export function GuestCodeButton({ code }: { code: ReturnType<typeof useGuestCode> }) {
  if (!code.available) return null
  const label = !code.hosting ? 'Listen together' : code.jam ? 'Hide guest QR code' : 'Show guest QR code'
  return (
    <IconButton label={label} pressed={Boolean(code.jam)} onClick={code.toggle} className="text-foreground pointer-coarse:size-11">
      <QrCode />
    </IconButton>
  )
}

/**
 * The code guests scan from across the room, set as a small cover: the big cover's corner and
 * shadow, the playing cover's colour, and its words where a title and artist go.
 */
export function GuestCode({ id, artwork }: { id: string; artwork: Artwork | null }) {
  const link = useJamLink(id)
  const url = link.data?.url
  const shape = useMemo(() => url && guestCodeShape(url), [url])
  const { ink, paper } = guestCodeColors(artwork?.color)
  if (link.isError) {
    return (
      <div className="now-playing-code">
        <p role="alert" className="text-sm">Couldn’t load the QR code.</p>
        <Button size="sm" variant="link" className="px-0 text-foreground" onClick={() => void link.refetch()}>Try again</Button>
      </div>
    )
  }
  if (!shape) return null
  return (
    <figure className="now-playing-code">
      <svg role="img" aria-label="QR code to join as a guest" viewBox={`0 0 ${shape.size} ${shape.size}`}
        style={{ backgroundColor: paper, fill: ink }} className="rounded-cover-lg">
        <path fillRule="evenodd" d={shape.path} />
      </svg>
      <figcaption>
        <p className="truncate font-semibold">Add a song</p>
        <p className="truncate text-muted-foreground">Scan with your camera</p>
      </figcaption>
    </figure>
  )
}
