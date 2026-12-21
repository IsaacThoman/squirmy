import { automaticParametricPreamp, profileResponsePoints } from '@squirmy/client-core'
import { isParametricEqualizerProfile, queryKeys } from '@squirmy/contracts/runtime'
import type { EqualizerProfileChange, UserSettings } from '@squirmy/contracts'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Check, FileUp, Headphones, Pencil, Plus, Trash2 } from 'lucide-react'
import { useId, useState } from 'react'
import { errorMessage } from '@/api/errors'
import { useUserSettings } from '@/api/queries'
import { useApi } from '@/api/services'
import { Button } from '@/components/ui/button'
import { ConfirmDialog, Dialog, DialogContent, DialogForm } from '@/components/ui/dialog'
import { Badge } from '@/components/ui/feedback'
import { IconButton } from '@/components/ui/icon-button'
import { Field, FormError, Input } from '@/components/ui/input'
import { Row } from '@/components/ui/section'
import { Select, type SelectOption } from '@/components/ui/select'
import { Slider } from '@/components/ui/slider'
import { Switch } from '@/components/ui/switch'
import { isDesktopRuntime } from '@/lib/desktop'
import { localStorageLocation } from '@/lib/device'
import { getAudioSettings, outputEqualizer, readOutputKey, setOutputEqualizer, useAudioSettings } from '@/player/audio-settings'
import { EQ_BANDS, EQ_MAX_DB, EQ_PRESETS, FLAT, eqGains, preampDb, type EqGains, type EqPreset, type Equalizer } from '@/player/engine/equalizer'
import { AutoEqDialog } from './AutoEqDialog'
import { formatBand, formatGain, matchesProfile, type ProfileCurve } from './equalizer-curve'
import { ImportEqualizerDialog } from './EqualizerText'
import { ParametricEditor } from './ParametricEditor'

const presets: SelectOption<EqPreset>[] = [
  ...EQ_PRESETS.map(preset => ({ value: preset.id, label: preset.label })),
  { value: 'custom', label: 'Custom' },
]
const presetNames = new Set(presets.map(preset => preset.label.toLowerCase()))

