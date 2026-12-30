import type { HostBackupEntry } from '@squirmy/contracts'
import { useQuery } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { errorMessage } from '@/api/errors'
import { useApi } from '@/api/services'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { Field, FormError, Input } from '@/components/ui/input'

/** Asks who is there before a backup leaves the server, then hands its address to the browser. */
export function BackupDownloadDialog({ backup, onClose }: { backup: HostBackupEntry; onClose: () => void }) {
  const api = useApi()
  const security = useQuery({ queryKey: ['account-security'], queryFn: () => api.auth.security() })
  const [currentPassword, setCurrentPassword] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  // An account made by single sign-on confirms with a recent sign-in, which the server checks.
  const asksPassword = security.data?.hasPassword !== false

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setPending(true)
    setError(undefined)
    try {
      const { url } = await api.admin.hostBackupDownload(backup.name, asksPassword ? { currentPassword } : {})
      const link = document.createElement('a')
      link.href = url
      link.download = backup.name
      link.click()
      onClose()
    } catch (failure) {
      setError(errorMessage(failure))
      setPending(false)
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent
        title="Download backup"
        description="Anyone with this file can read every account and saved credential on this server. Keep it somewhere private."
      >
        <form onSubmit={event => void submit(event)} className="flex flex-col gap-4" noValidate>
          {asksPassword && (
            <Field label="Your password" htmlFor="backup-password">
              <Input id="backup-password" type="password" autoComplete="current-password" value={currentPassword} onChange={event => setCurrentPassword(event.target.value)} autoFocus />
            </Field>
          )}
          <FormError message={error} />
          <DialogFooter>
            <DialogClose asChild><Button variant="outline">Cancel</Button></DialogClose>
            <Button type="submit" variant="primary" pending={pending} disabled={asksPassword && !currentPassword}>Download</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
