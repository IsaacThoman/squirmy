import { Server } from 'lucide-react'
import { useState } from 'react'
import { ConfirmDialog } from '@/components/ui/dialog'
import { useDesktop } from '@/desktop/context'
import { cn } from '@/lib/utils'

export const quietLink = 'touch-target rounded-sm font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2'

export function DesktopServerIdentity() {
  const desktop = useDesktop()
  const [confirm, setConfirm] = useState(false)
  if (!desktop || (desktop.selecting && !desktop.candidate)) return null
  if (!desktop.serverUrl) return desktop.startupError
    ? <button type="button" className={quietLink} onClick={() => desktop.openServerSwitcher()}>Change server</button>
    : null
  const { serverName, serverUrl } = desktop
  const change = () => desktop.candidate ? desktop.cancelServerSwitcher() : desktop.openServerSwitcher()
  return (
    <div className="mt-3 flex max-w-full flex-wrap items-center gap-2 text-xs">
      <span className={cn('flex max-w-full flex-wrap items-center gap-x-2 gap-y-0.5 border bg-muted/40 px-2.5 py-1', serverUrl.length + serverName.length > 38 ? 'rounded-lg' : 'rounded-full')}>
        <Server className="size-3.5" aria-hidden />
        <span dir="auto" className="font-medium wrap-anywhere">{serverName}</span>
        <span dir="ltr" className="wrap-anywhere text-muted-foreground">{serverUrl}</span>
      </span>
      <button type="button" className={quietLink} onClick={event => {
        const setup = event.currentTarget.closest('main')?.querySelector('[aria-label="Setup progress"]')
        if (setup && [...setup.closest('main')!.querySelectorAll('input')].some(input => input.value)) setConfirm(true)
        else change()
      }}>Change server</button>
      <ConfirmDialog open={confirm} onOpenChange={setConfirm} title="Leave setup?" description="Unsaved changes to this step will be lost." confirmLabel="Change server" onConfirm={async () => change()} />
    </div>
  )
}