/** A profile always follows the account. Edits play on this output alone until saved. */
export function EqualizerSettings({ userId, outputDevice, outputDeviceLabel, external, choosesOutput }: {
  userId: string; outputDevice: string; outputDeviceLabel?: string; external: boolean; choosesOutput: boolean
}) {
  const api = useApi()
  const queryClient = useQueryClient()
  const settings = useUserSettings().data
  const profiles = settings?.equalizerProfiles ?? []
  const key = readOutputKey(userId, outputDevice)
  const audio = useAudioSettings()
  const { choice, profile, equalizer } = outputEqualizer(audio, key, profiles)
  const { local, draft } = choice
  const gains = eqGains(equalizer)
  const manual = equalizer.preset === 'custom' ? equalizer.preampDb ?? null : null
  const curve: ProfileCurve = equalizer.preset === 'custom' && equalizer.mode === 'parametric'
    ? { mode: 'parametric', filters: equalizer.filters ?? [], preampDb: manual, source: equalizer.source ?? null }
    : { bandsDb: [...gains], preampDb: manual }
  const [dialog, setDialog] = useState<'new' | 'rename' | 'delete' | 'autoeq' | 'import' | 'replace' | null>(null)
  const [parametric, setParametric] = useState(false)
  const sameMode = parametric === ('filters' in curve)
  const newCurve: ProfileCurve = sameMode ? curve : parametric
    ? { mode: 'parametric', filters: [], preampDb: null }
    : { bandsDb: [...FLAT], preampDb: null }
  const [name, setName] = useState('')
  const nameId = useId()
  // If another tab switches profiles, close the dialog for the previous one.
  const [selected, setSelected] = useState(profile?.id)
  if (selected !== profile?.id) {
    setSelected(profile?.id)
    setDialog(null)
  }
  const mutation = useMutation({
    // Offline, local profiles can still save and a server write should fail in the dialog.
    networkMode: 'always',
    mutationFn: (change: EqualizerProfileChange) => {
      switch (change.kind) {
        case 'create': return api.userdata.createEqualizerProfile(change.input)
        case 'update': return api.userdata.updateEqualizerProfile(change.id, change.input)
        case 'delete': return api.userdata.deleteEqualizerProfile(change.id)
      }
    },
    // A reply from a signed-out account must never fill the next account's settings.
    onMutate: () => ({
      query: queryClient.getQueryCache().find({ queryKey: queryKeys.settings() }),
      before: audio.equalizers[key],
      rename: dialog === 'rename',
    }),
    onSuccess: ({ equalizerProfiles }, change, { query, before, rename }) => {
      if (!query || query !== queryClient.getQueryCache().find({ queryKey: queryKeys.settings() })) return
      queryClient.setQueryData<UserSettings>(queryKeys.settings(), current => current && { ...current, equalizerProfiles })
      setDialog(null)
      if (getAudioSettings().equalizers[key] !== before) return
      if (change.kind === 'create') setOutputEqualizer(key, { local, profileId: equalizerProfiles?.at(-1)?.id })
      if (change.kind === 'update' && !rename) setOutputEqualizer(key, { local, profileId: change.id })
      if (change.kind === 'delete') setOutputEqualizer(key, { local: { ...local, preset: 'off' } })
    },
  })
  const pending = mutation.isPending
  const close = () => {
    if (pending) return
    setDialog(null)
    mutation.reset()
  }
  const select = (value: string) => {
    mutation.reset()
    const preset = presets.find(option => option.value === value)
    const previous = draft ?? local
    setOutputEqualizer(key, preset
      ? { local: { ...previous, preset: preset.value } }
      : { local: previous, profileId: value })
  }
  const change = (edit: ProfileCurve, asCustom = false) => {
    const next: Equalizer = 'filters' in edit
      ? { preset: 'custom', custom: FLAT, ...edit }
      : { preset: 'custom', custom: edit.bandsDb, preampDb: edit.preampDb }
    if (!profile || asCustom) return setOutputEqualizer(key, { local: next })
    setOutputEqualizer(key, { local, profileId: profile.id, draft: matchesProfile(profile, edit) ? undefined : next })
  }
  const openAutoEq = () => { mutation.reset(); setDialog('autoeq') }
  const openImport = () => { mutation.reset(); setDialog('import') }
  const message = mutation.error ? errorMessage(mutation.error) : undefined
  const desktop = isDesktopRuntime()
  const description = external ? `Profiles stay ${localStorageLocation()} for this account.` : 'Profiles sync across your devices.'
  const perOutput = desktop ? ' Squirmy remembers your choice for each output.' : ' This browser remembers your choice for each output.'
  return (
    <div className="flex flex-col gap-3">
      <Row htmlFor="equalizer" label="Equalizer" description={description + (choosesOutput ? perOutput : '')}>
        <Select id="equalizer" label="Equalizer" value={profile?.id ?? equalizer.preset} disabled={pending}
          options={[...presets, ...profiles.map(item => ({
            value: item.id, label: presetNames.has(item.name.toLowerCase()) ? `${item.name} (profile)` : item.name,
          }))]}
          onValueChange={select} className="w-44 max-w-full" />
      </Row>
      {profiles.length > 0 && <div className="-mx-0.5 flex max-h-36 flex-wrap gap-2 overflow-y-auto p-0.5" role="group" aria-label="Equalizer profiles">
        {profiles.map(item => (
          <Button key={item.id} size="sm" variant="outline" disabled={pending} aria-pressed={profile === item}
            className="max-w-full rounded-full aria-pressed:border-primary aria-pressed:bg-primary/10 aria-pressed:text-primary dark:aria-pressed:border-primary dark:aria-pressed:bg-primary/10"
            title={item.name} onClick={() => { if (profile !== item) select(item.id) }}>
            <Curve gains={isParametricEqualizerProfile(item) ? profileResponsePoints(item, 40) : item.bandsDb} compact />
            <span className="truncate">{item.name}</span>
            {isParametricEqualizerProfile(item) && <Badge tone="outline" className="px-1 py-0 text-[10px]" aria-hidden>PEQ</Badge>}
            {profile === item && <Check aria-hidden />}
          </Button>
        ))}
      </div>}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" disabled={!settings || pending} onClick={openAutoEq}><Headphones aria-hidden />AutoEq</Button>
        <Button variant="outline" size="sm" disabled={pending} onClick={openImport}><FileUp aria-hidden />Import EQ</Button>
        <Button variant="outline" size="sm" className="mr-auto" disabled={!settings || pending}
          onClick={() => { mutation.reset(); setName(''); setParametric('filters' in curve); setDialog('new') }}>
          <Plus aria-hidden />{equalizer.preset === 'off' ? 'New profile' : 'Save as new profile'}
        </Button>
        {profile && <div className="flex gap-3">
          <IconButton size="sm" label="Rename profile" disabled={pending} onClick={() => { mutation.reset(); setName(profile.name); setDialog('rename') }}><Pencil /></IconButton>
          <IconButton size="sm" label="Delete profile" disabled={pending} onClick={() => { mutation.reset(); setDialog('delete') }}><Trash2 /></IconButton>
        </div>}
      </div>
      {equalizer.preset !== 'off' && (
        <div role="group" aria-label={'filters' in curve ? 'Parametric equalizer' : 'Equalizer bands'} className="space-y-3 rounded-xl border bg-card/40 p-3">
          {'filters' in curve
            ? <ParametricEditor key={profile?.id} curve={curve} pending={pending} onChange={change}
                onImport={() => { mutation.reset(); setDialog('replace') }} />
            : <Bands gains={gains} pending={pending} change={bandsDb => change({ bandsDb, preampDb: manual })} />}
          <Preamp curve={curve} pending={pending} change={preampDb => change({ ...curve, preampDb })} />
          {profile && draft && (
            <div className="flex flex-wrap items-center justify-end gap-2">
              <span role="status" className="mr-auto text-xs text-muted-foreground">Unsaved changes</span>
              <Button size="sm" variant="ghost" disabled={pending} onClick={() => { mutation.reset(); setOutputEqualizer(key, { local, profileId: profile.id }) }}>Revert</Button>
              <Button size="sm" variant="primary" pending={pending && !dialog}
                onClick={() => mutation.mutate({ kind: 'update', id: profile.id, input: { ...curve, name: profile.name } })}>Save changes</Button>
            </div>
          )}
        </div>
      )}
      {!dialog && <FormError message={message} />}
      <Dialog open={dialog !== null && dialog !== 'delete'} onOpenChange={open => { if (!open) close() }}>
        {dialog === 'autoeq' ? (
          <AutoEqDialog outputDeviceLabel={outputDeviceLabel} error={message} pending={pending} resetError={mutation.reset}
            onSave={input => mutation.mutate({ kind: 'create', input })} />
        ) : dialog === 'import' || dialog === 'replace' ? (
          <ImportEqualizerDialog replace={dialog === 'replace' && Boolean(profile)} onImport={input => {
            change({ ...input, mode: 'parametric', source: 'Equalizer APO' }, dialog === 'import')
            close()
          }} />
        ) : (
          <DialogContent title={dialog === 'rename' ? 'Rename profile' : 'New profile'}
            description={dialog === 'rename' ? undefined : equalizer.preset === 'off' || !sameMode
              ? 'Start with a flat curve, then adjust it for this output.' : 'Save the current curve and preamp as a separate profile.'}>
            <DialogForm submitLabel={dialog === 'rename' ? 'Rename' : 'Save profile'} pending={pending}
              errors={{ form: message }} disabled={!name.trim()} onSubmit={() => {
                if (dialog === 'rename' && profile) {
                  const { id, ...saved } = profile
                  mutation.mutate({ kind: 'update', id, input: { ...saved, name: name.trim() } })
                } else {
                  mutation.mutate({ kind: 'create', input: { ...newCurve, name: name.trim() } })
                }
              }}>
              <Field htmlFor={nameId} label="Profile name">
                <Input id={nameId} value={name} onChange={event => setName(event.target.value)} maxLength={60} disabled={pending} placeholder="e.g. Evening listening" />
              </Field>
              {dialog === 'new' && <>
                <div role="group" aria-label="Equalizer type" className="flex flex-wrap gap-1 rounded-xl bg-muted p-1">
                  <Button size="sm" className="flex-1" disabled={pending} aria-pressed={!parametric}
                    variant={parametric ? 'ghost' : 'outline'} onClick={() => setParametric(false)}>10-band graphic</Button>
                  <Button size="sm" className="flex-1" disabled={pending} aria-pressed={parametric}
                    variant={parametric ? 'outline' : 'ghost'} onClick={() => setParametric(true)}>Parametric</Button>
                </div>
                <div className="flex flex-col items-start">
                  <Button variant="ghost" size="sm" disabled={pending} onClick={openAutoEq}><Headphones aria-hidden />Browse AutoEq headphones</Button>
                  <Button variant="ghost" size="sm" disabled={pending} onClick={openImport}><FileUp aria-hidden />Import Equalizer APO text</Button>
                </div>
              </>}
            </DialogForm>
          </DialogContent>
        )}
      </Dialog>
      {profile && <ConfirmDialog open={dialog === 'delete'} onOpenChange={open => { if (!open) close() }} title="Delete profile?"
        description={`“${profile.name}” will be removed ${external ? (desktop ? 'from this computer' : 'from this browser') : 'from all your devices'}. This can’t be undone.`}
        confirmLabel="Delete" onConfirm={() => mutation.mutateAsync({ kind: 'delete', id: profile.id })} />}
    </div>
  )
}

