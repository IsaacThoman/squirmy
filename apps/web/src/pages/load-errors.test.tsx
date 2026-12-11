import { ApiError } from '@squirmy/client-core'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { AppRoutes } from '@/App'
import { userSettings } from '@/fixtures/server'
import { fakeServices } from '@/test/fake-services'
import { renderWithApp } from '@/test/render'

/** A refusal the query client does not retry, so the tests do not wait out its backoff. */
const refused = () => new ApiError(403, 'forbidden', 'The server said no.')

describe('a read that fails says so where its content would be, with a retry', () => {
  it('Add music: the upload panel fails on its own, and the imports list still shows', async () => {
    const fake = fakeServices()
    fake.api.imports.options.mockRejectedValueOnce(refused())
    renderWithApp(<AppRoutes />, '/imports', fake.services)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Uploading did not load')
    expect(await screen.findByRole('link', { name: 'Blue Hour' })).toBeInTheDocument()
    await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('heading', { name: 'Drop music here' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('Add music: a failed imports list leaves the upload panel usable', async () => {
    const fake = fakeServices()
    fake.api.imports.list.mockRejectedValueOnce(refused())
    renderWithApp(<AppRoutes />, '/imports', fake.services)
    expect(await screen.findByRole('alert')).toHaveTextContent('Your imports did not load')
    expect(await screen.findByRole('heading', { name: 'Drop music here' })).toBeInTheDocument()
  })

  it('Admin: server settings', async () => {
    const fake = fakeServices()
    fake.api.admin.settings.mockRejectedValueOnce(refused())
    renderWithApp(<AppRoutes />, '/admin/settings', fake.services)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The server settings did not load')
    expect(alert).toHaveTextContent('The server said no.')
    await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByLabelText('Server name')).toBeInTheDocument()
  })

  it('Admin: users fail while invites still list', async () => {
    const fake = fakeServices()
    fake.api.admin.users.mockRejectedValueOnce(refused())
    renderWithApp(<AppRoutes />, '/admin/users', fake.services)
    expect(await screen.findByRole('alert')).toHaveTextContent('The users did not load')
    expect(screen.getAllByRole('alert')).toHaveLength(1)
  })

  it('Admin: providers fail while the policy still shows', async () => {
    const fake = fakeServices()
    fake.api.acquisition.providers.mockRejectedValueOnce(refused())
    renderWithApp(<AppRoutes />, '/admin/providers', fake.services)
    expect(await screen.findByRole('alert')).toHaveTextContent('The providers did not load')
    expect(await screen.findByRole('switch', { name: 'Prefer lossless' })).toBeInTheDocument()
  })

  it('Admin: library folders', async () => {
    const fake = fakeServices()
    fake.api.library.roots.mockRejectedValue(refused())
    renderWithApp(<AppRoutes />, '/admin/library', fake.services)
    expect(await screen.findByText('The folders did not load')).toBeInTheDocument()
  })

  it('Settings: playback, scrobbling and app passwords', async () => {
    const fake = fakeServices()
    fake.api.userdata.settings.mockRejectedValue(refused())
    fake.api.scrobble.status.mockRejectedValue(refused())
    fake.api.auth.appPasswords.mockRejectedValue(refused())
    renderWithApp(<AppRoutes />, '/settings/playback', fake.services)
    const dialog = await screen.findByRole('dialog')
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Your playback settings did not load')
    // What does not depend on the failed read stays.
    expect(within(dialog).getByLabelText('This browser’s name')).toBeInTheDocument()

    await userEvent.click(within(dialog).getByRole('button', { name: 'Scrobbling' }))
    expect(await within(dialog).findByText('Your now-playing sharing setting did not load')).toBeInTheDocument()
    expect(await within(dialog).findByText('Your scrobbling connections did not load')).toBeInTheDocument()
    await userEvent.click(within(dialog).getByRole('button', { name: 'App passwords' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Your app passwords did not load')
  })

  it('Settings: routes showRatings and shareActivity save errors to their own sections and restores previous values offline', async () => {
    const fake = fakeServices()
    fake.api.userdata.updateSettings.mockRejectedValue(new TypeError('Offline'))
    fake.api.userdata.settings
      .mockResolvedValueOnce({ ...userSettings, showRatings: false, shareActivity: false })
      .mockRejectedValue(new TypeError('Offline'))
    renderWithApp(<AppRoutes />, '/settings/library', fake.services)
    const dialog = await screen.findByRole('dialog')
    const ratings = await within(dialog).findByRole('switch', { name: 'Show star ratings' })
    expect(ratings).toHaveAttribute('aria-checked', 'false')
    await userEvent.click(ratings)
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Couldn’t save that change')
    // Rolled back optimistically even when refetch fails offline.
    expect(ratings).toHaveAttribute('aria-checked', 'false')

    await userEvent.click(within(dialog).getByRole('button', { name: 'Scrobbling' }))
    const activity = await within(dialog).findByRole('switch', { name: 'Share listening activity' })
    expect(activity).toHaveAttribute('aria-checked', 'false')
    await userEvent.click(activity)
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Couldn’t save that change')
    expect(activity).toHaveAttribute('aria-checked', 'false')
  })

  it('Wantlist: shows a load error with retry instead of hanging on a skeleton', async () => {
    const fake = fakeServices()
    fake.api.userdata.wants.mockRejectedValueOnce(refused())
    renderWithApp(<AppRoutes />, '/wantlist', fake.services)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('This page did not load')
    await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('heading', { name: 'Wantlist' })).toBeInTheDocument()
  })

  it('JoinJamPage: shows a retryable error on transient failure and ended-session copy on 404', async () => {
    const fake = fakeServices()
    fake.api.sessions.jam.mockRejectedValueOnce(new ApiError(503, 'unavailable', 'Temporarily unavailable'))
    const { unmount } = renderWithApp(<AppRoutes />, '/jam/abcdefghijklmnopqrstuv', fake.services)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Couldn’t load this listening session')
    expect(screen.queryByText('This listening session has ended')).toBeNull()
    await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('heading', { name: /Listen with / })).toBeInTheDocument()
    unmount()

    const gone = fakeServices()
    gone.api.sessions.jam.mockRejectedValueOnce(new ApiError(404, 'not_found', 'Not found'))
    renderWithApp(<AppRoutes />, '/jam/abcdefghijklmnopqrstuv', gone.services)
    expect(await screen.findByRole('heading', { name: 'This listening session has ended' })).toBeInTheDocument()
  })
})
