import { ApiError, formatTotalDuration } from '@squirmy/client-core'
import type { CreateCustomMixRequest, CustomMixRun, MixDetail } from '@squirmy/contracts'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppRoutes } from '@/App'
import { customMix, customMixSummary, libraryArtists, mixes } from '@/fixtures/catalog'
import { fakeServices } from '@/test/fake-services'
import { renderWithApp } from '@/test/render'

const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
const createdId = '00000000-0000-4000-8600-0000000000ff'

/** Services where the user has the fixture custom mix, and a mix they make opens once made. */
function withMixes(mix: MixDetail = customMix) {
  const fake = fakeServices()
  fake.api.radio.mixes.mockResolvedValue({ items: [customMixSummary], nextCursor: null })
  let created: MixDetail | null = null
  fake.api.radio.createMix.mockImplementation(async (request: CreateCustomMixRequest) => {
    created = { ...customMix, id: createdId, name: request.name, description: request.description ?? '', config: request.config, schedule: request.schedule }
    return created
  })
  fake.api.radio.mix.mockImplementation(async (id: string) => {
    if (id === mix.id) return mix
    if (id === createdId && created) return created
    const found = mixes.find(item => item.id === id)
    if (!found) throw new ApiError(404, 'not_found', 'Not found')
    return found
  })
  return fake
}

/** Opens the builder from Library → Mixes, at its templates. */
async function openBuilder() {
  // The page's, not the sidebar's beside the user's mixes.
  await userEvent.click(await within(await screen.findByRole('main')).findByRole('button', { name: 'New mix' }))
  return screen.findByRole('dialog', { name: 'New mix' })
}

/** Opens the builder and starts from scratch: a recipe of the whole library, refreshed by hand. */
async function fromScratch() {
  const dialog = await openBuilder()
  await userEvent.click(within(dialog).getByRole('button', { name: /Start from scratch/ }))
  return dialog
}

const lastCreate = (api: ReturnType<typeof fakeServices>['api']) => api.radio.createMix.mock.calls.at(-1)![0]

