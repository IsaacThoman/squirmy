import { queryKeys } from '@squirmy/contracts/runtime'
import type { UserSettings } from '@squirmy/contracts'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { errorMessage } from '@/api/errors'
import { useUserSettings } from '@/api/queries'
import { useApi } from '@/api/services'
import { Button } from '@/components/ui/button'
import { FormError } from '@/components/ui/input'
import { Row } from '@/components/ui/section'
import { Select, type SelectOption } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { isDesktopRuntime } from '@/lib/desktop'
import { localStorageLocation } from '@/lib/device'
import { setAudioSettings, useAudioSettings } from '@/player/audio-settings'
import { CROSSFADE_SECONDS } from '@/player/engine/crossfade-engine'
import { useOutputDevice } from '@/player/engine/engine-context'
import { EqualizerSettings } from './EqualizerSettings'

// The select's values are strings; the setting is a number of seconds.
const crossfadeOptions: SelectOption<string>[] = CROSSFADE_SECONDS.map(seconds => ({ value: String(seconds), label: seconds ? `${seconds} seconds` : 'Off' }))

/** Radix's select has no empty value, which is `setSinkId`'s default. */
const DEFAULT_DEVICE = 'default'

/** Settings → Playback controls for adaptive quality, crossfade, equalizer and output. */
export function SoundSettings({ userId, choosesOutput, external }: { userId: string; choosesOutput: boolean; external: boolean }) {
  const { crossfadeSeconds, smartTransitions } = useAudioSettings()
  const outputDevice = useOutputDevice()
  const [outputs, setOutputs] = useOutputs()
  const outputDeviceLabel = outputDevice
    ? outputs?.devices.find(device => device.id === outputDevice)?.label
    : outputs?.defaultLabel
  return (
    <>
      <AdaptiveQualitySetting />
      <Row htmlFor="crossfade" label="Crossfade" description={`Fades each song into the next. Songs of an album played in order still follow each other without a gap. Kept ${localStorageLocation()}.`}>
        <Select id="crossfade" label="Crossfade" value={String(crossfadeSeconds)} options={crossfadeOptions} onValueChange={seconds => setAudioSettings({ crossfadeSeconds: Number(seconds) })} className="w-40" />
      </Row>
      {crossfadeSeconds > 0 && (
        <Row htmlFor="smart-transitions" label="Smart transitions" description="Fits each crossfade to the songs: a song that fades out is blended over its fade-out, one that ends abruptly is cut close to the next, within the length above. Silence at either end is always skipped.">
          <Switch id="smart-transitions" checked={smartTransitions} onCheckedChange={on => setAudioSettings({ smartTransitions: on })} />
        </Row>
      )}
      {choosesOutput && <OutputDevice value={outputDevice} outputs={outputs} setOutputs={setOutputs} />}
      <EqualizerSettings key={outputDevice} userId={userId} outputDevice={outputDevice} outputDeviceLabel={outputDeviceLabel} external={external} choosesOutput={choosesOutput} />
    </>
  )
}

function AdaptiveQualitySetting() {
  const api = useApi()
  const queryClient = useQueryClient()
  const { data: settings } = useUserSettings()
  const update = useMutation({
    mutationFn: (adaptiveQuality: boolean) => api.userdata.updateSettings({ adaptiveQuality }),
    onSuccess: ({ adaptiveQuality }) => {
      queryClient.setQueryData<UserSettings>(queryKeys.settings(), current => current && { ...current, adaptiveQuality })
    },
  })
  if (!settings) return null
  return (
    <>
      <Row htmlFor="adaptive-quality" label="Adaptive quality" description="Lowers streaming quality after repeated buffering and raises it again when playback is stable.">
        <Switch id="adaptive-quality" checked={settings.adaptiveQuality} disabled={update.isPending} onCheckedChange={adaptiveQuality => update.mutate(adaptiveQuality)} />
      </Row>
      <FormError message={update.error ? `Couldn’t save adaptive quality. ${errorMessage(update.error)}` : undefined} />
    </>
  )
}

