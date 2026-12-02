import { DeleteAccountRequest, type AccountDeletion } from '@squirmy/contracts'
import { useState, type FormEvent, type ReactNode } from 'react'
import { useFormSubmit } from '@/api/errors'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/feedback'
import { Field, FormError, Input } from '@/components/ui/input'

export type DeleteAccountProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  username: string
  serverName: string
  /** What deleting asks for; undefined while loading. */
  deletion: AccountDeletion | undefined
  /** Said in place of the form when `deletion` did not load. */
  failure?: ReactNode
  /** Resolves once the account is gone; the app then leaves for sign-in. */
  onDelete: (request: DeleteAccountRequest) => Promise<unknown>
}

const blockedNotes: Record<NonNullable<AccountDeletion['blocked']>, string> = {
  disabled: 'This server’s admin has turned this off. Ask them to delete your account.',
  last_admin: 'You’re the only admin of this server. Make someone else an admin first, in Admin → Users.',
}

const emptyAnswer = { currentPassword: '', username: '', code: '' }

/**
 * Deleting your own account, from Settings → Account and from the waiting screen. It asks for
 * the password (an account without one types its username) and, with two-factor on, a code,
 * so a session left open somewhere cannot delete the account.
 */
export function DeleteAccountDialog({ open, onOpenChange, username, serverName, deletion, failure, onDelete }: DeleteAccountProps) {
  const [value, setValue] = useState(emptyAnswer)
  const form = useFormSubmit(DeleteAccountRequest, onDelete, { invalid_credentials: 'currentPassword', current_password_required: 'currentPassword', username_mismatch: 'username', invalid_code: 'code', code_required: 'code' })
  const close = (next: boolean) => {
    onOpenChange(next)
    if (!next) {
      setValue(emptyAnswer)
      form.reset()
    }
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!deletion) return
    void form.submit({
      ...(deletion.confirm === 'password' ? { currentPassword: value.currentPassword || undefined } : { username: value.username.trim() || undefined }),
      ...(deletion.twoFactor && { code: value.code.trim() || undefined }),
    })
  }
  const field = (key: keyof typeof emptyAnswer) => ({
    id: `delete-${key}`,
    value: value[key],
    onChange: (event: { target: { value: string } }) => setValue(current => ({ ...current, [key]: event.target.value })),
    'aria-invalid': !!form.errors[key],
    'aria-describedby': `delete-${key}-message`,
  })
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent
        title="Delete your account?"
        description={`Your likes, playlists, listening history and settings on ${serverName} are deleted, and you’re signed out everywhere. Music you uploaded stays on the server. This can’t be undone.`}
      >
        {!deletion ? failure ?? <div className="flex flex-col gap-2"><Skeleton className="h-4 w-24" /><Skeleton className="h-9 w-full" /></div>
          : deletion.blocked ? (
            <div className="flex flex-col gap-4">
              <p role="status" className="rounded-lg border bg-muted/40 px-3 py-2.5 text-sm text-muted-foreground">{blockedNotes[deletion.blocked]}</p>
              <DialogFooter><DialogClose asChild><Button variant="outline">Close</Button></DialogClose></DialogFooter>
            </div>
          ) : (
            <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
              {deletion.confirm === 'password' ? (
                <Field label="Password" htmlFor="delete-currentPassword" error={form.errors.currentPassword}>
                  <Input {...field('currentPassword')} type="password" autoComplete="current-password" autoFocus />
                </Field>
              ) : (
                <Field label={`Type your username, ${username}, to confirm`} htmlFor="delete-username" error={form.errors.username}>
                  <Input {...field('username')} autoComplete="off" autoCapitalize="none" spellCheck={false} autoFocus />
                </Field>
              )}
              {deletion.twoFactor && (
                <Field label="Authentication code" htmlFor="delete-code" error={form.errors.code} hint="From your authenticator app, or one of your recovery codes.">
                  <Input {...field('code')} autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} className="font-mono tracking-wider" />
                </Field>
              )}
              <FormError message={form.errors.form} />
              <DialogFooter>
                <DialogClose asChild><Button variant="outline">Cancel</Button></DialogClose>
                <Button type="submit" variant="danger" pending={form.pending}>Delete account</Button>
              </DialogFooter>
            </form>
          )}
      </DialogContent>
    </Dialog>
  )
}
