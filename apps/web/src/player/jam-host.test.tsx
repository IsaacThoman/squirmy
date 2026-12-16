import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { AppRoutes } from '@/App'
import { album } from '@/fixtures/catalog'
import { currentUser } from '@/fixtures/server'
import { fakeServices } from '@/test/fake-services'
import { renderWithApp } from '@/test/render'

const blueHour = album('blue-hour')
const guest = '01900000-0000-7000-8000-0000000000a2'

describe('a host’s shared queue', () => {
  it('names guest additions, keeps the host’s own unmarked and lets the host manage both', async () => {
    const { socket, services } = fakeServices()
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
    await userEvent.click(await screen.findByRole('button', { name: 'More options' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Play' }))
    await waitFor(() => expect(socket.session.queue.length).toBeGreaterThan(2))
    act(() => socket.serverSet(session => ({
      ...session,
      jam: {
        id: '01900000-0000-7000-8000-0000000000a3', hostUserId: currentUser.id, startedAt: 0,
        members: [{ userId: currentUser.id, name: 'Alex Kim', joinedAt: 0 }, { userId: guest, name: 'Sam', joinedAt: 1 }],
      },
      manual: session.queue.map((entry, index) => ({ ...entry, addedBy: index === 0 ? currentUser.id : guest })),
      queue: [],
    })))
    await userEvent.click(screen.getByRole('button', { name: 'Queue' }))
    const panel = await screen.findByRole('complementary', { name: 'Queue' })
    const next = within(panel).getByRole('region', { name: 'Next in queue' })
    expect(within(next).queryByTitle('Added by Alex Kim')).toBeNull()
    expect(within(next).getAllByTitle('Added by Sam').length).toBeGreaterThan(0)

    const [mine, theirs] = blueHour.discs[0]!.tracks.slice(1)
    for (const song of [mine!, theirs!]) {
      expect(within(next).getByRole('button', { name: `Remove ${song.title} from queue` })).toBeEnabled()
      fireEvent.click(within(next).getByRole('button', { name: `Play ${song.title}` }), { ctrlKey: true })
    }
    const bar = within(panel).getByRole('toolbar', { name: 'Selected songs' })
    expect(within(bar).getByRole('button', { name: 'Move to top' })).toBeEnabled()
    await userEvent.click(within(bar).getByRole('button', { name: 'Remove from queue' }))
    await waitFor(() => expect(socket.commands.filter(command => command.type === 'removeFromQueue')).toHaveLength(2))
    const ids = socket.session.manual.map(entry => entry.trackId)
    expect(ids).not.toContain(mine!.id)
    expect(ids).not.toContain(theirs!.id)
  })
})
