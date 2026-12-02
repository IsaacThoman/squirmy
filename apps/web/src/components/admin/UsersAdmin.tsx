import { ApproveUserRequest, CreateUserRequest, Password, UpdateUserRequest, type AssignableRole, type User, type UserSecurity } from '@squirmy/contracts'
import { Check, KeyRound, MonitorSmartphone, MoreHorizontal, Pencil, ShieldCheck, ShieldOff, Trash2, UserCheck, UserPlus, UserX } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { z } from 'zod'
import { useFormSubmit } from '@/api/errors'
import { SessionList } from '@/components/settings/SessionList'
import { Button } from '@/components/ui/button'
import { ConfirmDialog, Dialog, DialogClose, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { Badge, Separator, Skeleton } from '@/components/ui/feedback'
import { IconButton } from '@/components/ui/icon-button'
import { Field, Input } from '@/components/ui/input'
import { Row } from '@/components/ui/section'
import { DropdownMenu } from '@/components/ui/menu'
import { Select } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { formatDate, formatRelative } from '@/lib/format'
import { cn } from '@/lib/utils'
import { AdminHeader, DialogForm } from './AdminLayout'
import { useNote } from './note'
import { DataTable, InlineNote, OptionGroup, OptionRow, Panel, Td, Th, Tr } from './Panel'

type UsersAdminProps = {
  /** Undefined while loading. */
  users: User[] | undefined
  currentUserId: string
  onCreateUser: (request: z.input<typeof CreateUserRequest>) => Promise<unknown>
  onUpdateUser: (userId: string, patch: UpdateUserRequest) => Promise<unknown>
  /** Deletes an account; denying one that waits for approval is the same. */
  onDeleteUser: (userId: string) => Promise<unknown>
  /** Lets an account waiting for approval in, with the role and permissions picked. */
  onApproveUser: (userId: string, request: ApproveUserRequest) => Promise<unknown>
  /** Said in place of the rows when the first read failed. */
  failures?: Partial<Record<'users', ReactNode>>
  /** The user whose sign-ins are shown, and what the page read of them (undefined while loading). */
  security: { userId: string; data: UserSecurity | undefined; failure?: ReactNode } | null
  onShowSecurity: (userId: string | null) => void
  onRevokeUserSession: (userId: string, sessionId: string) => Promise<unknown>
  onRevokeUserSessions: (userId: string) => Promise<unknown>
  onResetTwoFactor: (userId: string) => Promise<unknown>
}

type UserDialog = { kind: 'edit' | 'password' | 'disable' | 'delete' | 'approve' | 'deny'; user: User } | { kind: 'create' }

const roleOptions = [{ value: 'member', label: 'Member' }, { value: 'admin', label: 'Admin' }] as const

export function UsersAdmin({
  users, currentUserId, onCreateUser, onUpdateUser, onDeleteUser, onApproveUser, failures,
  security, onShowSecurity, onRevokeUserSession, onRevokeUserSessions, onResetTwoFactor,
}: UsersAdminProps) {
  const [dialog, setDialog] = useState<UserDialog | null>(null)
  const close = (open: boolean) => { if (!open) setDialog(null) }
  const name = (user: User) => user.displayName ?? user.username
  // One user's row says what does not show in it: a new password set, or why enabling failed.
  // A disabled or enabled account shows as its badge.
  const { note, setNote, run } = useNote()
  const [noted, setNoted] = useState<string | null>(null)
  const enable = (user: User) => {
    setNoted(user.id)
    void run(() => onUpdateUser(user.id, { disabled: false }))
  }
  const resetPassword = async (user: User, password: string) => {
    await onUpdateUser(user.id, { password })
    setNoted(user.id)
    setNote({ tone: 'info', text: 'Password changed. They were signed out everywhere.' })
  }
  const waiting = users?.filter(user => user.role === 'pending')
  const members = users?.filter(user => user.role !== 'pending')
  return (
    <div>
      <AdminHeader title="Users" description="Everyone shares one library. Likes, playlists, history and playback are each person’s own.">
        <Button size="sm" variant="primary" onClick={() => setDialog({ kind: 'create' })}><UserPlus />Add user</Button>
      </AdminHeader>

      <div className="flex flex-col gap-7">
        {!!waiting?.length && (
          <Panel
            title={<>Waiting for approval<span className="ml-1.5 font-normal tabular text-muted-foreground">{waiting.length}</span></>}
            description="They signed up and can’t listen until you approve them."
          >
            <DataTable>
              <tbody>
                {waiting.map(user => (
                  <Tr key={user.id}>
                    <Td className="w-full max-w-0">
                      <span className="flex items-center gap-2.5">
                        <Avatar user={user} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">{name(user)}</span>
                          <span className="block truncate text-xs text-muted-foreground" title={`@${user.username}`}>@{user.username} · signed up {formatRelative(user.createdAt)}</span>
                        </span>
                      </span>
                    </Td>
                    <Td className="py-1">
                      <span className="flex items-center justify-end gap-1">
                        <Button size="sm" variant="ghost" className="text-destructive hover:bg-destructive/10 hover:text-destructive" onClick={() => setDialog({ kind: 'deny', user })}>
                          <UserX className="sm:hidden" /><span className="max-sm:sr-only">Deny</span>
                        </Button>
                        <Button size="sm" variant="primary" onClick={() => setDialog({ kind: 'approve', user })}><Check />Approve…</Button>
                      </span>
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </DataTable>
          </Panel>
        )}

        <Panel title={<>Users{members && <span className="ml-1.5 font-normal tabular text-muted-foreground">{members.length}</span>}</>}>
          <DataTable>
            <thead>
              <tr className="border-b">
                <Th className="w-full">User</Th>
                <Th className="max-sm:hidden">Role</Th>
                <Th className="max-sm:hidden">Joined</Th>
                <Th><span className="sr-only">Actions</span></Th>
              </tr>
            </thead>
            <tbody>
              {!members && <LoadingRows columns={4} failure={failures?.users} />}
              {members?.map(user => {
                const access = (
                  <>
                    <Badge tone={user.role === 'admin' ? 'accent' : 'neutral'} className="capitalize">{user.role}</Badge>
                    {user.canUpload && <Badge tone="outline">Upload</Badge>}
                    {user.canAcquire && <Badge tone="outline">Fetch</Badge>}
                    {user.explicitRestricted && <Badge tone="outline">No explicit</Badge>}
                  </>
                )
                return (
                  <Tr key={user.id}>
                    {/* The one column that gives way: it takes what the others leave and cuts long names short. */}
                    <Td className="w-full max-w-0">
                      <span className="flex items-center gap-2.5">
                        <Avatar user={user} />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-2">
                            <span className={cn('truncate font-medium', user.disabled && 'text-muted-foreground line-through')}>{name(user)}</span>
                            {user.id === currentUserId && <span className="shrink-0 text-muted-foreground">(you)</span>}
                            {user.disabled && <Badge tone="danger">Disabled</Badge>}
                          </span>
                          <span className="block truncate text-xs text-muted-foreground" title={`@${user.username}`}>@{user.username}<span className="sm:hidden"> · joined {formatDate(user.createdAt)}</span></span>
                          {noted === user.id && <InlineNote note={note} className="mt-1" />}
                          {/* Where the role and joined columns do not fit, they are under the name. */}
                          <span className="mt-1.5 flex flex-wrap gap-1 sm:hidden">{access}</span>
                        </span>
                      </span>
                    </Td>
                    <Td className="max-sm:hidden"><span className="flex items-center gap-1">{access}</span></Td>
                    <Td className="whitespace-nowrap tabular text-muted-foreground max-sm:hidden">{formatDate(user.createdAt)}</Td>
                    <Td className="py-1 text-right">
                      <DropdownMenu
                        entries={[
                          { label: 'Edit…', icon: <Pencil />, onSelect: () => setDialog({ kind: 'edit', user }) },
                          { label: 'Reset password…', icon: <KeyRound />, onSelect: () => setDialog({ kind: 'password', user }) },
                          { label: 'Sign-ins and security…', icon: <MonitorSmartphone />, onSelect: () => onShowSecurity(user.id) },
                          { kind: 'separator' },
                          user.disabled
                            ? { label: 'Enable account', icon: <UserCheck />, onSelect: () => enable(user) }
                            : { label: 'Disable account…', icon: <UserX />, danger: true, onSelect: () => setDialog({ kind: 'disable', user }) },
                          { label: 'Delete account…', icon: <Trash2 />, danger: true, disabled: user.id === currentUserId, onSelect: () => setDialog({ kind: 'delete', user }) },
                        ]}
                        trigger={<IconButton label={`Manage ${user.username}`} size="sm"><MoreHorizontal /></IconButton>}
                      />
                    </Td>
                  </Tr>
                )
              })}
            </tbody>
          </DataTable>
        </Panel>

      </div>

      <CreateUserDialog open={dialog?.kind === 'create'} onOpenChange={close} onCreate={onCreateUser} />
      {dialog?.kind === 'approve' && <ApproveDialog user={dialog.user} onOpenChange={close} onApprove={request => onApproveUser(dialog.user.id, request)} />}
      <ConfirmDialog
        open={dialog?.kind === 'deny'}
        onOpenChange={close}
        title={dialog?.kind === 'deny' ? `Deny @${dialog.user.username}?` : ''}
        description="Their account is deleted and they’re signed out. They can sign up again while new accounts are open."
        confirmLabel="Deny"
        onConfirm={() => dialog?.kind === 'deny' ? onDeleteUser(dialog.user.id) : Promise.resolve()}
      />
      {dialog?.kind === 'edit' && <EditUserDialog user={dialog.user} isSelf={dialog.user.id === currentUserId} onOpenChange={close} onSave={patch => onUpdateUser(dialog.user.id, patch)} />}
      {dialog?.kind === 'password' && <ResetPasswordDialog user={dialog.user} onOpenChange={close} onReset={password => resetPassword(dialog.user, password)} />}
      <ConfirmDialog
        open={dialog?.kind === 'disable'}
        onOpenChange={close}
        title={dialog?.kind === 'disable' ? `Disable @${dialog.user.username}?` : ''}
        description={dialog?.kind === 'disable' && dialog.user.id === currentUserId ? 'You are signed out right away and cannot sign back in until another admin enables you.' : 'They are signed out everywhere and cannot sign in until you enable the account again.'}
        confirmLabel="Disable"
        onConfirm={() => dialog?.kind === 'disable' ? onUpdateUser(dialog.user.id, { disabled: true }) : Promise.resolve()}
      />
      <ConfirmDialog
        open={dialog?.kind === 'delete'}
        onOpenChange={close}
        title={dialog?.kind === 'delete' ? `Delete @${dialog.user.username}?` : ''}
        description="Their likes, playlists and history are deleted too. The shared library stays."
        confirmLabel="Delete"
        onConfirm={() => dialog?.kind === 'delete' ? onDeleteUser(dialog.user.id) : Promise.resolve()}
      />
      {security && users?.some(user => user.id === security.userId) && (
        <UserSecurityDialog
          user={users.find(user => user.id === security.userId)!}
          isSelf={security.userId === currentUserId}
          security={security.data}
          failure={security.failure}
          onOpenChange={open => { if (!open) onShowSecurity(null) }}
          onRevokeSession={sessionId => onRevokeUserSession(security.userId, sessionId)}
          onRevokeAll={() => onRevokeUserSessions(security.userId)}
          onResetTwoFactor={() => onResetTwoFactor(security.userId)}
        />
      )}
    </div>
  )
}

/** Someone's signed-in devices and second factor, for an admin helping them or locking a lost device out. */
function UserSecurityDialog({ user, isSelf, security, failure, onOpenChange, onRevokeSession, onRevokeAll, onResetTwoFactor }: {
  user: User
  isSelf: boolean
  security: UserSecurity | undefined
  failure?: ReactNode
  onOpenChange: (open: boolean) => void
  onRevokeSession: (sessionId: string) => Promise<unknown>
  onRevokeAll: () => Promise<unknown>
  onResetTwoFactor: () => Promise<unknown>
}) {
  const [confirm, setConfirm] = useState<'all' | 'two-factor' | null>(null)
  const sessions = security?.sessions
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl" title={`Sign-ins of @${user.username}`} description="Where they are signed in, and whether signing in with their password asks for a code.">
        {security ? (
          <div className="@container flex flex-col gap-4">
            <Row
              label={<span className="flex items-center gap-2">{security.twoFactorEnabled ? <ShieldCheck aria-hidden className="size-4 text-primary" /> : <ShieldOff aria-hidden className="size-4 text-muted-foreground" />}Two-factor authentication</span>}
              description={security.twoFactorEnabled
                ? isSelf ? 'On. Turn yours off in Settings → Security.' : 'On. Turn it off if they lost their authenticator and their recovery codes.'
                : 'Off. Only they can turn it on, in their settings.'}
            >
              {security.twoFactorEnabled && !isSelf && <Button size="sm" variant="outline" onClick={() => setConfirm('two-factor')}>Turn off</Button>}
            </Row>
            <Row
              label={<span className="flex items-center gap-2"><KeyRound aria-hidden className="size-4 text-muted-foreground" />Passkeys</span>}
              description={security.passkeys.length
                ? `${security.passkeys.map(passkey => passkey.name).join(', ')}. Resetting their password or disabling the account removes them.`
                : 'None.'}
            />
            <Separator />
            {sessions?.length === 0
              ? <p className="text-sm text-muted-foreground">Not signed in anywhere.</p>
              : <div className="max-h-80 overflow-y-auto"><SessionList sessions={sessions ?? []} onRevoke={session => onRevokeSession(session.id)} currentLabel="You, here" /></div>}
            <DialogFooter>
              {!!sessions?.some(session => !session.current) && <Button variant="outline" onClick={() => setConfirm('all')}>Sign out everywhere</Button>}
              <DialogClose asChild><Button variant="primary">Done</Button></DialogClose>
            </DialogFooter>
          </div>
        ) : failure ?? <div className="flex flex-col gap-2"><Skeleton className="h-5 w-40" /><Skeleton className="h-4 w-64 max-w-full" /></div>}
        <ConfirmDialog
          open={confirm === 'all'}
          onOpenChange={open => { if (!open) setConfirm(null) }}
          title={`Sign @${user.username} out everywhere?`}
          description={isSelf ? 'Every browser and app but this one has to sign in again.' : 'Every browser and app they use has to sign in again. Their password and app passwords keep working.'}
          confirmLabel="Sign out"
          onConfirm={onRevokeAll}
        />
        <ConfirmDialog
          open={confirm === 'two-factor'}
          onOpenChange={open => { if (!open) setConfirm(null) }}
          title={`Turn off two-factor authentication for @${user.username}?`}
          description="Signing in with their password stops asking for a code, and their recovery codes stop working. They can turn it on again in their settings."
          confirmLabel="Turn off"
          onConfirm={onResetTwoFactor}
        />
      </DialogContent>
    </Dialog>
  )
}

function Avatar({ user }: { user: User }) {
  return (
    <span aria-hidden className={cn('flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-medium', user.role === 'admin' ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground', user.disabled && 'opacity-50')}>
      {(user.displayName ?? user.username).slice(0, 1).toUpperCase()}
    </span>
  )
}

function LoadingRows({ columns, failure }: { columns: number; failure?: ReactNode }) {
  if (failure) return <tr><td colSpan={columns} className="p-3">{failure}</td></tr>
  return [0, 1].map(index => (
    <tr key={index} className="border-b last:border-0">
      <td colSpan={columns} className="px-4 py-2.5"><Skeleton className="h-4 w-40" /><Skeleton className="mt-1.5 h-3 w-56 max-w-full" /></td>
    </tr>
  ))
}

type Access = { role: AssignableRole; canUpload: boolean; canAcquire: boolean }

function AccessFields({ value, onChange, roleLocked }: { value: Access; onChange: (value: Access) => void; roleLocked?: ReactNode }) {
  return (
    <>
      <OptionRow label="Role" description={roleLocked ?? 'Admins manage folders, users and settings.'}>
        <Select label="Role" size="sm" value={value.role} onValueChange={role => onChange({ ...value, role })} options={roleOptions} />
      </OptionRow>
      <OptionRow label="Can upload music"><Switch aria-label="Can upload music" checked={value.canUpload} onCheckedChange={canUpload => onChange({ ...value, canUpload })} /></OptionRow>
      <OptionRow label="Can fetch missing music" description="Through an acquisition provider."><Switch aria-label="Can fetch missing music" checked={value.canAcquire} onCheckedChange={canAcquire => onChange({ ...value, canAcquire })} /></OptionRow>
    </>
  )
}

/** An admin's switch the user cannot undo from their own settings: for a child's account. */
function ExplicitField({ value, onChange }: { value: boolean; onChange: (explicitRestricted: boolean) => void }) {
  return (
    <OptionRow label="Turn off explicit content" description="Explicit songs are gray and never play. They can’t turn it back on.">
      <Switch aria-label="Turn off explicit content" checked={value} onCheckedChange={onChange} />
    </OptionRow>
  )
}

const newUser = { username: '', password: '', displayName: '', role: 'member' as AssignableRole, canUpload: false, canAcquire: false, explicitRestricted: false, email: '' }

function CreateUserDialog({ open, onOpenChange, onCreate }: { open: boolean; onOpenChange: (open: boolean) => void; onCreate: UsersAdminProps['onCreateUser'] }) {
  const [value, setValue] = useState(newUser)
  const form = useFormSubmit(CreateUserRequest, onCreate, { username_taken: 'username', email_taken: 'email' })
  const close = (next: boolean) => {
    onOpenChange(next)
    if (!next) {
      setValue(newUser)
      form.reset()
    }
  }
  const submit = async () => {
    if (await form.submit({ ...value, displayName: value.displayName.trim() || null, email: value.email.trim() || null })) close(false)
  }
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent title="Add a user" description="Make an account directly and pass on the password. They can change it in their settings.">
        <DialogForm onSubmit={() => void submit()} errors={form.errors} pending={form.pending} submitLabel="Add user">
          <Field label="Username" htmlFor="new-username" error={form.errors.username}>
            <Input id="new-username" value={value.username} onChange={event => setValue({ ...value, username: event.target.value })} autoComplete="off" autoCapitalize="none" spellCheck={false} aria-invalid={!!form.errors.username} autoFocus />
          </Field>
          <Field label="Display name (optional)" htmlFor="new-display-name" error={form.errors.displayName}>
            <Input id="new-display-name" value={value.displayName} onChange={event => setValue({ ...value, displayName: event.target.value })} aria-invalid={!!form.errors.displayName} />
          </Field>
          <Field label="Email (optional)" htmlFor="new-email" error={form.errors.email} hint="For single sign-on: someone signing in with this verified address gets this account.">
            <Input id="new-email" type="email" value={value.email} onChange={event => setValue({ ...value, email: event.target.value })} autoComplete="off" spellCheck={false} aria-invalid={!!form.errors.email} />
          </Field>
          <Field label="Password" htmlFor="new-password" error={form.errors.password} hint="At least 8 characters.">
            <Input id="new-password" type="password" autoComplete="new-password" value={value.password} onChange={event => setValue({ ...value, password: event.target.value })} aria-invalid={!!form.errors.password} />
          </Field>
          <OptionGroup>
            <AccessFields value={value} onChange={access => setValue({ ...value, ...access })} />
            <ExplicitField value={value.explicitRestricted} onChange={explicitRestricted => setValue({ ...value, explicitRestricted })} />
          </OptionGroup>
        </DialogForm>
      </DialogContent>
    </Dialog>
  )
}

function EditUserDialog({ user, isSelf, onOpenChange, onSave }: { user: User; isSelf: boolean; onOpenChange: (open: boolean) => void; onSave: (patch: UpdateUserRequest) => Promise<unknown> }) {
  const [value, setValue] = useState({ displayName: user.displayName ?? '', email: user.email ?? '', role: (user.role === 'admin' ? 'admin' : 'member') as AssignableRole, canUpload: user.canUpload, canAcquire: user.canAcquire, explicitRestricted: user.explicitRestricted })
  const form = useFormSubmit(UpdateUserRequest, onSave, { email_taken: 'email' })
  const submit = async () => {
    if (await form.submit({ ...value, displayName: value.displayName.trim() || null, email: value.email.trim() || null })) onOpenChange(false)
  }
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent title={`Edit @${user.username}`}>
        <DialogForm onSubmit={() => void submit()} errors={form.errors} pending={form.pending} submitLabel="Save">
          <Field label="Display name" htmlFor="edit-display-name" error={form.errors.displayName}>
            <Input id="edit-display-name" value={value.displayName} onChange={event => setValue({ ...value, displayName: event.target.value })} placeholder={user.username} aria-invalid={!!form.errors.displayName} autoFocus />
          </Field>
          <Field label="Email" htmlFor="edit-email" error={form.errors.email} hint="For single sign-on: someone signing in with this verified address gets this account.">
            <Input id="edit-email" type="email" value={value.email} onChange={event => setValue({ ...value, email: event.target.value })} placeholder="Not set" spellCheck={false} aria-invalid={!!form.errors.email} />
          </Field>
          <OptionGroup>
            <AccessFields value={value} onChange={access => setValue({ ...value, ...access })} roleLocked={isSelf && value.role === 'member' ? 'You lose access to Admin when you save.' : undefined} />
            <ExplicitField value={value.explicitRestricted} onChange={explicitRestricted => setValue({ ...value, explicitRestricted })} />
          </OptionGroup>
        </DialogForm>
      </DialogContent>
    </Dialog>
  )
}

const ResetPassword = z.object({ password: Password })

function ResetPasswordDialog({ user, onOpenChange, onReset }: { user: User; onOpenChange: (open: boolean) => void; onReset: (password: string) => Promise<unknown> }) {
  const [password, setPassword] = useState('')
  const form = useFormSubmit(ResetPassword, value => onReset(value.password))
  const submit = async () => {
    if (await form.submit({ password })) onOpenChange(false)
  }
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent title={`New password for @${user.username}`} description="They are signed out everywhere, and their app passwords are deleted.">
        <DialogForm onSubmit={() => void submit()} errors={form.errors} pending={form.pending} submitLabel="Set password">
          <Field label="New password" htmlFor="reset-password" error={form.errors.password} hint="At least 8 characters.">
            <Input id="reset-password" type="password" autoComplete="new-password" value={password} onChange={event => setPassword(event.target.value)} aria-invalid={!!form.errors.password} autoFocus />
          </Field>
        </DialogForm>
      </DialogContent>
    </Dialog>
  )
}

/** Lets someone who signed up in, as what the admin picks; they can listen at once. */
function ApproveDialog({ user, onOpenChange, onApprove }: { user: User; onOpenChange: (open: boolean) => void; onApprove: (request: ApproveUserRequest) => Promise<unknown> }) {
  const [access, setAccess] = useState<Access>({ role: 'member', canUpload: false, canAcquire: false })
  const form = useFormSubmit(ApproveUserRequest, onApprove)
  const submit = async () => {
    if (await form.submit(access)) onOpenChange(false)
  }
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent title={`Approve @${user.username}?`} description="Their app opens as soon as you do. You can change this later from Edit.">
        <DialogForm onSubmit={() => void submit()} errors={form.errors} pending={form.pending} submitLabel="Approve">
          <OptionGroup>
            <AccessFields value={access} onChange={setAccess} />
          </OptionGroup>
        </DialogForm>
      </DialogContent>
    </Dialog>
  )
}
