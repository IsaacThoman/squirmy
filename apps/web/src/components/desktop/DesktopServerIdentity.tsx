import { useState } from 'react'
import { ConfirmDialog } from '@/components/ui/dialog'
import { useDesktop } from '@/desktop/context'

export const quietLink = 'touch-target rounded-sm font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2'

export function DesktopServerIdentity() {
  const desktop = useDesktop()
  const [confirm, setConfirm] = useState(false)
  if (!desktop || (desktop.selecting && !desktop.candidate)) return null
  if (!desktop.serverUrl) return desktop.startupError
    ? <button type="button" className={quietLink} onClick={() => desktop.openServerSwitcher()}>Change server</button>
    : null
  const { serverUrl } = desktop
  const change = () => desktop.candidate ? desktop.cancelServerSwitcher() : desktop.openServerSwitcher()
  return (
    <div className="mt-1 flex max-w-full items-baseline justify-between gap-3 border-b pb-4 text-sm">
      <span dir="ltr" className="wrap-anywhere text-muted-foreground">{serverUrl}</span>
      <button type="button" className={quietLink + ' shrink-0 text-xs underline'} onClick={event => {
        const setup = event.currentTarget.closest('main')?.querySelector('[aria-label="Setup progress"]')
        if (setup && [...setup.closest('main')!.querySelectorAll('input')].some(input => input.value)) setConfirm(true)
        else change()
      }}>Change server</button>
      <ConfirmDialog open={confirm} onOpenChange={setConfirm} title="Leave setup?" description="Unsaved changes to this step will be lost." confirmLabel="Change server" onConfirm={async () => change()} />
    </div>
  )
}
