import { listedDevices, reconnectingText, type SessionMoveResult } from '@squirmy/client-core'
import { queryKeys } from '@squirmy/contracts/runtime'
import type { DeviceInfo } from '@squirmy/contracts'
import { useQuery } from '@tanstack/react-query'
import { AppWindow, Laptop, ListPlus, MonitorSpeaker, Smartphone, Speaker, Split, Tablet, Tv, Unlink2, Users, Watch } from 'lucide-react'
import { useId, useState, type ReactNode } from 'react'
import { useApi } from '@/api/services'
import { IconButton } from '@/components/ui/icon-button'
import { FormError } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { closeTooltips } from '@/components/ui/tooltip-signal'
import { isDesktopRuntime } from '@/lib/desktop'
import { thisDeviceLabel } from '@/lib/device'
import { formatIdle } from '@/lib/format'
import { cn } from '@/lib/utils'
import { labelDevice, type nowPlayingOutput, type Player } from '@/player/player-context'
import { MemberStack } from './ListenTogether'
import { useOpenJam } from './listen-together'
import { VolumeControl } from './Transport'

export function DeviceIcon({ kind, className }: { kind: DeviceInfo['kind']; className?: string }) {
  // `speaker` (a Squirmy speaker) and `other`, and kinds a newer server adds, are speakers.
  const Icon = kind === 'web' ? AppWindow : kind === 'desktop' ? Laptop : kind === 'tv' ? Tv : kind === 'ipad' ? Tablet : kind === 'watch' ? Watch : kind === 'ios' || kind === 'android' ? Smartphone : Speaker
  return <Icon aria-hidden className={className} />
}

/**
 * Over artwork the accent and text are the same color. A filled button and the destination's
 * icon distinguish another output, with its full name available to a screen reader.
 */
export function NowPlayingDevices({ player, output }: { player: Player; output: ReturnType<typeof nowPlayingOutput> }) {
  const { state } = player
  const description = useId()
  const { device, destination } = output
  return (
    <DevicesPopover
      modal
      side="bottom"
      player={player}
      trigger={(
        <IconButton label="Devices" aria-describedby={destination ? description : undefined} variant={destination ? 'solid' : 'ghost'} className="text-foreground max-md:size-11 pointer-coarse:size-11">
          {state.detached ? <Unlink2 /> : device ? <DeviceIcon kind={device.kind} /> : <MonitorSpeaker />}
          {destination && <span id={description} className="sr-only">{destination}</span>}
        </IconButton>
      )}
    />
  )
}

