import { LogOut, Speaker } from 'lucide-react'
import { useState } from 'react'
import { errorMessage, errorsFromApi, type FormErrors } from '@/api/errors'
import { LogoMark } from '@/components/layout/Logo'
import { MemberAvatar, MemberStack } from '@/components/player/ListenTogether'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogForm, DialogTrigger } from '@/components/ui/dialog'
import { Field, Input } from '@/components/ui/input'
import type { JamRemote } from './remote'

const JAM_NAME_RE = /^[^\p{Cc}\u202a-\u202e\u2066-\u2069]*$/u

type HeaderProps = { remote: JamRemote; snapshot: ReturnType<JamRemote['getSnapshot']> }

function ParticipantSettings({ remote, snapshot, name, close }: HeaderProps & { name: string; close: () => void }) {
  const { members, hostName, allowLibraryEdits } = snapshot
  const [draft, setDraft] = useState(name)
  const [leaving, setLeaving] = useState(false)
  const [error, setError] = useState<string>()
  const [formErrors, setFormErrors] = useState<FormErrors>({})
  const [saving, setSaving] = useState(false)
  const saveName = async () => {
    setError(undefined)
    const trimmed = draft.trim()
    if (trimmed.length > 32) {
      setFormErrors({ name: 'At most 32 characters' })
      return
    }
    if (!JAM_NAME_RE.test(trimmed)) {
      setFormErrors({ name: 'Invalid string' })
      return
    }
    setFormErrors({})
    setSaving(true)
    try {
      await remote.rename(trimmed)
      close()
    } catch (err) {
      setFormErrors(errorsFromApi(err))
    } finally {
      setSaving(false)
    }
  }
  const leave = async () => {
    setLeaving(true)
    try {
      await remote.leave()
    } catch (error) {
      setError(errorMessage(error))
      setLeaving(false)
    }
  }

  return (
    <DialogContent title="Listen together" description="Everyone here can control the music. Audio plays only on the host’s device.">
      {allowLibraryEdits !== undefined && (
        <p className="text-sm text-muted-foreground">
          {allowLibraryEdits
            ? <>Hearts and playlist changes save directly to <bdi>{hostName}</bdi>’s library.</>
            : <><bdi>{hostName}</bdi>’s library is view only. You can still change the queue.</>}
        </p>
      )}
      <ul className="max-h-52 shrink-0 space-y-3 overflow-y-auto py-1">
        {members.map((member, index) => (
          <li key={member.userId} className="flex items-center gap-3 text-sm">
            <MemberAvatar name={member.name} />
            <span dir="auto" className="min-w-0 flex-1 truncate">{member.name}</span>
            <span className="text-xs text-muted-foreground">{index === 0 ? 'Host' : member.userId === remote.participantId ? 'You' : ''}</span>
          </li>
        ))}
      </ul>
      <DialogForm
        onSubmit={() => void saveName()}
        errors={{ form: error ?? formErrors.form }} pending={saving} disabled={leaving} submitLabel="Save name"
        cancel={<Button variant="ghost" className="text-destructive sm:mr-auto" pending={leaving} disabled={saving} onClick={() => void leave()}><LogOut />Leave session</Button>}
      >
        <Field htmlFor="guest-name" label="Your name" hint="Optional. Leave blank to use a guest name." error={formErrors.name}>
          <Input id="guest-name" value={draft} maxLength={32} placeholder="Guest" autoComplete="nickname" aria-describedby="guest-name-message" onChange={event => setDraft(event.target.value)} />
        </Field>
      </DialogForm>
    </DialogContent>
  )
}

export function GuestHeader({ remote, snapshot }: HeaderProps) {
  const [open, setOpen] = useState(false)
  const { members, deviceName, hostName, connected } = snapshot
  const self = members.find(member => member.userId === remote.participantId)
  const name = self && !/^Guest \d+$/.test(self.name) ? self.name : ''
  return (
    <header className="flex shrink-0 items-center gap-3 px-4 py-3 sm:px-6 sm:py-4 short-landscape:py-1">
      <LogoMark size={32} className="shrink-0 max-[359px]:hidden" />
      <div className="min-w-0 flex-1">
        <h1 className="truncate text-sm font-semibold sm:text-base">Listening with <bdi>{hostName}</bdi></h1>
        <div role="status" className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          {!connected
            ? <>Reconnecting… <Button variant="link" className="text-xs" onClick={remote.wake}>Try again</Button></>
            : deviceName
              ? <>
                <Speaker aria-hidden className="size-3 shrink-0" />
                <span className="truncate" title={'Playing on ' + deviceName}><span className="max-sm:sr-only">Playing on </span><bdi>{deviceName}</bdi></span>
              </>
              : <span>Ask the host to open Squirmy on a playback device.</span>}
        </div>
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>
          <Button variant="ghost" size="sm" className="max-w-[43%] rounded-full bg-secondary">
            <MemberStack members={members} max={2} />
            <span className="truncate">{name || 'Set name'}</span>
          </Button>
        </DialogTrigger>
        {open && <ParticipantSettings remote={remote} snapshot={snapshot} name={name} close={() => setOpen(false)} />}
      </Dialog>
    </header>
  )
}