type OutputDevices = { devices: { id: string; label: string }[]; named: boolean; defaultLabel?: string }

/** The audio outputs the browser names to the page. Without a permission it names none. */
async function listOutputs(): Promise<OutputDevices> {
  const all = await navigator.mediaDevices.enumerateDevices()
  // "default" and "communications" are the system's choices, which "System default" already is.
  const outputs = all.filter(device => device.kind === 'audiooutput' && device.deviceId && device.deviceId !== 'default' && device.deviceId !== 'communications')
  const defaultLabel = all.find(device => device.kind === 'audiooutput' && device.deviceId === 'default')?.label.replace(/^Default\s*[-–]\s*/i, '')
  return { devices: outputs.map(device => ({ id: device.deviceId, label: device.label })), named: outputs.some(device => device.label), defaultLabel }
}

type AudioOutputPicker = { selectAudioOutput?: () => Promise<MediaDeviceInfo> }

function useOutputs() {
  const [outputs, setOutputs] = useState<OutputDevices | null>(null)
  useEffect(() => {
    const media = navigator.mediaDevices
    if (!media?.enumerateDevices) return
    let live = true
    const refresh = () => listOutputs().then(next => { if (live) setOutputs(next) }, () => {})
    refresh()
    media.addEventListener?.('devicechange', refresh)
    return () => {
      live = false
      media.removeEventListener?.('devicechange', refresh)
    }
  }, [])
  return [outputs, setOutputs] as const
}

function outputDescription(refused: boolean, named: boolean) {
  if (isDesktopRuntime()) {
    if (refused) return 'Squirmy couldn’t list your devices. Music plays through the system output.'
    if (named) return 'Where Squirmy plays music on this computer.'
    return 'Squirmy needs microphone access to list speakers and headphones. It turns the microphone off at once and records nothing.'
  }
  if (refused) return 'Your browser didn’t allow it, so Squirmy plays through the system’s output.'
  if (named) return 'Where this browser plays music. Kept in this browser.'
  return 'Your browser names its speakers and headphones only to sites that may use the microphone. Squirmy turns the microphone off at once and records nothing.'
}

function OutputDevice({ value, outputs, setOutputs }: {
  value: string; outputs: OutputDevices | null; setOutputs: (outputs: OutputDevices) => void
}) {
  const [refused, setRefused] = useState(false)

  // Where the browser has its own device chooser, it asks nothing more; elsewhere the page may
  // list outputs only once it may use the microphone, which is stopped as soon as it is granted.
  const findDevices = async () => {
    setRefused(false)
    const media = navigator.mediaDevices as MediaDevices & AudioOutputPicker
    try {
      if (media.selectAudioOutput) {
        const chosen = await media.selectAudioOutput()
        setAudioSettings({ outputDevice: chosen.deviceId })
      } else {
        const stream = await media.getUserMedia({ audio: true })
        for (const track of stream.getTracks()) track.stop()
      }
      setOutputs(await listOutputs())
    } catch {
      setRefused(true)
    }
  }

  const devices = outputs?.devices ?? []
  const known = devices.some(device => device.id === value)
  const options: SelectOption<string>[] = [{ value: DEFAULT_DEVICE, label: 'System default' }, ...devices.map(device => ({ value: device.id, label: device.label || 'Output device' }))]
  const listed = Boolean(outputs?.named || known)
  return (
    <Row htmlFor={listed ? 'output-device' : undefined} label="Output" description={outputDescription(refused, !!outputs?.named)}>
      {listed ? (
        <Select
          id="output-device"
          label="Output"
          value={known ? value : DEFAULT_DEVICE}
          options={options}
          onValueChange={next => setAudioSettings({ outputDevice: next === DEFAULT_DEVICE ? '' : next })}
          className="w-52"
        />
      ) : (
        <Button size="sm" variant="outline" onClick={() => void findDevices()}>Choose a device</Button>
      )}
    </Row>
  )
}