function Bands({ gains, change, pending }: { gains: EqGains; change: (gains: number[]) => void; pending: boolean }) {
  return (
    <div className="relative grid grid-cols-5 gap-y-3 @[30rem]:grid-cols-10">
      <Curve gains={gains} />
      {EQ_BANDS.map((frequency, index) => (
        <div key={frequency} className="flex min-w-0 flex-col items-center gap-1.5">
          <span aria-hidden className="text-xs tabular text-muted-foreground">{formatGain(gains[index]!)}</span>
          <div className="h-24">
            <Slider label={frequency >= 1000 ? `${frequency / 1000} kHz` : `${frequency} Hz`} orientation="vertical"
              min={-EQ_MAX_DB} max={EQ_MAX_DB} step={0.5} value={gains[index]!} disabled={pending}
              valueText={`${formatGain(gains[index]!)} dB`} onValueChange={gain => change(gains.map((value, band) => band === index ? gain : value))} />
          </div>
          <span aria-hidden className="text-xs tabular">{formatBand(frequency)}</span>
        </div>
      ))}
    </div>
  )
}

function Preamp({ curve, pending, change }: { curve: ProfileCurve; pending: boolean; change: (value: number | null) => void }) {
  const manual = curve.preampDb
  const parametric = 'filters' in curve
  const level = manual ?? (parametric ? automaticParametricPreamp(curve.filters) : preampDb(curve.bandsDb))
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-xs">
        <span>Preamp <span className="ml-1 tabular text-muted-foreground">{formatGain(level)} dB</span></span>
        <label className="flex items-center gap-2">Automatic
          <Switch aria-label="Automatic preamp" checked={manual === null} disabled={pending} onCheckedChange={auto => change(auto ? null : level)} />
        </label>
      </div>
      {manual !== null && <Slider label="Preamp" min={parametric ? -24 : -12} max={parametric ? 12 : 6} step={parametric ? 0.1 : 0.5} value={manual} valueText={`${formatGain(level)} dB`} disabled={pending} onValueChange={change} />}
    </>
  )
}

