import { ApiError } from '@squirmy/client-core'
import { queryKeys, type EqualizerProfile, type EqualizerProfileInput, type UserSettings } from '@squirmy/contracts'
import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { userSettings } from '@/fixtures/server'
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

function renderEqualizer() {
  const { services } = fakeServices()
  const settings = (equalizerProfiles: EqualizerProfile[]): UserSettings => ({ ...userSettings, equalizerProfiles })
  const create = vi.fn(async (input: EqualizerProfileInput) => settings([road, { ...input, id: studio.id }]))
  const update = vi.fn(async (id: string, input: EqualizerProfileInput) => settings([{ ...input, id }]))
  const remove = vi.fn(async (_id: string) => settings([]))
  Object.assign(services.api.userdata, {
    settings: async () => settings([road]),
    createEqualizerProfile: create, updateEqualizerProfile: update, deleteEqualizerProfile: remove,
  })
  const { queryClient } = renderWithApp(<EqualizerSettings userId="me" outputDevice="usb" external={false} choosesOutput />, '/', services)
  const sync = (profiles: EqualizerProfile[]) => act(() => { queryClient.setQueryData(queryKeys.settings(), settings(profiles)) })
  return { create, update, remove, sync, queryClient }
}

afterEach(() => {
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