describe('custom mixes', () => {
  describe('making one', () => {
    it('offers a way to make one from an empty Library → Mixes', async () => {
      const { services } = fakeServices()
      renderWithApp(<AppRoutes />, '/library?filter=mixes', services)
      expect(await screen.findByRole('heading', { name: 'No mixes yet' })).toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: 'Create a mix' }))
      expect(await screen.findByRole('dialog', { name: 'New mix' })).toBeInTheDocument()
    })

    it('starts from a template, and opens the mix once made', async () => {
      const { services, api } = withMixes()
      renderWithApp(<AppRoutes />, '/library?filter=mixes', services)
      const dialog = await openBuilder()
      for (const name of ['Discover Weekly', 'Release Radar', 'Trending Mix', 'Library Blend', 'Rediscover', 'Late Night Focus', 'Fresh on This Server', 'Start from scratch']) {
        expect(within(dialog).getByRole('button', { name: new RegExp(name) })).toBeInTheDocument()
      }
      await userEvent.click(within(dialog).getByRole('button', { name: /Release Radar/ }))
      expect(within(dialog).getByLabelText('Name')).toHaveValue('Release Radar')
      expect(within(dialog).getByRole('listitem', { name: 'Release radar' })).toBeInTheDocument()
      expect(within(dialog).getByText('Every Fri at 6:00 AM')).toBeInTheDocument()

      // Another template replaces the recipe.
      await userEvent.click(within(dialog).getByRole('button', { name: 'Templates' }))
      await userEvent.click(within(dialog).getByRole('button', { name: /Discover Weekly/ }))
      expect(within(dialog).getByLabelText('Name')).toHaveValue('Discover Weekly')
      expect(within(dialog).queryByRole('listitem', { name: 'Release radar' })).toBeNull()
      expect(within(dialog).getByRole('listitem', { name: 'Discover' })).toBeInTheDocument()

      await userEvent.click(within(dialog).getByRole('button', { name: 'Create mix' }))
      await waitFor(() => expect(api.radio.createMix).toHaveBeenCalledTimes(1))
      expect(lastCreate(api)).toEqual(expect.objectContaining({
        name: 'Discover Weekly',
        config: expect.objectContaining({
          sources: [
            { kind: 'discover', weight: 70, familiarity: 'new' },
            { kind: 'library', weight: 30, scope: 'library', focus: 'deepCuts' },
          ],
          cooldownRuns: 4,
        }),
        schedule: expect.objectContaining({ cadence: 'weekly', daysOfWeek: [1], hour: 6, timezone }),
      }))
      expect(await screen.findByRole('heading', { level: 1, name: 'Discover Weekly' })).toBeInTheDocument()
      expect(screen.queryByRole('dialog', { name: 'New mix' })).toBeNull()
    })

    it('asks for a name before making it', async () => {
      const { services, api } = withMixes()
      renderWithApp(<AppRoutes />, '/library?filter=mixes', services)
      const dialog = await fromScratch()
      expect(within(dialog).getByLabelText('Name')).toHaveValue('')
      await userEvent.click(within(dialog).getByRole('button', { name: 'Create mix' }))
      expect(await within(dialog).findByText('Give your mix a name.')).toBeInTheDocument()
      expect(within(dialog).getByLabelText('Name')).toHaveAttribute('aria-invalid', 'true')
      expect(api.radio.createMix).not.toHaveBeenCalled()
    })

    it('blends sources, each with its own share and settings', async () => {
      const { services, api } = withMixes()
      renderWithApp(<AppRoutes />, '/library?filter=mixes', services)
      const dialog = await fromScratch()
      await userEvent.type(within(dialog).getByLabelText('Name'), 'Blend')
      await userEvent.click(within(dialog).getByRole('button', { name: 'Add source' }))
      await userEvent.click(await screen.findByRole('menuitem', { name: /^Discover/ }))
      const sources = within(dialog).getByRole('list', { name: 'Sources' })
      expect(within(sources).getAllByRole('listitem').map(item => item.getAttribute('aria-label'))).toEqual(['Library', 'Discover'])
      // Library at 100 and Discover at 50: two thirds and one third.
      const shares = within(dialog).getByRole('list', { name: 'Share of each source' })
      expect(shares).toHaveTextContent('Library67%')
      expect(shares).toHaveTextContent('Discover33%')

      const discover = within(sources).getByRole('listitem', { name: 'Discover' })
      await userEvent.click(within(discover).getByRole('radio', { name: 'New to you' }))
      const library = within(sources).getByRole('listitem', { name: 'Library' })
      await userEvent.click(within(library).getByRole('radio', { name: 'All on this server' }))
      await userEvent.click(within(library).getByRole('radio', { name: 'Deep cuts' }))
      within(library).getByRole('slider', { name: 'Library share' }).focus()
      await userEvent.keyboard('{Home}')
      expect(shares).toHaveTextContent('Library2%')

      await userEvent.click(within(dialog).getByRole('button', { name: 'Create mix' }))
      await waitFor(() => expect(api.radio.createMix).toHaveBeenCalledTimes(1))
      expect(lastCreate(api).config.sources).toEqual([
        { kind: 'library', weight: 1, scope: 'server', focus: 'deepCuts' },
        { kind: 'discover', weight: 50, familiarity: 'new' },
      ])
    })

    it('removes a source, keeping one at least', async () => {
      const { services } = withMixes()
      renderWithApp(<AppRoutes />, '/library?filter=mixes', services)
      const dialog = await fromScratch()
      expect(within(dialog).queryByRole('button', { name: 'Remove Library' })).toBeNull()
      await userEvent.click(within(dialog).getByRole('button', { name: 'Add source' }))
      await userEvent.click(await screen.findByRole('menuitem', { name: /^Trending/ }))
      await userEvent.click(within(dialog).getByRole('button', { name: 'Remove Library' }))
      const sources = within(dialog).getByRole('list', { name: 'Sources' })
      expect(within(sources).getAllByRole('listitem').map(item => item.getAttribute('aria-label'))).toEqual(['Trending'])
      expect(within(dialog).queryByRole('button', { name: 'Remove Trending' })).toBeNull()
    })

    it('needs seeds for a seeds source, found by searching', async () => {
      const { services, api } = withMixes()
      renderWithApp(<AppRoutes />, '/library?filter=mixes', services)
      const dialog = await fromScratch()
      await userEvent.type(within(dialog).getByLabelText('Name'), 'Seeded')
      await userEvent.click(within(dialog).getByRole('button', { name: 'Add source' }))
      await userEvent.click(await screen.findByRole('menuitem', { name: /^Artists, albums & genres/ }))
      await userEvent.click(within(dialog).getByRole('button', { name: 'Create mix' }))
      expect(await within(dialog).findByText('Pick at least one artist, album, song or genre.')).toBeInTheDocument()
      expect(api.radio.createMix).not.toHaveBeenCalled()

      const [artist] = libraryArtists
      await userEvent.type(within(dialog).getByRole('combobox', { name: 'Seed artists' }), artist.name)
      await userEvent.click(await within(dialog).findByRole('option', { name: new RegExp(artist.name) }))
      expect(within(dialog).getByRole('button', { name: `Remove ${artist.name}` })).toBeInTheDocument()
      expect(within(dialog).queryByText('Pick at least one artist, album, song or genre.')).toBeNull()
      await userEvent.type(within(dialog).getByRole('combobox', { name: 'Seed genres' }), 'Shoegaze{Enter}')
      await userEvent.click(within(dialog).getByRole('radio', { name: 'Sound-first' }))

      await userEvent.click(within(dialog).getByRole('button', { name: 'Create mix' }))
      await waitFor(() => expect(api.radio.createMix).toHaveBeenCalledTimes(1))
      expect(lastCreate(api).config.sources[1]).toEqual({ kind: 'seeds', weight: 50, artists: [artist.id], albums: [], tracks: [], genres: ['Shoegaze'], mode: 'sonic' })
    })

    it('narrows the mix with filters, counted on their tab', async () => {
      const { services, api } = withMixes()
      renderWithApp(<AppRoutes />, '/library?filter=mixes', services)
      const dialog = await fromScratch()
      await userEvent.type(within(dialog).getByLabelText('Name'), 'Nineties')
      await userEvent.click(within(dialog).getByRole('tab', { name: /^Filters/ }))
      await userEvent.click(within(dialog).getByRole('switch', { name: 'Liked songs only' }))
      await userEvent.click(within(dialog).getByRole('switch', { name: 'Lossless only' }))
      await userEvent.type(within(dialog).getByRole('combobox', { name: 'Leave out genres' }), 'Metal{Enter}')
      await userEvent.type(within(dialog).getByLabelText('From year'), '1990')
      await userEvent.type(within(dialog).getByLabelText('To year'), '1980')
      within(dialog).getByRole('slider', { name: 'Highest energy' }).focus()
      await userEvent.keyboard('{ArrowLeft}{ArrowLeft}')
      expect(within(dialog).getByText('0–90%')).toBeInTheDocument()
      expect(within(dialog).getByRole('tab', { name: /^Filters/ })).toHaveTextContent('5')

      await userEvent.click(within(dialog).getByRole('button', { name: 'Create mix' }))
      expect(await within(dialog).findByText('The first year comes before the last.')).toBeInTheDocument()
      expect(api.radio.createMix).not.toHaveBeenCalled()
      await userEvent.clear(within(dialog).getByLabelText('To year'))
      await userEvent.type(within(dialog).getByLabelText('To year'), '1999')
      expect(within(dialog).queryByText('The first year comes before the last.')).toBeNull()

      await userEvent.click(within(dialog).getByRole('button', { name: 'Create mix' }))
      await waitFor(() => expect(api.radio.createMix).toHaveBeenCalledTimes(1))
      expect(lastCreate(api).config.filters).toEqual(expect.objectContaining({
        likedOnly: true, losslessOnly: true, excludeGenres: ['Metal'], yearFrom: 1990, yearTo: 1999, energyMax: 0.9, energyMin: null,
      }))
    })

    it('sets ordering, variety and keeps the mix out of recommendations', async () => {
      const { services, api } = withMixes()
      renderWithApp(<AppRoutes />, '/library?filter=mixes', services)
      const dialog = await fromScratch()
      await userEvent.type(within(dialog).getByLabelText('Name'), 'Focus')
      await userEvent.click(within(dialog).getByRole('tab', { name: 'Order & variety' }))
      await userEvent.click(within(dialog).getByRole('button', { name: 'More: Most songs per artist' }))
      await userEvent.click(within(dialog).getByRole('button', { name: 'Fewer: Avoid repeats from the last' }))
      await userEvent.click(within(dialog).getByRole('button', { name: 'Fewer: Avoid repeats from the last' }))
      expect(within(dialog).getByRole('group', { name: 'Avoid repeats from the last' })).toHaveTextContent('Off')
      await userEvent.click(within(dialog).getByRole('switch', { name: 'Don’t affect recommendations' }))
      expect(within(dialog).getByText(/Doesn’t affect recommendations/)).toBeInTheDocument()

      await userEvent.click(within(dialog).getByRole('button', { name: 'Create mix' }))
      await waitFor(() => expect(api.radio.createMix).toHaveBeenCalledTimes(1))
      expect(lastCreate(api).config).toEqual(expect.objectContaining({ maxPerArtist: 3, cooldownRuns: 0, excludeFromTaste: true, order: 'flow', trackCount: 30 }))
    })

    it('refreshes on a schedule in the browser’s time zone', async () => {
      const { services, api } = withMixes()
      renderWithApp(<AppRoutes />, '/library?filter=mixes', services)
      const dialog = await fromScratch()
      await userEvent.type(within(dialog).getByLabelText('Name'), 'Weekends')
      await userEvent.click(within(dialog).getByRole('tab', { name: 'Schedule' }))
      expect(within(dialog).getByRole('radio', { name: 'Manual only' })).toBeChecked()
      await userEvent.click(within(dialog).getByRole('radio', { name: 'Weekly' }))
      await userEvent.click(within(dialog).getByRole('button', { name: 'Monday' }))
      await userEvent.click(within(dialog).getByRole('button', { name: 'Create mix' }))
      expect(await within(dialog).findByText('Pick at least one day.')).toBeInTheDocument()
      expect(api.radio.createMix).not.toHaveBeenCalled()

      await userEvent.click(within(dialog).getByRole('button', { name: 'Saturday' }))
      await userEvent.click(within(dialog).getByRole('button', { name: 'Sunday' }))
      await userEvent.click(within(dialog).getByRole('combobox', { name: 'Time' }))
      await userEvent.click(await screen.findByRole('option', { name: '9:00 PM' }))
      expect(within(dialog).getByText(`Times are in ${timezone}.`)).toBeInTheDocument()
      await userEvent.click(within(dialog).getByRole('switch', { name: 'Pause schedule' }))
      expect(within(dialog).getAllByText('Paused · Every Sun, Sat at 9:00 PM').length).toBeGreaterThan(0)

      await userEvent.click(within(dialog).getByRole('button', { name: 'Create mix' }))
      await waitFor(() => expect(api.radio.createMix).toHaveBeenCalledTimes(1))
      expect(lastCreate(api).schedule).toEqual({ cadence: 'weekly', daysOfWeek: [0, 6], dayOfMonth: 1, hour: 21, timezone, paused: true })
    })

    it('previews what the recipe finds as it changes', async () => {
      const { services, api } = withMixes()
      renderWithApp(<AppRoutes />, '/library?filter=mixes', services)
      const dialog = await fromScratch()
      const preview = within(dialog).getByRole('complementary', { name: 'Preview' })
      expect(await within(preview).findByText(`${customMix.tracks.length} songs, ${formatTotalDuration(customMix.durationMs)}`)).toBeInTheDocument()
      const samples = within(preview).getByRole('list', { name: 'Sample songs' })
      expect(within(samples).getAllByRole('listitem')).toHaveLength(customMix.tracks.length)
      expect(samples).toHaveTextContent(customMix.tracks[0].title)
      expect(api.radio.previewMix).toHaveBeenLastCalledWith(expect.objectContaining({ sources: [{ kind: 'library', weight: 100, scope: 'library', focus: 'all' }] }), expect.anything())

      // A source with nothing to go on is not previewed until it has.
      await userEvent.click(within(dialog).getByRole('button', { name: 'Add source' }))
      await userEvent.click(await screen.findByRole('menuitem', { name: /^Artists, albums & genres/ }))
      expect(within(preview).getByText('Finish the recipe to see a preview')).toBeInTheDocument()
      await userEvent.click(within(dialog).getByRole('button', { name: 'Remove Artists, albums & genres' }))

      await userEvent.click(within(dialog).getByRole('radio', { name: 'Favorites' }))
      await waitFor(() => expect(api.radio.previewMix).toHaveBeenLastCalledWith(expect.objectContaining({ sources: [expect.objectContaining({ focus: 'favorites' })] }), expect.anything()))
    })

    it('says when nothing fits, and when the preview fails', async () => {
      const { services, api } = withMixes()
      api.radio.previewMix.mockResolvedValueOnce({ trackCount: 0, durationMs: 0, tracks: [] })
      renderWithApp(<AppRoutes />, '/library?filter=mixes', services)
      const dialog = await fromScratch()
      const preview = within(dialog).getByRole('complementary', { name: 'Preview' })
      expect(await within(preview).findByText('No songs match yet')).toBeInTheDocument()

      api.radio.previewMix.mockRejectedValue(new ApiError(503, 'unavailable', 'The server is busy.'))
      await userEvent.click(within(dialog).getByRole('radio', { name: 'Unheard' }))
      expect(await within(preview).findByText('Couldn’t preview this mix')).toBeInTheDocument()
      expect(within(preview).getByText('The server is busy.')).toBeInTheDocument()
      api.radio.previewMix.mockResolvedValue({ trackCount: 1, durationMs: customMix.tracks[0].durationMs, tracks: [customMix.tracks[0]] })
      await userEvent.click(within(preview).getByRole('button', { name: 'Try again' }))
      expect(await within(preview).findByText(/^1 song, /)).toBeInTheDocument()
    })

    it('says a refusal in the form and stays open', async () => {
      const { services, api } = withMixes()
      api.radio.createMix.mockRejectedValueOnce(new ApiError(409, 'custom_mix_limit', 'You have the most custom mixes you can make.'))
      renderWithApp(<AppRoutes />, '/library?filter=mixes', services)
      const dialog = await fromScratch()
      await userEvent.type(within(dialog).getByLabelText('Name'), 'One more')
      await userEvent.click(within(dialog).getByRole('button', { name: 'Create mix' }))
      expect(await within(dialog).findByRole('alert')).toHaveTextContent('You have the most custom mixes you can make.')
      expect(screen.getByRole('dialog', { name: 'New mix' })).toBeInTheDocument()
    })

    it('makes a custom mix from a mix made for the user', async () => {
      const { services, api } = withMixes()
      const [daily] = mixes
      renderWithApp(<AppRoutes />, `/mix/${daily.id}`, services)
      expect(await screen.findByRole('heading', { level: 1, name: daily.name })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Save to library' })).toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: 'More options' }))
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Customize as mix…' }))
      const dialog = await screen.findByRole('dialog', { name: 'New mix' })
      // Straight to the recipe: it starts from the mix rather than a template.
      expect(within(dialog).getByLabelText('Name')).toHaveValue(daily.name)
      expect(within(dialog).getByRole('listitem', { name: 'Artists, albums & genres' })).toBeInTheDocument()
      await userEvent.click(within(dialog).getByRole('button', { name: 'Create mix' }))
      await waitFor(() => expect(api.radio.createMix).toHaveBeenCalledTimes(1))
      const [seeds, discover] = lastCreate(api).config.sources
      const leading = [...new Set(daily.tracks.flatMap(track => track.artists.map(artist => artist.id)))]
      expect(seeds).toEqual(expect.objectContaining({ kind: 'seeds', mode: 'balanced' }))
      expect(seeds.kind === 'seeds' && seeds.artists.every(id => leading.includes(id))).toBe(true)
      expect(discover).toEqual(expect.objectContaining({ kind: 'discover' }))
    })
  })

  describe('its page', () => {
    it('says when it refreshes and that it stays out of the user’s taste, with no heart', async () => {
      const { services } = withMixes()
      renderWithApp(<AppRoutes />, `/mix/${customMix.id}`, services)
      expect(await screen.findByRole('heading', { level: 1, name: 'Morning Focus' })).toBeInTheDocument()
      expect(screen.getByText('Custom mix')).toBeInTheDocument()
      expect(screen.getByText('Every Mon at 6:00 AM')).toBeInTheDocument()
      expect(screen.getByText('Taste excluded')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Save to library' })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Remove from library' })).toBeNull()
    })

    it('edits its recipe', async () => {
      const { services, api } = withMixes()
      renderWithApp(<AppRoutes />, `/mix/${customMix.id}`, services)
      await userEvent.click(await screen.findByRole('button', { name: 'Edit mix' }))
      const dialog = await screen.findByRole('dialog', { name: 'Edit mix' })
      expect(within(dialog).queryByRole('button', { name: 'Templates' })).toBeNull()
      expect(within(dialog).getByLabelText('Name')).toHaveValue('Morning Focus')
      const sources = within(dialog).getByRole('list', { name: 'Sources' })
      expect(within(sources).getAllByRole('listitem').map(item => item.getAttribute('aria-label'))).toEqual(['Library', 'Discover'])
      expect(within(dialog).getByRole('tab', { name: /^Filters/ })).toHaveTextContent('1')
      await userEvent.clear(within(dialog).getByLabelText('Name'))
      await userEvent.type(within(dialog).getByLabelText('Name'), 'Morning Calm')
      await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit mix' })).toBeNull())
      expect(api.radio.updateMix).toHaveBeenCalledWith(customMix.id, expect.objectContaining({
        name: 'Morning Calm',
        config: expect.objectContaining({ excludeFromTaste: true, filters: expect.objectContaining({ energyMax: 0.5 }) }),
        schedule: customMix.schedule,
      }))
      expect(await screen.findByRole('heading', { level: 1, name: 'Morning Calm' })).toBeInTheDocument()
    })

    it('refreshes now, saying so while it does', async () => {
      const { services, api } = withMixes()
      let finish: (mix: MixDetail) => void = () => {}
      api.radio.refreshMix.mockImplementationOnce(() => new Promise<MixDetail>(resolve => { finish = resolve }))
      renderWithApp(<AppRoutes />, `/mix/${customMix.id}`, services)
      await userEvent.click(await screen.findByRole('button', { name: 'Refresh now' }))
      expect(await screen.findByText('Refreshing…')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Refresh now' })).toBeDisabled()
      expect(api.radio.refreshMix).toHaveBeenCalledWith(customMix.id)
      finish({ ...customMix, generatedAt: new Date().toISOString() })
      expect(await screen.findByText(/Refreshed just now/)).toBeInTheDocument()
    })

    it('says the last refresh failed, with a way to try again', async () => {
      const { services, api } = withMixes({ ...customMix, lastRunError: 'Nothing fit the recipe.' })
      renderWithApp(<AppRoutes />, `/mix/${customMix.id}`, services)
      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent('The last refresh didn’t finish. Nothing fit the recipe.')
      await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
      await waitFor(() => expect(api.radio.refreshMix).toHaveBeenCalledWith(customMix.id))
      await waitFor(() => expect(screen.queryByText(/The last refresh didn’t finish/)).toBeNull())
    })

    it('saves its songs as a playlist', async () => {
      const { services, api } = withMixes()
      renderWithApp(<AppRoutes />, `/mix/${customMix.id}`, services)
      await screen.findByRole('heading', { level: 1, name: 'Morning Focus' })
      await userEvent.click(screen.getByRole('button', { name: 'More options' }))
      expect(screen.queryByRole('menuitem', { name: /library/i })).toBeNull()
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Save as playlist' }))
      expect(await screen.findByRole('menuitem', { name: 'Saved to your playlists' })).toBeInTheDocument()
      expect(api.radio.snapshotMix.mock.calls[0]![0]).toBe(customMix.id)
    })

    it('brings back a past run', async () => {
      const { services, api } = withMixes()
      const run: CustomMixRun = { id: '00000000-0000-4000-8700-000000000001', createdAt: '2026-11-23T06:00:00.000Z', trackCount: 30, durationMs: 112 * 60_000, description: 'Mira Vale, Paper Moons' }
      api.radio.mixRuns.mockResolvedValue({ items: [run] })
      renderWithApp(<AppRoutes />, `/mix/${customMix.id}`, services)
      await screen.findByRole('heading', { level: 1, name: 'Morning Focus' })
      await userEvent.click(screen.getByRole('button', { name: 'More options' }))
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Past runs…' }))
      const dialog = await screen.findByRole('dialog', { name: 'Past runs' })
      expect(await within(dialog).findByText(/30 songs · 1 hr 52 min · Mira Vale, Paper Moons/)).toBeInTheDocument()
      await userEvent.click(within(dialog).getByRole('button', { name: /^Restore the run/ }))
      expect(await within(dialog).findByText('Restored')).toBeInTheDocument()
      expect(api.radio.restoreMixRun).toHaveBeenCalledWith(customMix.id, run.id)
    })

    it('deletes it after asking, back to the Library’s mixes', async () => {
      const { services, api } = withMixes()
      renderWithApp(<AppRoutes />, `/mix/${customMix.id}`, services)
      await screen.findByRole('heading', { level: 1, name: 'Morning Focus' })
      await userEvent.click(screen.getByRole('button', { name: 'More options' }))
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete mix…' }))
      const confirm = await screen.findByRole('dialog', { name: 'Delete “Morning Focus”?' })
      api.radio.mixes.mockResolvedValue({ items: [], nextCursor: null })
      await userEvent.click(within(confirm).getByRole('button', { name: 'Delete mix' }))
      await waitFor(() => expect(api.radio.deleteMix).toHaveBeenCalledWith(customMix.id))
      expect(await screen.findByRole('heading', { level: 1, name: 'Library' })).toBeInTheDocument()
      expect(await screen.findByRole('heading', { name: 'No mixes yet' })).toBeInTheDocument()
    })
  })

  describe('in the Library and the sidebar', () => {
    // jsdom lays nothing out, so the Library's virtual grid would show no cards: every box is a screen's size.
    beforeEach(() => {
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1024)
      vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(900)
      vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(220)
    })
    afterEach(() => {
      vi.restoreAllMocks()
    })

    it('lists custom mixes under Mixes, with their schedule and their own menu', async () => {
      const { services, api } = withMixes()
      renderWithApp(<AppRoutes />, '/library?filter=mixes', services)
      expect(await screen.findByText('Custom mix · Every Mon at 6:00 AM')).toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: 'More options for Morning Focus' }))
      const menu = await screen.findByRole('menu')
      expect(within(menu).queryByRole('menuitem', { name: /library/i })).toBeNull()
      expect(within(menu).getByRole('menuitem', { name: 'Edit mix…' })).toBeInTheDocument()
      expect(within(menu).getByRole('menuitem', { name: 'Save as playlist' })).toBeInTheDocument()
      expect(within(menu).getByRole('menuitem', { name: 'Delete mix…' })).toBeInTheDocument()
      await userEvent.click(within(menu).getByRole('menuitem', { name: 'Refresh now' }))
      await waitFor(() => expect(api.radio.refreshMix).toHaveBeenCalledWith(customMix.id))
    })

    it('edits a mix from its card, loading its recipe first', async () => {
      const { services } = withMixes()
      renderWithApp(<AppRoutes />, '/library?filter=mixes', services)
      await userEvent.click(await screen.findByRole('button', { name: 'More options for Morning Focus' }))
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit mix…' }))
      const dialog = await screen.findByRole('dialog', { name: 'Edit mix' })
      expect(within(dialog).getByLabelText('Name')).toHaveValue('Morning Focus')
    })

    it('shows the user’s mixes in the sidebar, with a way to make another', async () => {
      const { services } = withMixes()
      renderWithApp(<AppRoutes />, '/', services)
      const list = await screen.findByRole('list', { name: 'Mixes' })
      expect(within(list).getByRole('link', { name: 'Morning Focus' })).toHaveAttribute('href', `/mix/${customMix.id}`)
      await userEvent.click(within(screen.getByRole('complementary', { name: 'Sidebar' })).getByRole('button', { name: 'New mix' }))
      expect(await screen.findByRole('dialog', { name: 'New mix' })).toBeInTheDocument()
    })
  })
})
