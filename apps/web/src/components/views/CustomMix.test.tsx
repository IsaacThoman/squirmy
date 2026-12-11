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
  await userEvent.click(await within(await screen.findByRole('main')).findByRole('button', { name: 'New mix' }))
  return screen.findByRole('dialog', { name: 'New mix' })
}

/** Opens the builder and starts from scratch: a mix of the whole library, refreshed by hand. */
async function fromScratch() {
  const dialog = await openBuilder()
  await userEvent.click(within(dialog).getByRole('button', { name: /From scratch/ }))
  return screen.findByRole('dialog', { name: 'New mix' })
}

/** Picks `option` in the dialog's select named `name`. */
async function choose(dialog: HTMLElement, name: string, option: string) {
  await userEvent.click(within(dialog).getByRole('combobox', { name }))
  await userEvent.click(await screen.findByRole('option', { name: option }))
}

async function openMore(dialog: HTMLElement) {
  const more = within(dialog).getByRole('button', { name: 'More options' })
  if (more.getAttribute('aria-expanded') !== 'true') await userEvent.click(more)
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
      let dialog = await openBuilder()
      // Each blueprint is a made cover with its name and a few words on what it does.
      const templates = within(dialog).getByRole('list', { name: 'Templates' })
      const blueprints = within(templates).getAllByRole('button')
      expect(blueprints).toHaveLength(7)
      expect(blueprints.map(button => within(button).getAllByText(/./).at(-1)!.textContent)).toEqual([
        'Discover · Weekly', 'Last 45d · Fridays', 'Charts · Weekly', '40 songs · Daily', 'Unplayed 60d+ · Sun', 'Low energy · Private', 'Added 60d · Owned',
      ])
      expect(within(dialog).getByRole('button', { name: 'From scratch' })).toBeInTheDocument()
      await userEvent.click(within(dialog).getByRole('button', { name: /^New releases/ }))
      dialog = await screen.findByRole('dialog', { name: 'New mix' })
      expect(within(dialog).getByLabelText('Name')).toHaveValue('New releases')
      expect(within(dialog).getByRole('listitem', { name: 'New releases' })).toBeInTheDocument()
      expect(within(dialog).getByRole('combobox', { name: 'Refresh' })).toHaveTextContent('Weekly')
      expect(within(dialog).getByRole('button', { name: 'Friday' })).toHaveAttribute('aria-pressed', 'true')

      // Another template replaces the whole mix.
      await userEvent.click(within(dialog).getByRole('button', { name: 'Back' }))
      dialog = await screen.findByRole('dialog', { name: 'New mix' })
      await userEvent.click(within(dialog).getByRole('button', { name: /^New to you/ }))
      dialog = await screen.findByRole('dialog', { name: 'New mix' })
      expect(within(dialog).getByLabelText('Name')).toHaveValue('New to you')
      expect(within(dialog).queryByRole('listitem', { name: 'New releases' })).toBeNull()
      expect(within(dialog).getByRole('listitem', { name: 'Discover' })).toBeInTheDocument()

      await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
      await waitFor(() => expect(api.radio.createMix).toHaveBeenCalledTimes(1))
      expect(lastCreate(api)).toEqual(expect.objectContaining({
        name: 'New to you',
        description: null,
        config: expect.objectContaining({
          sources: [
            { kind: 'discover', weight: 70, familiarity: 'new' },
            { kind: 'library', weight: 30, scope: 'library', focus: 'deepCuts' },
          ],
          cooldownRuns: 4,
        }),
        schedule: expect.objectContaining({ cadence: 'weekly', daysOfWeek: [1], hour: 6, timezone }),
      }))
      expect(await screen.findByRole('heading', { level: 1, name: 'New to you' })).toBeInTheDocument()
      expect(screen.queryByRole('dialog', { name: 'New mix' })).toBeNull()
    })

    it('asks for a name before making it', async () => {
      const { services, api } = withMixes()
      renderWithApp(<AppRoutes />, '/library?filter=mixes', services)
      const dialog = await fromScratch()
      expect(within(dialog).getByLabelText('Name')).toHaveValue('')
      await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
      expect(await within(dialog).findByText('Give your mix a name.')).toBeInTheDocument()
      expect(within(dialog).getByLabelText('Name')).toHaveAttribute('aria-invalid', 'true')
      expect(api.radio.createMix).not.toHaveBeenCalled()
    })

    it('blends sources, each with its own share and choices', async () => {
      const { services, api } = withMixes()
      renderWithApp(<AppRoutes />, '/library?filter=mixes', services)
      const dialog = await fromScratch()
      await userEvent.type(within(dialog).getByLabelText('Name'), 'Blend')
      // One source has no share to set.
      expect(within(dialog).queryByRole('slider', { name: 'Library share' })).toBeNull()
      await userEvent.click(within(dialog).getByRole('button', { name: 'Add source' }))
      await userEvent.click(await screen.findByRole('menuitem', { name: /^Discover/ }))
      const sources = within(dialog).getByRole('list', { name: 'Sources' })
      expect(within(sources).getAllByRole('listitem').map(item => item.getAttribute('aria-label'))).toEqual(['Library', 'Discover'])
      // Library at 100 and Discover at 50: two thirds and one third.
      const library = within(sources).getByRole('listitem', { name: 'Library' })
      const discover = within(sources).getByRole('listitem', { name: 'Discover' })
      expect(within(library).getByRole('slider', { name: 'Library share' })).toHaveAttribute('aria-valuetext', '67% of the mix')
      expect(within(discover).getByRole('slider', { name: 'Discover share' })).toHaveAttribute('aria-valuetext', '33% of the mix')

      await choose(discover, 'Which artists', 'Artists new to you')
      await choose(library, 'From', 'Everything on this server')
      await choose(library, 'Which songs', 'Deep cuts')
      within(library).getByRole('slider', { name: 'Library share' }).focus()
      await userEvent.keyboard('{Home}')
      expect(within(library).getByRole('slider', { name: 'Library share' })).toHaveAttribute('aria-valuetext', '2% of the mix')

      await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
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
      await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
      expect(await within(dialog).findByText('Pick at least one artist, album, song or genre.')).toBeInTheDocument()
      expect(api.radio.createMix).not.toHaveBeenCalled()

      const [artist] = libraryArtists
      await userEvent.type(within(dialog).getByRole('combobox', { name: 'Seed artists' }), artist.name)
      await userEvent.click(await within(dialog).findByRole('option', { name: new RegExp(artist.name) }))
      expect(within(dialog).getByRole('button', { name: `Remove ${artist.name}` })).toBeInTheDocument()
      expect(within(dialog).queryByText('Pick at least one artist, album, song or genre.')).toBeNull()
      await userEvent.type(within(dialog).getByRole('combobox', { name: 'Seed genres' }), 'Shoegaze{Enter}')
      await choose(dialog, 'How close', 'Songs that sound like these')

      await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
      await waitFor(() => expect(api.radio.createMix).toHaveBeenCalledTimes(1))
      expect(lastCreate(api).config.sources[1]).toEqual({ kind: 'seeds', weight: 50, artists: [artist.id], albums: [], tracks: [], genres: ['Shoegaze'], mode: 'sonic' })
    })

    it('keeps filters under More options, opening them to show a problem', async () => {
      const { services, api } = withMixes()
      renderWithApp(<AppRoutes />, '/library?filter=mixes', services)
      const dialog = await fromScratch()
      await userEvent.type(within(dialog).getByLabelText('Name'), 'Nineties')
      expect(within(dialog).queryByRole('switch', { name: 'Liked songs only' })).toBeNull()
      await openMore(dialog)
      await userEvent.click(within(dialog).getByRole('switch', { name: 'Liked songs only' }))
      await userEvent.click(within(dialog).getByRole('switch', { name: 'Lossless only' }))
      await userEvent.click(within(dialog).getByRole('switch', { name: 'Only music on this server' }))
      await userEvent.type(within(dialog).getByRole('combobox', { name: 'Leave out genres' }), 'Metal{Enter}')
      await userEvent.type(within(dialog).getByLabelText('From year'), '1990')
      await userEvent.type(within(dialog).getByLabelText('To year'), '1980')
      within(dialog).getByRole('slider', { name: 'Highest energy' }).focus()
      await userEvent.keyboard('{ArrowLeft}{ArrowLeft}')
      expect(within(dialog).getByText('0–90%')).toBeInTheDocument()

      // Closed, a problem in it opens it again.
      await userEvent.click(within(dialog).getByRole('button', { name: 'More options' }))
      await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
      expect(await within(dialog).findByText('The first year comes before the last.')).toBeInTheDocument()
      expect(within(dialog).getByRole('button', { name: 'More options' })).toHaveAttribute('aria-expanded', 'true')
      expect(api.radio.createMix).not.toHaveBeenCalled()
      await userEvent.clear(within(dialog).getByLabelText('To year'))
      await userEvent.type(within(dialog).getByLabelText('To year'), '1999')
      expect(within(dialog).queryByText('The first year comes before the last.')).toBeNull()

      await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
      await waitFor(() => expect(api.radio.createMix).toHaveBeenCalledTimes(1))
      expect(lastCreate(api).config.filters).toEqual(expect.objectContaining({
        likedOnly: true, losslessOnly: true, availability: 'owned', excludeGenres: ['Metal'], yearFrom: 1990, yearTo: 1999, energyMax: 0.9, energyMin: null,
      }))
    })

    it('sets its size, order and repeats, and keeps it out of recommendations', async () => {
      const { services, api } = withMixes()
      renderWithApp(<AppRoutes />, '/library?filter=mixes', services)
      const dialog = await fromScratch()
      await userEvent.type(within(dialog).getByLabelText('Name'), 'Focus')
      await choose(dialog, 'Songs', '50 songs')
      await openMore(dialog)
      await choose(dialog, 'Order', 'Shuffled')
      await choose(dialog, 'Most songs per artist', '3')
      await choose(dialog, 'Avoid repeats from the last', 'Off')
      await userEvent.click(within(dialog).getByRole('switch', { name: 'Don’t affect recommendations' }))

      await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
      await waitFor(() => expect(api.radio.createMix).toHaveBeenCalledTimes(1))
      expect(lastCreate(api).config).toEqual(expect.objectContaining({ maxPerArtist: 3, cooldownRuns: 0, excludeFromTaste: true, order: 'shuffle', trackCount: 50 }))
    })

    it('refreshes on a schedule in the browser’s time zone', async () => {
      const { services, api } = withMixes()
      renderWithApp(<AppRoutes />, '/library?filter=mixes', services)
      const dialog = await fromScratch()
      await userEvent.type(within(dialog).getByLabelText('Name'), 'Weekends')
      expect(within(dialog).getByRole('combobox', { name: 'Refresh' })).toHaveTextContent('Manually')
      expect(within(dialog).queryByRole('combobox', { name: 'Time' })).toBeNull()
      await choose(dialog, 'Refresh', 'Weekly')
      await userEvent.click(within(dialog).getByRole('button', { name: 'Monday' }))
      await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
      expect(await within(dialog).findByText('Pick at least one day.')).toBeInTheDocument()
      expect(api.radio.createMix).not.toHaveBeenCalled()

      await userEvent.click(within(dialog).getByRole('button', { name: 'Saturday' }))
      await userEvent.click(within(dialog).getByRole('button', { name: 'Sunday' }))
      await choose(dialog, 'Time', '9:00 PM')
      await openMore(dialog)
      expect(within(dialog).getByText(timezone)).toBeInTheDocument()
      await userEvent.click(within(dialog).getByRole('switch', { name: 'Pause refreshes' }))

      await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
      await waitFor(() => expect(api.radio.createMix).toHaveBeenCalledTimes(1))
      expect(lastCreate(api).schedule).toEqual({ cadence: 'weekly', daysOfWeek: [0, 6], dayOfMonth: 1, hour: 21, timezone, paused: true })
    })

    it('counts what the mix finds as it changes', async () => {
      const { services, api } = withMixes()
      renderWithApp(<AppRoutes />, '/library?filter=mixes', services)
      const dialog = await fromScratch()
      const count = within(dialog).getByRole('status')
      await waitFor(() => expect(count).toHaveTextContent(`Finds ${customMix.tracks.length} songs, ${formatTotalDuration(customMix.durationMs)}`))
      expect(api.radio.previewMix).toHaveBeenLastCalledWith(expect.objectContaining({ sources: [{ kind: 'library', weight: 100, scope: 'library', focus: 'all' }] }), expect.anything())

      // A source with nothing to go on is not counted until it has.
      const calls = api.radio.previewMix.mock.calls.length
      await userEvent.click(within(dialog).getByRole('button', { name: 'Add source' }))
      await userEvent.click(await screen.findByRole('menuitem', { name: /^Artists, albums & genres/ }))
      expect(count).toBeEmptyDOMElement()
      await userEvent.click(within(dialog).getByRole('button', { name: 'Remove Artists, albums & genres' }))
      expect(api.radio.previewMix.mock.calls.length).toBe(calls)

      await choose(dialog, 'Which songs', 'Favorites')
      await waitFor(() => expect(api.radio.previewMix).toHaveBeenLastCalledWith(expect.objectContaining({ sources: [expect.objectContaining({ focus: 'favorites' })] }), expect.anything()))
    })

    it('says when nothing fits, and when the count fails', async () => {
      const { services, api } = withMixes()
      api.radio.previewMix.mockResolvedValueOnce({ trackCount: 0, durationMs: 0, tracks: [] })
      renderWithApp(<AppRoutes />, '/library?filter=mixes', services)
      const dialog = await fromScratch()
      const count = within(dialog).getByRole('status')
      await waitFor(() => expect(count).toHaveTextContent('Finds no songs yet'))

      api.radio.previewMix.mockRejectedValue(new ApiError(503, 'unavailable', 'The server is busy.'))
      await choose(dialog, 'Which songs', 'Songs you haven’t played')
      await waitFor(() => expect(count).toHaveTextContent('Couldn’t count the songs.'))
      api.radio.previewMix.mockResolvedValue({ trackCount: 1, durationMs: customMix.tracks[0].durationMs, tracks: [customMix.tracks[0]] })
      await userEvent.click(within(count).getByRole('button', { name: 'Try again' }))
      await waitFor(() => expect(count).toHaveTextContent(/^Finds 1 song, /))
    })

    it('builds a mix from seeds found on the start, reaching as far as asked', async () => {
      const { services, api } = withMixes()
      renderWithApp(<AppRoutes />, '/library?filter=mixes', services)
      let dialog = await openBuilder()
      expect(within(dialog).queryByRole('button', { name: /^Build mix/ })).toBeNull()
      const [artist] = libraryArtists
      await userEvent.type(within(dialog).getByRole('searchbox', { name: 'Find artists, albums or songs' }), artist.name)
      const results = await within(dialog).findByRole('list', { name: 'Results' })
      const found = await within(results).findByRole('button', { name: new RegExp(`^${artist.name}`) })
      await userEvent.click(found)
      expect(found).toHaveAttribute('aria-pressed', 'true')
      expect(within(within(dialog).getByRole('list', { name: 'Picked' })).getByText(artist.name)).toBeInTheDocument()
      await userEvent.click(within(dialog).getByRole('button', { name: 'Build mix with 1 artist' }))

      dialog = await screen.findByRole('dialog', { name: 'New mix' })
      expect(within(dialog).getByLabelText('Name')).toHaveValue(`${artist.name} Mix`)
      expect(within(dialog).getByRole('button', { name: `Remove ${artist.name}` })).toBeInTheDocument()
      const balance = within(dialog).getByRole('group', { name: 'Discovery balance' })
      expect(within(balance).getByRole('button', { name: 'Balanced' })).toHaveAttribute('aria-pressed', 'true')
      await userEvent.click(within(balance).getByRole('button', { name: 'All new' }))
      expect(within(balance).getByRole('button', { name: 'All new' })).toHaveAttribute('aria-pressed', 'true')

      await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
      await waitFor(() => expect(api.radio.createMix).toHaveBeenCalledTimes(1))
      expect(lastCreate(api)).toEqual(expect.objectContaining({
        name: `${artist.name} Mix`,
        config: expect.objectContaining({
          sources: [
            { kind: 'seeds', weight: 45, artists: [artist.id], albums: [], tracks: [], genres: [], mode: 'sonic' },
            { kind: 'discover', weight: 55, familiarity: 'new' },
          ],
        }),
        schedule: expect.objectContaining({ cadence: 'weekly', daysOfWeek: [1], timezone }),
      }))
    })

    it('sparks a mix from the user’s artists, then blends it on a bar', async () => {
      const { services, api } = withMixes()
      renderWithApp(<AppRoutes />, '/library?filter=mixes', services)
      let dialog = await openBuilder()
      const [first, second] = libraryArtists
      const spark = await within(dialog).findByRole('list', { name: 'Spark from your library' })
      await userEvent.click(within(spark).getByRole('button', { name: first.name }))
      await userEvent.click(within(spark).getByRole('button', { name: second.name }))
      expect(within(spark).getByRole('button', { name: first.name })).toHaveAttribute('aria-pressed', 'true')
      // A second tap drops it again.
      await userEvent.click(within(spark).getByRole('button', { name: second.name }))
      expect(within(spark).getByRole('button', { name: second.name })).toHaveAttribute('aria-pressed', 'false')
      await userEvent.click(within(spark).getByRole('button', { name: second.name }))
      await userEvent.click(within(dialog).getByRole('button', { name: 'Build mix with 2 artists' }))

      dialog = await screen.findByRole('dialog', { name: 'New mix' })
      expect(within(dialog).getByLabelText('Name')).toHaveValue(`${first.name} & ${second.name} Mix`)
      await userEvent.click(within(dialog).getByRole('button', { name: 'Edit blend' }))
      const sources = within(dialog).getByRole('list', { name: 'Sources' })
      expect(within(sources).getAllByRole('listitem').map(item => item.getAttribute('aria-label'))).toEqual(['Artists, albums & genres', 'Discover'])
      const divider = within(within(dialog).getByRole('group', { name: 'Blend' })).getByRole('slider', { name: 'Artists, albums & genres and Discover' })
      expect(divider).toHaveAttribute('aria-valuetext', 'Artists, albums & genres 60%, Discover 40%')
      divider.focus()
      await userEvent.keyboard('{ArrowRight}{ArrowRight}{ArrowRight}{ArrowRight}{ArrowRight}')
      expect(divider).toHaveAttribute('aria-valuetext', 'Artists, albums & genres 65%, Discover 35%')
      // What one gains its neighbour gives up, and the rows say the same.
      expect(within(sources).getByRole('slider', { name: 'Discover share' })).toHaveAttribute('aria-valuetext', '35% of the mix')
      await userEvent.keyboard('{End}')
      expect(divider).toHaveAttribute('aria-valuetext', 'Artists, albums & genres 95%, Discover 5%')

      await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
      await waitFor(() => expect(api.radio.createMix).toHaveBeenCalledTimes(1))
      expect(lastCreate(api).config.sources.map(source => source.weight)).toEqual([95, 5])
      expect(lastCreate(api).config.sources[0]).toEqual(expect.objectContaining({ artists: [first.id, second.id] }))
    })

    it('sets its vibe and era in one tap each, kept in step with the filters', async () => {
      const { services, api } = withMixes()
      renderWithApp(<AppRoutes />, '/library?filter=mixes', services)
      const dialog = await fromScratch()
      await userEvent.type(within(dialog).getByLabelText('Name'), 'Lift')
      const vibe = within(dialog).getByRole('group', { name: 'Vibe' })
      await userEvent.click(within(vibe).getByRole('button', { name: 'Upbeat' }))
      await userEvent.click(within(vibe).getByRole('button', { name: 'Private' }))
      expect(within(vibe).getByRole('button', { name: 'Upbeat' })).toHaveAttribute('aria-pressed', 'true')
      await openMore(dialog)
      expect(within(dialog).getByRole('switch', { name: 'Don’t affect recommendations' })).toBeChecked()
      // Low energy and upbeat can't both be on: one replaces the other.
      await userEvent.click(within(vibe).getByRole('button', { name: 'Low energy' }))
      expect(within(vibe).getByRole('button', { name: 'Upbeat' })).toHaveAttribute('aria-pressed', 'false')
      await userEvent.click(within(vibe).getByRole('button', { name: 'Upbeat' }))
      expect(within(vibe).getByRole('button', { name: 'Low energy' })).toHaveAttribute('aria-pressed', 'false')

      const era = within(dialog).getByRole('group', { name: 'Era' })
      await userEvent.click(within(era).getByRole('button', { name: '1990s' }))
      await userEvent.click(within(era).getByRole('button', { name: '2000s' }))
      expect(within(dialog).getByLabelText('From year')).toHaveValue('1990')
      expect(within(dialog).getByLabelText('To year')).toHaveValue('2009')

      await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
      await waitFor(() => expect(api.radio.createMix).toHaveBeenCalledTimes(1))
      expect(lastCreate(api).config).toEqual(expect.objectContaining({
        excludeFromTaste: true,
        filters: expect.objectContaining({ energyMin: 0.65, energyMax: null, danceabilityMin: 0.55, yearFrom: 1990, yearTo: 2009 }),
      }))
    })

    it('shows the songs it finds, a new sample on request', async () => {
      const { services, api } = withMixes()
      renderWithApp(<AppRoutes />, '/library?filter=mixes', services)
      const dialog = await fromScratch()
      await waitFor(() => expect(within(dialog).getByRole('status')).toHaveTextContent(/^Finds /))
      const toggle = within(dialog).getByRole('button', { name: 'Preview tracks' })
      expect(toggle).toHaveAttribute('aria-expanded', 'false')
      await userEvent.click(toggle)
      expect(toggle).toHaveAttribute('aria-expanded', 'true')
      const preview = within(dialog).getByRole('list', { name: 'Preview' })
      expect(within(preview).getAllByRole('listitem')).toHaveLength(customMix.tracks.length)
      expect(within(preview).getByText(customMix.tracks[0].title)).toBeInTheDocument()
      const calls = api.radio.previewMix.mock.calls.length
      await userEvent.click(within(dialog).getByRole('button', { name: 'Refresh sample' }))
      await waitFor(() => expect(api.radio.previewMix.mock.calls.length).toBe(calls + 1))
    })

    it('says a refusal in the form and stays open', async () => {
      const { services, api } = withMixes()
      api.radio.createMix.mockRejectedValueOnce(new ApiError(409, 'custom_mix_limit', 'You have the most custom mixes you can make.'))
      renderWithApp(<AppRoutes />, '/library?filter=mixes', services)
      const dialog = await fromScratch()
      await userEvent.type(within(dialog).getByLabelText('Name'), 'One more')
      await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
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
      // Straight to its settings: it starts from the mix rather than a template.
      expect(within(dialog).getByLabelText('Name')).toHaveValue(daily.name)
      expect(within(dialog).queryByRole('button', { name: 'Back' })).toBeNull()
      // Its leading artists and recommendations beside them: seeds and a balance, not the full blend.
      expect(within(dialog).getByRole('heading', { name: 'Songs like' })).toBeInTheDocument()
      expect(within(dialog).queryByRole('list', { name: 'Sources' })).toBeNull()
      expect(within(dialog).getByRole('button', { name: 'Balanced' })).toHaveAttribute('aria-pressed', 'true')
      await userEvent.click(within(dialog).getByRole('button', { name: 'Edit blend' }))
      expect(within(dialog).getByRole('listitem', { name: 'Artists, albums & genres' })).toBeInTheDocument()
      await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
      await waitFor(() => expect(api.radio.createMix).toHaveBeenCalledTimes(1))
      // Its leading artists describe the mix made for the user, not the one made from it.
      expect(lastCreate(api).description).toBeNull()
      const [seeds, discover] = lastCreate(api).config.sources
      const leading = [...new Set(daily.tracks.flatMap(track => track.artists.map(artist => artist.id)))]
      expect(seeds).toEqual(expect.objectContaining({ kind: 'seeds', mode: 'balanced' }))
      expect(seeds.kind === 'seeds' && seeds.artists.every(id => leading.includes(id))).toBe(true)
      expect(discover).toEqual(expect.objectContaining({ kind: 'discover' }))
    })
  })

  describe('its page', () => {
    it('reads as a mix: what it is made from, when it was updated and when it refreshes, with no heart', async () => {
      const { services } = withMixes({ ...customMix, generatedAt: new Date().toISOString() })
      renderWithApp(<AppRoutes />, `/mix/${customMix.id}`, services)
      expect(await screen.findByRole('heading', { level: 1, name: 'Morning Focus' })).toBeInTheDocument()
      expect(screen.getByText('Mix')).toBeInTheDocument()
      expect(screen.getByText('Mostly your favorites, plus similar artists')).toBeInTheDocument()
      expect(screen.getByText(/· Updated today · Refreshes Mondays$/)).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Save to library' })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Remove from library' })).toBeNull()
      // Its actions are in its menu, as other collections' are.
      expect(screen.queryByRole('button', { name: 'Refresh now' })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Edit mix' })).toBeNull()
    })

    it('edits it, leaving its description alone', async () => {
      const { services, api } = withMixes()
      renderWithApp(<AppRoutes />, `/mix/${customMix.id}`, services)
      await screen.findByRole('heading', { level: 1, name: 'Morning Focus' })
      await userEvent.click(screen.getByRole('button', { name: 'More options' }))
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit mix…' }))
      const dialog = await screen.findByRole('dialog', { name: 'Edit mix' })
      expect(within(dialog).queryByRole('button', { name: 'Back' })).toBeNull()
      expect(within(dialog).getByLabelText('Name')).toHaveValue('Morning Focus')
      const sources = within(dialog).getByRole('list', { name: 'Sources' })
      expect(within(sources).getAllByRole('listitem').map(item => item.getAttribute('aria-label'))).toEqual(['Library', 'Discover'])
      // Its quiet, private recipe reads back as its vibe.
      const vibe = within(dialog).getByRole('group', { name: 'Vibe' })
      expect(within(vibe).getAllByRole('button', { pressed: true }).map(button => button.textContent)).toEqual(['Low energy', 'Private'])
      await userEvent.clear(within(dialog).getByLabelText('Name'))
      await userEvent.type(within(dialog).getByLabelText('Name'), 'Morning Calm')
      await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit mix' })).toBeNull())
      const [id, request] = api.radio.updateMix.mock.calls[0]!
      expect(id).toBe(customMix.id)
      expect(request).toEqual({
        name: 'Morning Calm',
        config: expect.objectContaining({ excludeFromTaste: true, filters: expect.objectContaining({ energyMax: 0.5 }) }),
        schedule: customMix.schedule,
      })
      expect(await screen.findByRole('heading', { level: 1, name: 'Morning Calm' })).toBeInTheDocument()
    })

    it('refreshes now from its menu, saying so while it does', async () => {
      const { services, api } = withMixes()
      let finish: (mix: MixDetail) => void = () => {}
      api.radio.refreshMix.mockImplementationOnce(() => new Promise<MixDetail>(resolve => { finish = resolve }))
      renderWithApp(<AppRoutes />, `/mix/${customMix.id}`, services)
      await screen.findByRole('heading', { level: 1, name: 'Morning Focus' })
      await userEvent.click(screen.getByRole('button', { name: 'More options' }))
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Refresh now' }))
      expect(await screen.findByText(/· Refreshing… ·/)).toBeInTheDocument()
      expect(api.radio.refreshMix).toHaveBeenCalledWith(customMix.id)
      finish({ ...customMix, generatedAt: new Date().toISOString() })
      expect(await screen.findByText(/· Updated today ·/)).toBeInTheDocument()
    })

    it('says the last refresh failed, with a way to try again', async () => {
      const { services, api } = withMixes({ ...customMix, lastRunError: 'Nothing fit the mix.' })
      renderWithApp(<AppRoutes />, `/mix/${customMix.id}`, services)
      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent('The last refresh didn’t finishNothing fit the mix.')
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

    it('brings back the songs of a past refresh', async () => {
      const { services, api } = withMixes()
      const run: CustomMixRun = { id: '00000000-0000-4000-8700-000000000001', createdAt: '2026-11-23T06:00:00.000Z', trackCount: 30, durationMs: 112 * 60_000, description: 'Mira Vale, Paper Moons' }
      api.radio.mixRuns.mockResolvedValue({ items: [run] })
      renderWithApp(<AppRoutes />, `/mix/${customMix.id}`, services)
      await screen.findByRole('heading', { level: 1, name: 'Morning Focus' })
      await userEvent.click(screen.getByRole('button', { name: 'More options' }))
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Past refreshes…' }))
      const dialog = await screen.findByRole('dialog', { name: 'Past refreshes' })
      expect(await within(dialog).findByText(/30 songs · 1 hr 52 min · Mira Vale, Paper Moons/)).toBeInTheDocument()
      await userEvent.click(within(dialog).getByRole('button', { name: /^Restore the songs from/ }))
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

    it.each(['overflow button', 'context menu'])('returns focus after cancelling Delete mix from the %s', async opening => {
      const { services, api } = withMixes()
      renderWithApp(<AppRoutes />, '/library?filter=mixes', services)
      const library = within(await screen.findByRole('main'))
      const opener = opening === 'overflow button'
        ? await library.findByRole('button', { name: 'More options for Morning Focus' })
        : await library.findByRole('link', { name: 'Morning Focus' })
      opener.focus()
      await userEvent.keyboard(opening === 'overflow button' ? '{ArrowDown}' : '{Shift>}{F10}{/Shift}')
      const menu = await screen.findByRole('menu')
      if (opening === 'overflow button') expect(menu).toHaveAccessibleName('More options for Morning Focus')
      within(menu).getByRole('menuitem', { name: 'Delete mix…' }).focus()
      await userEvent.keyboard('{Enter}')

      const confirm = await screen.findByRole('dialog', { name: 'Delete “Morning Focus”?' })
      await userEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }))
      await waitFor(() => expect(opener).toHaveFocus())
      expect(api.radio.deleteMix).not.toHaveBeenCalled()
    })

    it('lists custom mixes under Mixes, saying when they refresh, with their own menu', async () => {
      const { services, api } = withMixes()
      renderWithApp(<AppRoutes />, '/library?filter=mixes', services)
      expect(await screen.findByText('Refreshes Mondays')).toBeInTheDocument()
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

    it('lists the user’s mixes with the playlists in the sidebar, after Liked Songs', async () => {
      const { services } = withMixes()
      renderWithApp(<AppRoutes />, '/', services)
      const sidebar = within(await screen.findByRole('complementary', { name: 'Sidebar' }))
      const list = sidebar.getByRole('list', { name: 'Playlists' })
      const link = await within(list).findByRole('link', { name: 'Morning Focus' })
      expect(link).toHaveAttribute('href', `/mix/${customMix.id}`)
      expect(within(list).getAllByRole('link')[1]).toBe(link)
      expect(sidebar.queryByRole('list', { name: 'Mixes' })).toBeNull()
      // Made from the playlists' +, which has no twin.
      expect(sidebar.queryByRole('button', { name: 'New mix' })).toBeNull()
      await userEvent.click(sidebar.getByRole('button', { name: 'New playlist or mix' }))
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Mix' }))
      expect(await screen.findByRole('dialog', { name: 'New mix' })).toBeInTheDocument()
    })
  })
})
