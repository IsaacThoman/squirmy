import { ApiError, formatEqualizerApo } from '@squirmy/client-core'
import { MAX_PARAMETRIC_FILTERS, queryKeys } from '@squirmy/contracts/runtime'
import type { ParametricEqualizerProfile, EqualizerProfile, EqualizerProfileInput, UserSettings } from '@squirmy/contracts'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { userSettings } from '@/fixtures/server'
import * as audio from '@/player/audio-settings'
import { getAudioSettings, outputEqualizer, readOutputKey, reloadAudioSettings, setOutputEqualizer } from '@/player/audio-settings'
import { DEFAULT_EQUALIZER } from '@/player/engine/equalizer'
import { fakeServices } from '@/test/fake-services'
import { renderWithApp } from '@/test/render'
import { EqualizerSettings } from './EqualizerSettings'

const road: EqualizerProfile = { id: 'road', name: 'Road trip', bandsDb: [5, 4, 3, 2, 1, 0, 0, 0, -1, -1], preampDb: -3 }
const studio: EqualizerProfile = { id: 'studio', name: 'Studio', bandsDb: Array(10).fill(0), preampDb: null }
const button = (name: string) => screen.getByRole('button', { name })
const selector = () => screen.getByRole('combobox', { name: 'Equalizer' })
const lowest = () => screen.getByRole('slider', { name: '31 Hz' })

function renderEqualizer(profiles: EqualizerProfile[] = [road], outputDeviceLabel?: string) {
  const { services } = fakeServices()
  const settings = (equalizerProfiles: EqualizerProfile[]): UserSettings => ({ ...userSettings, equalizerProfiles })
  const create = vi.fn(async (input: EqualizerProfileInput) => settings([road, { ...input, id: studio.id }]))
  const update = vi.fn(async (id: string, input: EqualizerProfileInput) => settings([{ ...input, id }]))
  const remove = vi.fn(async (_id: string) => settings([]))
  Object.assign(services.api.userdata, {
    settings: async () => settings(profiles),
    createEqualizerProfile: create, updateEqualizerProfile: update, deleteEqualizerProfile: remove,
  })
  const { queryClient, unmount } = renderWithApp(<EqualizerSettings userId="me" outputDeviceLabel={outputDeviceLabel} outputDevice="usb" external={false} choosesOutput />, '/', services)
  const sync = (profiles: EqualizerProfile[]) => act(() => { queryClient.setQueryData(queryKeys.settings(), settings(profiles)) })
  return { create, update, remove, sync, queryClient, unmount }
}

afterEach(() => {
  vi.restoreAllMocks()
  Reflect.deleteProperty(navigator, 'clipboard')
  localStorage.clear()
  reloadAudioSettings()
})

