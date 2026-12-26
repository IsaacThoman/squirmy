import { QrCode } from 'lucide-react'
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

/** The code guests scan from across the room, black on white whatever plays behind it. Its quiet zone is part of the picture. */
export function GuestCode({ id }: { id: string }) {
  const link = useJamLink(id)
  if (link.isError) {
    return (
      <div className="now-playing-code flex flex-col items-center gap-2 bg-white p-4 text-center text-black">
        <p role="alert" className="text-sm">Couldn’t load the QR code.</p>
        <Button size="sm" variant="link" className="text-black focus-visible:ring-black" onClick={() => void link.refetch()}>Try again</Button>
      </div>
    )
  }
  if (!link.data) return null
  return (
    <figure className="now-playing-code bg-white text-black">
      <img src={link.data.qrCodeDataUrl} alt="QR code to join as a guest" draggable={false} className="aspect-square w-full" />
      <figcaption className="truncate text-center font-semibold tracking-tight">Scan to add songs</figcaption>
    </figure>
  )
}