/** The same curve on the profile button and through the centres of the ten slider thumbs. */
function Curve({ gains, compact = false }: { gains: EqGains; compact?: boolean }) {
  const gradient = useId()
  const scale = EQ_MAX_DB / Math.max(EQ_MAX_DB, ...gains.map(Math.abs))
  const y = gains.map(gain => 12 - gain * scale)
  const path = gains.length !== EQ_BANDS.length
    ? y.map((point, i) => `${i ? 'L' : 'M'}${5 + 90 * i / (y.length - 1)} ${point}`).join(' ')
    : y.map((point, i) => i
      ? `C${i * 10} ${y[i - 1]} ${i * 10} ${point} ${i * 10 + 5} ${point}`
      : `M5 ${point}`).join(' ')
  return (
    <svg aria-hidden viewBox="0 0 100 24" preserveAspectRatio="none"
      className={compact ? 'size-10 h-5 overflow-visible text-primary' : 'pointer-events-none absolute inset-x-0 top-7 hidden h-21 w-full overflow-visible text-primary @[30rem]:block'}>
      <defs>
        <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="currentColor" stopOpacity=".4" /><stop offset="1" stopColor="currentColor" stopOpacity=".02" />
        </linearGradient>
      </defs>
      <path d="M0 12H100" stroke="currentColor" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" opacity={0.45} />
      <path d={`${path} V24 H5 Z`} fill={`url(#${gradient})`} />
      <path d={path} stroke="currentColor" strokeWidth={compact ? 1.5 : 2} vectorEffect="non-scaling-stroke" fill="none" strokeLinecap="round" />
    </svg>
  )
}