describe('Equalizer profiles', () => {
  it('starts with a preset or saved curve, keeps a failed save editable, then selects a separate copy', async () => {
    const { create } = renderEqualizer()
    create.mockRejectedValueOnce(new ApiError(409, 'equalizer_profile_name_taken', 'That name is taken.'))
    await userEvent.click(await screen.findByRole('button', { name: road.name }))
    expect(screen.getByRole('slider', { name: 'Preamp' })).toHaveAttribute('aria-valuetext', '−3 dB')
    await userEvent.click(button('Save as new profile'))
    const input = screen.getByRole('textbox', { name: 'Profile name' })
    await userEvent.type(input, road.name)
    await userEvent.click(button('Save profile'))
    expect(await screen.findByRole('alert')).toHaveTextContent('That name is taken.')
    await userEvent.clear(input)
    await userEvent.type(input, ' Studio {Enter}')
    await waitFor(() => expect(selector()).toHaveTextContent('Studio'))
    expect(create).toHaveBeenLastCalledWith({ name: 'Studio', bandsDb: road.bandsDb, preampDb: -3 })
    expect(button(road.name)).toHaveAttribute('aria-pressed', 'false')
    expect(button('Studio')).toHaveAttribute('aria-pressed', 'true')
  })

  it('auditions band and preamp changes locally, supports revert, and saves on request', async () => {
    const { update } = renderEqualizer()
    await userEvent.click(await screen.findByRole('button', { name: road.name }))
    lowest().focus()
    await userEvent.keyboard('{ArrowUp}')
    expect(lowest()).toHaveAttribute('aria-valuetext', '+5.5 dB')
    await userEvent.click(button('Revert'))
    expect(lowest()).toHaveAttribute('aria-valuetext', '+5 dB')
    await userEvent.click(screen.getByRole('switch', { name: 'Automatic preamp' }))
    lowest().focus()
    await userEvent.keyboard('{ArrowDown}')
    expect(update).not.toHaveBeenCalled()
    await userEvent.click(button('Save changes'))
    expect(update).toHaveBeenCalledWith(road.id, { name: road.name, bandsDb: [4.5, ...road.bandsDb.slice(1)], preampDb: null })
    await waitFor(() => expect(screen.queryByText('Unsaved changes')).toBeNull())
  })

  it('renames without changing the curve and only deletes after confirmation', async () => {
    const { update, remove } = renderEqualizer()
    await userEvent.click(await screen.findByRole('button', { name: road.name }))
    await userEvent.click(button('Rename profile'))
    const input = screen.getByRole('textbox', { name: 'Profile name' })
    await userEvent.clear(input)
    await userEvent.type(input, 'Car{Enter}')
    await waitFor(() => expect(selector()).toHaveTextContent('Car'))
    expect(update).toHaveBeenCalledWith(road.id, { name: 'Car', bandsDb: road.bandsDb, preampDb: -3 })
    await userEvent.click(button('Delete profile'))
    expect(remove).not.toHaveBeenCalled()
    await userEvent.click(button('Delete'))
    await waitFor(() => expect(selector()).toHaveTextContent('Off'))
    expect(remove).toHaveBeenCalledWith(road.id)
    expect(screen.queryByRole('slider')).toBeNull()
  })

  it('follows remote changes and deletion on the selected output', async () => {
    const { sync } = renderEqualizer()
    await userEvent.click(await screen.findByRole('button', { name: road.name }))
    sync([{ ...road, name: 'Headphones', bandsDb: studio.bandsDb }])
    await waitFor(() => expect(selector()).toHaveTextContent('Headphones'))
    expect(lowest()).toHaveAttribute('aria-valuetext', '0 dB')
    sync([])
    await waitFor(() => expect(selector()).toHaveTextContent('Off'))
  })

  it('ignores a delayed save response once the account and its cached settings have been replaced', async () => {
    const { create, queryClient } = renderEqualizer()
    let finish!: (settings: UserSettings) => void
    const saving = new Promise<UserSettings>(resolve => { finish = resolve })
    create.mockReturnValueOnce(saving)
    await userEvent.click(await screen.findByRole('button', { name: road.name }))
    await userEvent.click(button('Save as new profile'))
    await userEvent.type(screen.getByRole('textbox', { name: 'Profile name' }), 'Studio{Enter}')
    expect(create).toHaveBeenCalledOnce()
    const next = { ...userSettings, equalizerProfiles: [] }
    await act(async () => {
      queryClient.removeQueries({ queryKey: queryKeys.settings() })
      queryClient.setQueryData(queryKeys.settings(), next)
      finish({ ...userSettings, equalizerProfiles: [road, studio] })
      await saving
    })
    expect(queryClient.getQueryData(queryKeys.settings())).toEqual(next)
  })

  it('restores a distinct choice for each account and output, with no profile names in local audio settings', () => {
    const key = readOutputKey('me', 'usb')
    setOutputEqualizer(key, { local: DEFAULT_EQUALIZER, profileId: road.id })
    setOutputEqualizer(readOutputKey('me', ''), { local: DEFAULT_EQUALIZER, profileId: studio.id })
    reloadAudioSettings()
    const resolve = (user: string, output: string) => outputEqualizer(getAudioSettings(), readOutputKey(user, output), [road, studio])
    expect(resolve('me', 'usb').profile).toBe(road)
    expect(resolve('me', '').profile).toBe(studio)
    expect(resolve('other', 'usb').equalizer).toEqual(DEFAULT_EQUALIZER)
    expect(JSON.stringify(getAudioSettings())).not.toContain(road.name)
  })
})

const phones: ParametricEqualizerProfile = {
  id: 'phones', name: 'Headphones', mode: 'parametric', preampDb: null, source: 'AutoEq · oratory1990 · over-ear',
  filters: [{ type: 'peaking', frequencyHz: 1000, gainDb: 4, q: 1.41 }],
}
const currentChoice = () => getAudioSettings().equalizers[readOutputKey('me', 'usb')]
const numberField = (name: string) => screen.getByRole('spinbutton', { name })
const profileName = () => screen.getByRole('textbox', { name: 'Profile name' })