/** "Listening on …" (or "Paused on …") and the other places this session can play. */
export function DevicesPopover({ player, trigger, side = 'top', modal = false }: { player: Player; trigger: ReactNode; side?: 'top' | 'bottom'; modal?: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover modal={modal} open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        side={side}
        align="end"
        aria-label="Playback devices"
        // On a short screen (a phone on its side) the list scrolls inside the room there is, so its last action stays reachable.
        className="max-h-(--radix-popover-content-available-height) w-72 overflow-y-auto p-1"
        // Focus returns to Devices. Its tooltip would consume the next Escape intended for Now Playing.
        onCloseAutoFocus={modal ? () => queueMicrotask(closeTooltips) : undefined}
        // Focus the popover itself so the mute button's tooltip stays off the list.
        onOpenAutoFocus={event => {
          event.preventDefault()
          if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus()
        }}
      >
        <DeviceList player={player} modal={modal} onTransferred={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  )
}

/**
 * The device that plays, with its volume, and the devices playback can move to; then the
 * devices playing on their own, and a way for this tab to play separately. While this tab is
 * detached it shows that instead, with the ways back.
 */
export function DeviceList({ player, onTransferred, modal = false }: { player: Player; onTransferred?: () => void; modal?: boolean }) {
  const { activeDeviceId, thisDeviceId, volumes, detached, canDetach } = player.state
  // One row per browser, not per tab (client-core `listedDevices`).
  const devices = listedDevices(player.state.devices, thisDeviceId)
  const name = (device: DeviceInfo) => labelDevice(player.state, device).name
  // A detached device plays its own queue: it is listed apart, and playback never moves to it.
  const separate = devices.filter(device => device.detached && device.id !== thisDeviceId)
  const shared = devices.filter(device => !device.detached)
  const active = shared.find(device => device.id === activeDeviceId)
  const others = shared.filter(device => device.id !== activeDeviceId)
  // The device that plays went away: it is not offered anywhere, only waited for, until the
  // session lets it go or it comes back.
  const away = player.state.away?.id === activeDeviceId ? player.state.away : null
  const onTransfer = (deviceId: string) => {
    player.controls.transfer(deviceId)
    onTransferred?.()
  }
  if (detached) return <DetachedList player={player} separate={separate} modal={modal} onDone={onTransferred} />
  return (
    <div>
      <div className="px-2 pb-1.5 pt-2">
        <div className="flex items-center gap-3">
          <div className={cn('flex size-9 shrink-0 items-center justify-center', active ? 'text-primary' : 'text-muted-foreground')}>
            {active ? <DeviceIcon kind={active.kind} className="size-5" /> : away?.device ? <DeviceIcon kind={away.device.kind} className="size-5" /> : <MonitorSpeaker aria-hidden className="size-5" />}
          </div>
          <div className="min-w-0 flex-1">
            {/* Never "listening" to a session that is paused: Play here and the picker keep it paused. */}
            <p className="flex flex-wrap justify-between gap-x-2 text-xs text-muted-foreground">
              {!active ? 'Playback device' : player.state.playing ? 'Listening on' : 'Paused on'}
              {active && active.kind !== 'web' && !(isDesktopRuntime() && active.id === thisDeviceId) && !away && <span>{deviceKind(active.kind)}</span>}
            </p>
            {away
              ? <p className="wrap-anywhere text-sm font-medium" role="status">{reconnectingText(away.device ? labelDevice(player.state, away.device) : null)}</p>
              : <p className={cn('wrap-anywhere text-sm font-medium', active && 'text-primary')}>{active ? name(active) : others.length ? 'None selected' : 'No devices connected'}</p>}
          </div>
        </div>
        {active && (
          <VolumeControl
            label={`${name(active)} volume`}
            volume={volumes[active.id] ?? 1}
            deviceId={active.id}
            onChange={volume => player.controls.setVolume(volume, active.id)}
            fill
            className="-ml-1.5 mt-1.5 gap-2.5 pr-1"
          />
        )}
      </div>
      {others.length > 0 && (
        <div className="mt-1 border-t pt-1">
          <GroupLabel>{active || away ? 'Play on another device' : 'Choose a device'}</GroupLabel>
          <ul>
            {others.map(device => (
              <li key={device.id}>
                <button
                  type="button"
                  disabled={!device.canPlay}
                  onClick={() => onTransfer(device.id)}
                  {...(device.id === thisDeviceId && { onPointerEnter: player.controls.prepareHere, onPointerDown: player.controls.prepareHere, onFocus: player.controls.prepareHere })}
                  className={rowClass}
                >
                  <span className="flex size-9 shrink-0 items-center justify-center text-muted-foreground"><DeviceIcon kind={device.kind} className="size-4" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm" title={name(device)}>{name(device)}</span>
                    <span className="block text-xs text-muted-foreground">{deviceDetail(player, device)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <PlayingSeparately player={player} devices={separate} />
      <ListenTogetherRow player={player} onOpen={onTransferred} />
      {/* Hidden, not disabled, where it cannot work: a tab that only controls. */}
      {canDetach && <SessionActions player={player} modal={modal} onDone={onTransferred} />}
    </div>
  )
}

/** Start a listening session or manage the current one. */
function ListenTogetherRow({ player, onOpen }: { player: Player; onOpen?: () => void }) {
  const open = useOpenJam()
  const { jam, canJam } = player.state
  if (!canJam || !open) return null
  const show = () => {
    onOpen?.()
    open()
  }
  if (!jam) return <div className="mt-1 border-t pt-1"><ActionRow icon={<Users className="size-4" />} title="Listen together" detail="Share a QR code or link so guests can control playback." onClick={show} /></div>
  const guests = jam.members.length - 1
  return (
    <div className="mt-1 border-t pt-1">
      <button type="button" onClick={show} className={rowClass}>
        <span aria-hidden className="flex size-9 shrink-0 items-center justify-center"><MemberStack members={jam.members} max={2} /></span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm text-primary">Listening together</span>
          <span className="block truncate text-xs text-muted-foreground">
            You’re hosting · {guests} {guests === 1 ? 'guest' : 'guests'}
          </span>
        </span>
      </button>
    </div>
  )
}

type SessionActionsProps = { player: Player; modal: boolean; onDone?: () => void }

// The failure may appear just below the visible part of a scrolled picker.
const revealFailure = (element: HTMLDivElement | null) => element?.scrollIntoView({ block: 'nearest' })

/**
 * A modal picker hides the player's live region. Keep the failure with the actions while
 * the picker is open for another try, and on the status line when the picker closes.
 */
function SessionActions({ player, modal, onDone }: SessionActionsProps) {
  const [failure, setFailure] = useState<string>()
  const { current, manual, queue, playing, detached, activeDeviceId, thisDeviceId } = player.state
  // The server refuses to bring an empty session (`nothing_to_bring`), so it is not offered.
  const hasQueue = Boolean(current) || manual.length > 0 || queue.length > 0
  const playingHere = playing && activeDeviceId === thisDeviceId
  const desktop = isDesktopRuntime()
  const keepPlaying = desktop ? 'Music keeps playing here. Your other devices pause.' : 'This tab keeps playing. Your other devices pause.'
  const separateDetail = playingHere
    ? keepPlaying
    : hasQueue
      ? 'Start with a paused copy of the queue. Other devices stay together.'
      : 'Use a separate queue here. Other devices stay together.'
  const fail = (message: string) => {
    if (modal) setFailure(message)
    player.controls.tell({ message, tone: 'error' })
  }
  const detach = async () => {
    setFailure(undefined)
    const result = await player.controls.detach()
    if (!result.ok) return fail(moveError(result, 'Couldn’t play separately.'))
    if (playingHere) player.controls.tell({ message: 'Playing only on this device', detail: 'Your other devices are paused where they were.', tone: 'info' })
    onDone?.()
  }
  const rejoin = async (bringQueue: boolean) => {
    setFailure(undefined)
    const stopped = !bringQueue && playing ? current?.track.title : undefined
    const result = await player.controls.attach(bringQueue ? { bringQueue: true } : undefined)
    if (!result.ok) return fail(moveError(result, 'Couldn’t rejoin.'))
    // Rejoining drops this tab's queue, so say what stopped; it cannot be had back.
    if (stopped) player.controls.tell({ message: 'Rejoined your other devices', detail: `Stopped “${stopped}”.`, tone: 'info' })
    onDone?.()
  }
  return (
    <div className="mt-1 border-t pt-1">
      {detached ? (
        <>
          <ActionRow icon={<Users className="size-4" />} title="Rejoin your other devices" detail={hasQueue ? (desktop ? 'This queue will be cleared.' : 'This tab’s queue will be cleared.') : undefined} onClick={() => void rejoin(false)} />
          {hasQueue && (
            <ActionRow icon={<ListPlus className="size-4" />} title="Bring this queue with me" detail="This queue will replace the one on your other devices." onClick={() => void rejoin(true)} />
          )}
        </>
      ) : (
        <ActionRow icon={<Split className="size-4" />} title={desktop ? 'Play separately here' : 'Play separately on this tab'} detail={separateDetail} onClick={detach} />
      )}
      {failure && <div ref={revealFailure}><FormError message={failure} /></div>}
    </div>
  )
}

/** This tab plays its own queue: what it plays, and the ways back to the other devices. */
function DetachedList({ player, separate, modal, onDone }: SessionActionsProps & { separate: DeviceInfo[] }) {
  const { current, playing, volumes, thisDeviceId } = player.state
  return (
    <div>
      <div className="px-2 pb-1.5 pt-2">
        <div className="flex items-center gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center text-primary"><Unlink2 aria-hidden className="size-5" /></div>
          <div className="min-w-0">
            <p className="text-sm font-medium text-primary">{playing ? 'Playing only on this device' : 'Only on this device'}</p>
            <p className="truncate text-xs text-muted-foreground">{current ? current.track.title : 'Nothing playing'}</p>
          </div>
        </div>
        <VolumeControl
          label={`${thisDeviceLabel()} volume`}
          volume={volumes[thisDeviceId] ?? 1}
          deviceId={thisDeviceId}
          onChange={volume => player.controls.setVolume(volume, thisDeviceId)}
          fill
          className="-ml-1.5 mt-1.5 gap-2.5 pr-1"
        />
      </div>
      <SessionActions player={player} modal={modal} onDone={onDone} />
      <PlayingSeparately player={player} devices={separate} />
    </div>
  )
}

/**
 * The devices playing their own queue, each with what it plays. Shown on every device, so
 * whoever wonders why the kitchen did not change finds out here. Not pressable.
 */
function PlayingSeparately({ player, devices }: { player: Player; devices: DeviceInfo[] }) {
  if (!devices.length) return null
  return (
    <div className="mt-1 border-t pt-1">
      <GroupLabel>Playing separately</GroupLabel>
      <ul>
        {devices.map(device => (
          <li key={device.id} className="flex items-center gap-3 px-2 py-1.5">
            <span className="flex size-9 shrink-0 items-center justify-center text-muted-foreground"><DeviceIcon kind={device.kind} className="size-4" /></span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm" title={labelDevice(player.state, device).name}>{labelDevice(player.state, device).name}</span>
              <span className="block truncate text-xs text-muted-foreground"><SeparateTrack state={device.detached!} /></span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** What a detached device plays, by title, and "· Paused" while it does not. */
function SeparateTrack({ state }: { state: NonNullable<DeviceInfo['detached']> }) {
  const api = useApi()
  const { trackId, albumId } = state
  const track = useQuery({
    queryKey: [...queryKeys.track(trackId ?? ''), albumId],
    queryFn: () => api.catalog.track(trackId!, { albumId: albumId ?? undefined }),
    enabled: Boolean(trackId),
  }).data
  if (!trackId) return <>Nothing playing</>
  // Until (or unless) the song is known, what it is doing still says something.
  if (!track) return <>{state.playing ? 'Playing' : 'Paused'}</>
  return <>{track.title}{!state.playing && ' · Paused'}</>
}

// Focus is the shared ring, drawn inside the row so the popover's edge does not clip it.
const rowClass = 'flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-50'

function GroupLabel({ children }: { children: ReactNode }) {
  return <p className="px-2 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{children}</p>
}

function ActionRow({ icon, title, detail, onClick }: { icon: ReactNode; title: string; detail?: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className={rowClass}>
      <span aria-hidden className="flex size-9 shrink-0 items-center justify-center text-muted-foreground">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm">{title}</span>
        {detail && <span className="block text-xs text-muted-foreground">{detail}</span>}
      </span>
    </button>
  )
}

/** What a refused detach or attach says. `fallback` covers errors with nothing to add. */
function moveError(result: Extract<SessionMoveResult, { ok: false }>, fallback: string): string {
  if (result.error === 'offline') return 'Can’t do that while offline.'
  if (result.error === 'too_many_detached') return 'Eight devices are already playing separately. Re-attach one first.'
  if (result.error === 'timeout' || result.error === 'disconnected' || result.error === 'internal_error') return `${fallback} Try again.`
  return fallback
}

/** A row's second line: what the device is and how long it has been quiet, plus what tells it from a twin. */
function deviceDetail(player: Player, device: DeviceInfo) {
  const label = labelDevice(player.state, device)
  if (label.relation === 'this') {
    if (!player.state.activeDeviceId) return 'Use for shared playback'
    return player.state.current && !player.state.playing ? 'Move shared playback here. Music stays paused.' : 'Move shared playback here'
  }
  if (!isDesktopRuntime() && label.relation === 'tab') return `Open in this browser${formatIdle(device.lastSeenAt)}`
  const what = device.canPlay ? deviceKind(device.kind) : 'Remote control only'
  return `${what}${formatIdle(device.lastSeenAt)}${label.hint ? ` · ${label.hint}` : ''}`
}

function deviceKind(kind: DeviceInfo['kind']) {
  return { ios: 'iPhone app', ipad: 'iPad app', android: 'Android app', tv: 'Apple TV', web: 'Web browser', desktop: 'Computer', speaker: 'Squirmy speaker', watch: 'Apple Watch', other: 'Speaker' }[kind] ?? 'Speaker'
}
