import { jamDescription, jamLibraryLabel, jamLibraryNote } from '@squirmy/client-core'
import type { JamInfo, JamMember, JamRequest } from '@squirmy/contracts'
import { useMutation } from '@tanstack/react-query'
import { Crown, RefreshCw, Share, UserMinus } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { ActionError, errorMessage } from '@/api/errors'
import { Button } from '@/components/ui/button'
import { CopyField } from '@/components/ui/copy-field'
import { ConfirmDialog, Dialog, DialogClose, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { Spinner } from '@/components/ui/feedback'
import { IconButton } from '@/components/ui/icon-button'
import { FormError } from '@/components/ui/input'
import { Row } from '@/components/ui/section'
import { Switch } from '@/components/ui/switch'
import { useMediaQuery } from '@/lib/use-media-query'
import { cn } from '@/lib/utils'
import { usePlayer, type Player } from '@/player/player-context'
import { JamDialogContext, jamError, useJamLink, useOpenJam } from './listen-together'
import { useGuestCode } from './use-guest-code'

/** Both the device picker and the player bar open the same host controls. */
export function ListenTogetherProvider({ children }: { children: ReactNode }) {
  const player = usePlayer()
  const { jam, canJam, detached } = player.state
  const [open, setOpen] = useState(false)
  // A successful start can be acknowledged before the session arrives. Once
  // we have seen it, an end on another device should dismiss the dialog.
  const [start, setStart] = useState<'pending' | { error: string }>()
  if (jam && start) setStart(undefined)
  if (open && (!canJam || detached || (!jam && !start))) setOpen(false)

  const show = async () => {
    if (!canJam || detached) return
    setOpen(true)
    if (jam || start === 'pending') return
    setStart('pending')
    const result = await player.controls.jam({ action: 'start' })
    if (!result.ok) setStart({ error: jamError(result) })
  }

  return (
    <JamDialogContext value={() => void show()}>
      {children}
      {canJam && !detached && (
        <Dialog open={open} onOpenChange={setOpen}>
          {open && (jam ? <RunningJam player={player} jam={jam} onDone={() => setOpen(false)} /> : (
            <DialogContent title="Listen together">
              {start && start !== 'pending' ? (
                <>
                  <FormError message={start.error} />
                  <DialogFooter>
                    <DialogClose asChild><Button variant="outline">Cancel</Button></DialogClose>
                    <Button variant="primary" onClick={() => void show()}>Try again</Button>
                  </DialogFooter>
                </>
              ) : <Spinner className="mx-auto my-6" label="Starting session" />}
            </DialogContent>
          ))}
        </Dialog>
      )}
    </JamDialogContext>
  )
}

type Confirmation = { title: string; description: string; confirmLabel: string; request: JamRequest }

function RunningJam({ player, jam, onDone }: { player: Player; jam: JamInfo; onDone: () => void }) {
  const [confirmation, setConfirmation] = useState<Confirmation>()
  const confirm = async (request: JamRequest) => {
    const result = await player.controls.jam(request)
    if (!result.ok) throw new ActionError(jamError(result))
    if (request.action === 'end') onDone()
  }
  const library = useMutation({
    mutationFn: (allowed: boolean) => confirm({ action: 'setLibraryEdits', allowed }),
    // A permission change belongs to this session. Never replay it on reconnect.
    networkMode: 'always',
  })
  const [showCode, setShowCode] = useGuestCode(jam)
  // A phone's full screen has no room for it.
  const wide = useMediaQuery('(width >= 48rem)')
  const guests = jam.members.length - 1
  return (
    <DialogContent
      title="Listening together"
      description={jamDescription}
      onOpenAutoFocus={event => {
        // Keep the QR code in view instead of selecting the link on open.
        event.preventDefault()
        if (event.target instanceof HTMLElement) event.target.focus()
      }}
    >
      {jam.allowLibraryEdits !== undefined && (
        <>
          <Row htmlFor="jam-library-edits" label={jamLibraryLabel} description={jamLibraryNote(jam.allowLibraryEdits)}
            className="shrink-0 flex-row items-center gap-4 [&>div:last-child]:self-center">
            <Switch id="jam-library-edits" checked={jam.allowLibraryEdits} disabled={library.isPending} onCheckedChange={allowed => library.mutate(allowed)} />
          </Row>
          {library.error && library.variables !== jam.allowLibraryEdits && <FormError message={errorMessage(library.error)} />}
        </>
      )}
      <JamLink key={jam.id} id={jam.id} onRotate={() => setConfirmation({
        title: 'Create a new link?', description: 'The old link and QR code will stop working. Current guests stay connected.',
        confirmLabel: 'Create new link', request: { action: 'rotate' },
      })} />
      {wide && (
        <Row htmlFor="jam-guest-code" label="Show QR code in full screen" description="Guests can scan it from across the room."
          className="shrink-0 flex-row items-center gap-4 [&>div:last-child]:self-center">
          <Switch id="jam-guest-code" checked={showCode} onCheckedChange={setShowCode} />
        </Row>
      )}
      <section aria-label="People in this session" className="shrink-0 border-t pt-3">
        <h3 aria-live="polite" className="mb-2 text-xs font-medium text-muted-foreground">{guests === 0 ? 'Waiting for guests' : `${guests} ${guests === 1 ? 'guest' : 'guests'}`}</h3>
        <ul className="max-h-44 overflow-y-auto">
          {jam.members.map(member => (
            <li key={member.userId} className="flex min-h-11 items-center gap-3 px-1">
              <MemberAvatar name={member.name} />
              <bdi className="min-w-0 flex-1 truncate text-sm">{member.name}</bdi>
              {member.userId === jam.hostUserId
                ? <span className="flex items-center gap-1 text-xs text-muted-foreground"><Crown aria-hidden className="size-3.5" />Host</span>
                : <IconButton label={`Remove ${member.name}`} size="sm" onClick={() => setConfirmation({
                  title: `Remove ${member.name}?`, description: 'They’ll disconnect and the link and QR code will change. Other guests stay connected.',
                  confirmLabel: 'Remove', request: { action: 'remove', userId: member.userId },
                })}><UserMinus /></IconButton>}
            </li>
          ))}
        </ul>
      </section>
      <DialogFooter>
        <Button variant="danger" onClick={() => setConfirmation({
          title: 'End this session?', description: 'Guests will disconnect and the link will stop working. Your playback and queue stay as they are.',
          confirmLabel: 'End session', request: { action: 'end' },
        })}>End session</Button>
        <DialogClose asChild><Button variant="outline">Done</Button></DialogClose>
      </DialogFooter>
      {confirmation && (
        <ConfirmDialog open {...confirmation} onOpenChange={next => { if (!next) setConfirmation(undefined) }} onConfirm={() => confirm(confirmation.request)} />
      )}
    </DialogContent>
  )
}

/** Fetch the secret only while the dialog is visible. A new link resets copy feedback. */
function JamLink({ id, onRotate }: { id: string; onRotate: () => void }) {
  const link = useJamLink(id)
  const [codeFailed, setCodeFailed] = useState(false)
  const [shareFailed, setShareFailed] = useState(false)
  const share = async (url: string) => {
    setShareFailed(false)
    try {
      await navigator.share({ title: 'Listen together on Squirmy', url })
    } catch (error) {
      if (!(error instanceof Error && error.name === 'AbortError')) setShareFailed(true)
    }
  }

  if (!link.data) return link.isError ? (
    <div className="space-y-2">
      <FormError message="Couldn’t load the link." />
      <Button variant="outline" onClick={() => void link.refetch()}>Try again</Button>
    </div>
  ) : <Spinner className="mx-auto my-6" label="Loading QR code" />
  const { url, qrCodeDataUrl } = link.data
  return (
    <div className="flex shrink-0 flex-col gap-2">
      {codeFailed
        ? <FormError message="Couldn’t display the QR code. Share the link instead." />
        : <img src={qrCodeDataUrl} alt="Scan to control playback" onError={() => setCodeFailed(true)}
          className="mx-auto mb-2 aspect-square w-52 max-w-full rounded-lg bg-white p-2 ring-1 ring-border" />}
      <CopyField value={url} label="Guest link" copyLabel="Copy link" />
      <div className="flex flex-wrap justify-center gap-2">
        {typeof navigator.share === 'function' && <Button size="sm" variant="ghost" onClick={() => void share(url)}><Share />Share</Button>}
        <Button size="sm" variant="ghost" onClick={onRotate}><RefreshCw />New link</Button>
      </div>
      {shareFailed && <FormError message="Couldn’t share. Try copying the link instead." />}
    </div>
  )
}

const AVATAR_TONES = ['bg-sky-600', 'bg-violet-600', 'bg-emerald-600', 'bg-amber-600', 'bg-rose-600', 'bg-teal-600', 'bg-indigo-600', 'bg-fuchsia-600']

/** A person's initials on a color of their own, the same everywhere. */
export function MemberAvatar({ name, className }: { name: string; className?: string }) {
  let hash = 0
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  const initials = name.trim().split(/\s+/).slice(0, 2).map(part => Array.from(part)[0]?.toUpperCase() ?? '').join('') || '?'
  return (
    <span aria-hidden className={cn('flex size-7 shrink-0 select-none items-center justify-center rounded-full text-[11px] font-semibold text-white', AVATAR_TONES[hash % AVATAR_TONES.length], className)}>
      {initials}
    </span>
  )
}

/** The people in a jam as overlapping avatars, for a button that opens it. */
export function MemberStack({ members, max = 3 }: { members: readonly JamMember[]; max?: number }) {
  const shown = members.slice(0, max)
  const more = members.length - shown.length
  return (
    <span className="flex items-center -space-x-1.5">
      {shown.map(member => <MemberAvatar key={member.userId} name={member.name} className="size-5 text-[9px] ring-2 ring-sidebar" />)}
      {more > 0 && <span className="flex size-5 items-center justify-center rounded-full bg-muted text-[9px] font-semibold ring-2 ring-sidebar">+{more}</span>}
    </span>
  )
}

/** The player bar's button while in a jam: the guests and a shortcut to the QR code. */
export function JamButton({ player, className, compact }: { player: Player; className?: string; compact?: boolean }) {
  const open = useOpenJam()
  const { jam } = player.state
  if (!jam || !open || player.state.detached || !player.state.canJam) return null
  const guests = jam.members.length - 1
  return (
    <button
      type="button"
      onClick={open}
      aria-label={`Listening together with ${guests} ${guests === 1 ? 'guest' : 'guests'}`}
      className={cn('touch-target relative flex h-8 items-center gap-1.5 rounded-full px-2 text-xs font-medium text-primary outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring', className)}
    >
      <MemberStack members={jam.members} max={compact ? 2 : 3} />
    </button>
  )
}