describe('Parametric equalizer', () => {
  it('starts flat in either mode and defaults to the current mode when copying a profile', async () => {
    const { create } = renderEqualizer()
    await screen.findByRole('button', { name: road.name })
    await userEvent.click(button('New profile'))
    expect(button('10-band graphic')).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(button('Parametric'))
    await userEvent.type(profileName(), 'Desk{Enter}')
    await waitFor(() => expect(selector()).toHaveTextContent('Desk'))
    expect(create).toHaveBeenCalledWith({ name: 'Desk', mode: 'parametric', preampDb: null, filters: [] })
    await userEvent.click(button('Add filter'))
    expect(numberField('Filter 1 frequency (Hz)')).toHaveValue(1000)
    await userEvent.click(button('Save as new profile'))
    expect(button('Parametric')).toHaveAttribute('aria-pressed', 'true')
    expect(button('Browse AutoEq headphones')).toBeEnabled()
    expect(button('Import Equalizer APO text')).toBeEnabled()
  })

  it('auditions a synced profile, recognizes restored filters and saves the edited curve with its source', async () => {
    const { update } = renderEqualizer([phones])
    await userEvent.click(await screen.findByRole('button', { name: phones.name }))
    expect(screen.getByText(phones.source!)).toBeInTheDocument()
    expect(screen.getByRole('img', { name: /Frequency response.*±12 dB/ })).toBeInTheDocument()
    const enable = screen.getByRole('switch', { name: 'Enable filter 1' })
    await userEvent.click(enable)
    expect(currentChoice().draft?.filters?.[0].enabled).toBe(false)
    await userEvent.click(enable)
    expect(screen.queryByText('Unsaved changes')).toBeNull()
    await userEvent.click(button('Add filter'))
    expect(numberField('Filter 2 Q')).toHaveValue(1.41)
    await userEvent.click(button('Delete filter 2'))
    expect(currentChoice().draft).toBeUndefined()
    const gain = numberField('Filter 1 gain (dB)')
    await userEvent.clear(gain)
    await userEvent.type(gain, '-16.5')
    expect(currentChoice().draft?.filters?.[0].gainDb).toBe(-16.5)
    expect(screen.getByRole('img', { name: /±18 dB/ })).toBeInTheDocument()
    await userEvent.click(button('Revert'))
    expect(gain).toHaveValue(4)
    const auto = screen.getByRole('switch', { name: 'Automatic preamp' })
    expect(auto).toBeChecked()
    await userEvent.click(auto)
    const preamp = screen.getByRole('slider', { name: 'Preamp' })
    expect(preamp).toHaveAttribute('aria-valuetext', '−4 dB')
    preamp.focus()
    await userEvent.keyboard('{ArrowDown}')
    expect(preamp).toHaveAttribute('aria-valuetext', '−4.1 dB')
    await userEvent.click(screen.getByRole('combobox', { name: 'Filter 1 type' }))
    await userEvent.click(screen.getByRole('option', { name: 'Low shelf' }))
    fireEvent.change(numberField('Filter 1 frequency (Hz)'), { target: { value: '105' } })
    fireEvent.change(numberField('Filter 1 Q'), { target: { value: '0.7' } })
    expect(update).not.toHaveBeenCalled()
    await userEvent.click(button('Save changes'))
    await waitFor(() => expect(screen.queryByText('Unsaved changes')).toBeNull())
    expect(update).toHaveBeenCalledWith(phones.id, {
      mode: 'parametric', name: phones.name, source: phones.source, preampDb: -4.1,
      filters: [{ type: 'lowshelf', frequencyHz: 105, gainDb: 4, q: 0.7 }],
    })
    await userEvent.click(auto)
    expect(currentChoice().draft?.preampDb).toBeNull()
  })

  it('rejects invalid imports and GraphicEQ, then imports and copies Equalizer APO text as Custom', async () => {
    const { create } = renderEqualizer()
    const writeText = vi.fn(async (_text: string) => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    await userEvent.click(button('Import EQ'))
    const field = screen.getByRole('textbox', { name: 'Equalizer APO text' })
    const paste = async (value: string) => {
      fireEvent.change(field, { target: { value } })
      await userEvent.click(button('Import'))
    }
    await paste('GraphicEQ: 20 2; 100 0')
    expect(screen.getByRole('alert')).toHaveTextContent('GraphicEQ')
    await paste('No filter here')
    expect(screen.getByRole('alert')).toHaveTextContent('No parametric filters')
    const text = 'Preamp: -3.5 dB\nFilter 1: OFF HSC Fc 6700 Hz Gain 3.5 dB Q 0.71'
    await paste(text)
    expect(selector()).toHaveTextContent('Custom')
    expect(screen.getByRole('switch', { name: 'Enable filter 1' })).not.toBeChecked()
    expect(currentChoice().local).toMatchObject({ mode: 'parametric', preampDb: -3.5, source: 'Equalizer APO' })
    expect(create).not.toHaveBeenCalled()
    await userEvent.click(button('Copy .txt'))
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument()
    expect(writeText).toHaveBeenCalledWith(text)
  })

  it('warns about skipped filters, limits file imports to 20, and reverts without modifying the synced profile', async () => {
    const { update } = renderEqualizer([phones])
    await userEvent.click(await screen.findByRole('button', { name: phones.name }))
    await userEvent.click(button('Import .txt'))
    const data = formatEqualizerApo({ preampDb: 0, filters: Array(MAX_PARAMETRIC_FILTERS + 1).fill(phones.filters[0]) })
    await userEvent.upload(screen.getByLabelText('Equalizer APO file'), new File([data], 'filters.txt', { type: 'text/plain' }))
    expect(await screen.findByText(/Skipping the last 1 filter/)).toBeInTheDocument()
    await userEvent.click(button('Import'))
    expect(button('Add filter')).toBeDisabled()
    expect(currentChoice().draft?.filters).toHaveLength(MAX_PARAMETRIC_FILTERS)
    await userEvent.click(button('Revert'))
    expect(currentChoice().draft).toBeUndefined()
    expect(update).not.toHaveBeenCalled()
    expect(screen.getByText(phones.source!)).toBeInTheDocument()
  })
})

describe('AutoEq headphones', () => {
  const hd650 = () => screen.findByRole('button', { name: /Sennheiser HD 650 oratory1990/ })
  it('suggests the output, filters compact searches and compares without touching stored audio', async () => {
    const preview = vi.spyOn(audio, 'setEqualizerPreview')
    const { create } = renderEqualizer([road], 'Sennheiser HD 650 (Bluetooth)')
    await userEvent.click(await screen.findByRole('button', { name: road.name }))
    const before = localStorage.getItem(audio.AUDIO_STORAGE_KEY)
    await userEvent.click(button('AutoEq'))
    const search = screen.getByRole('searchbox', { name: 'Search headphones' })
    expect(search).toHaveFocus()
    expect(await screen.findByText('Matches your Sennheiser HD 650 (Bluetooth)')).toBeInTheDocument()
    await userEvent.type(search, 'hd650')
    expect(screen.queryByText(/Matches your/)).toBeNull()
    await userEvent.click(button('In-ear'))
    expect(screen.getByText(/No matching headphones/)).toBeInTheDocument()
    await userEvent.click(button('Over-ear'))
    await userEvent.click(search)
    await userEvent.keyboard('{ArrowDown}')
    expect(await hd650()).toHaveFocus()
    await userEvent.keyboard('{Enter}{Tab}')
    const curve = audio.getEqualizerPreview()
    expect(curve).toMatchObject({ mode: 'parametric', preampDb: expect.any(Number), filters: expect.any(Array) })
    expect(preview).toHaveBeenLastCalledWith(curve)
    expect(profileName()).toHaveValue('Sennheiser HD 650')
    const listen = screen.getByRole('switch', { name: 'Hear AutoEq' })
    expect(listen).toHaveFocus()
    await userEvent.click(listen)
    expect(screen.getByText('Bypassed (Original)')).toBeInTheDocument()
    expect(preview).toHaveBeenLastCalledWith(audio.BYPASS_EQUALIZER_CURVE)
    await userEvent.click(listen)
    expect(preview).toHaveBeenLastCalledWith(curve)
    await userEvent.click(button('Close'))
    expect(preview).toHaveBeenLastCalledWith(null)
    expect(localStorage.getItem(audio.AUDIO_STORAGE_KEY)).toBe(before)
    expect(create).not.toHaveBeenCalled()
    expect(selector()).toHaveTextContent(road.name)
  })

  it('keeps the audition after a duplicate name and selects the saved profile on this output', async () => {
    const { create } = renderEqualizer()
    create.mockRejectedValueOnce(new ApiError(409, 'equalizer_profile_name_taken', 'That name is taken.'))
    await screen.findByRole('button', { name: road.name })
    await userEvent.click(button('New profile'))
    await userEvent.click(button('Browse AutoEq headphones'))
    await userEvent.click(await hd650())
    const curve = audio.getEqualizerPreview()
    await userEvent.click(button('Save profile'))
    expect(await screen.findByRole('alert')).toHaveTextContent('That name is taken.')
    expect(audio.getEqualizerPreview()).toEqual(curve)
    await userEvent.clear(profileName())
    await userEvent.type(profileName(), ' Desk phones {Enter}')
    await waitFor(() => expect(selector()).toHaveTextContent('Desk phones'))
    expect(create).toHaveBeenLastCalledWith({ ...curve, name: 'Desk phones', source: 'AutoEq · oratory1990 · over-ear' })
    expect(currentChoice().profileId).toBe(studio.id)
    expect(audio.getEqualizerPreview()).toBeNull()
  })

  it('ends the audition when Settings unmounts', async () => {
    const { unmount } = renderEqualizer()
    await screen.findByRole('button', { name: road.name })
    await userEvent.click(button('AutoEq'))
    await userEvent.click(await hd650())
    expect(audio.getEqualizerPreview()).not.toBeNull()
    unmount()
    expect(audio.getEqualizerPreview()).toBeNull()
  })
})
