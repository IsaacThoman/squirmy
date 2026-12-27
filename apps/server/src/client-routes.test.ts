import { apiRoutes } from '@squirmy/client-core'
import { API_PREFIX } from '@squirmy/contracts'
import type { FastifyInstance } from 'fastify'
import { describe, expect, it, vi } from 'vitest'
import { buildApp } from './app.js'
import { useTestDatabase } from './test/database.js'

/** Every route the app registers, seen through an `onRoute` hook on the instance `buildApp` creates. */
const registered = vi.hoisted(() => [] as { method: string; url: string }[])
vi.mock('fastify', async (load) => {
  const actual = await load<typeof import('fastify')>()
  const create = ((...args: unknown[]) => {
    const app = (actual.default as (...options: unknown[]) => FastifyInstance)(...args)
    app.addHook('onRoute', (route) => {
      for (const method of [route.method].flat()) registered.push({ method, url: route.url })
    })
    return app
  }) as typeof actual.default
  return { ...actual, default: create }
})

/** Native routes clients never call through the API client, and why. */
const notForClients = new Set([
  // The standalone remote has no account client, cookie, or user session.
  'POST /jam/join', 'GET /jam/session', 'GET /jam/visualizer', 'GET /jam/visualizer/envelope', 'GET /jam/visualizer/sync', 'POST /jam/command', 'POST /jam/name', 'POST /jam/leave',
  'GET /jam/search', 'GET /jam/albums/:', 'GET /jam/artists/:', 'GET /jam/artists/:/releases',
  'GET /jam/tracks/:', 'GET /jam/tracks/:/lyrics', 'POST /jam/tracks/summaries',
  'GET /jam/library/items', 'GET /jam/library/albums', 'GET /jam/library/artists', 'GET /jam/library/tracks',
  'GET /jam/library/home', 'GET /jam/library/search', 'GET /jam/library/collection/albums', 'GET /jam/library/collection/search',
  'GET /jam/library/genres', 'GET /jam/library/genres/recommended', 'GET /jam/library/artists/:/liked', 'GET /jam/library/similar/:/:',
  'GET /jam/library/liked', 'GET /jam/library/mixes', 'GET /jam/library/mixes/:',
  'GET /jam/library/playlists', 'GET /jam/library/playlists/:', 'POST /jam/library/playlists',
  'POST /jam/library/playlists/:/items', 'POST /jam/library/playlists/:/items/move', 'DELETE /jam/library/playlists/:/items/:',
  'POST /jam/library/likes', 'PUT /jam/library/likes/:/:', 'DELETE /jam/library/likes/:/:',
  'PUT /jam/library/pins/:/:', 'DELETE /jam/library/pins/:/:',
  // Signed URLs from a playback descriptor; `streamUrl` resolves them.
  'GET /stream/:',
  'GET /stream/:/:',
  // Sealed song URLs of a share page (`share.trackPlayback`); `streamUrl` resolves them.
  'GET /share/stream',
  // Plain image URLs, built by `artworkUrl`.
  'GET /art/:/:',
  // Binary visualizer feature timelines, built by `visualizerEnvelopeUrl`.
  'GET /tracks/:/visualizer',
  // A browser attachment download streams directly to disk.
  'GET /me/history/export',
  'GET /playlists/:/export',
  'GET /tracks/:/download',
  'GET /admin/host/backups/:',
  'GET /admin/host/diagnostics',
  // Browser navigations of single sign-on: the sign-in page links to start, the provider redirects to the callback.
  'GET /auth/sso/start',
  'GET /auth/sso/callback',
  // Last.fm sends the browser here after the user approves the connection.
  'GET /scrobbling/lastfm/callback',
  // Acquisition providers deliver here with their job's token (docs/provider-protocol.md).
  'POST /acquisition/deliveries/:/files',
  'POST /acquisition/deliveries/:/complete',
  // Peer Squirmy instances call the built-in acquisition provider endpoints with a peer key.
  'GET /acquisition/provider/capabilities',
  'POST /acquisition/provider/resolve',
  'POST /acquisition/provider/acquire',
  'GET /acquisition/provider/jobs/:',
])

/**
 * Client methods that landed with their contracts before the server route, so clients can
 * build against them. Each entry fails the test once the server registers it: whoever adds
 * the route deletes its line.
 */
const awaitingServer = new Set<string>([])

/** `METHOD /path` with every parameter written as `:`, so names do not have to agree. */
const normalize = (route: string) => route.replace(/:\w+/g, ':')

describe('the API client', () => {
  useTestDatabase()

  it('has a method for every native route, and calls only routes that exist', async () => {
    const app = await buildApp()
    await app.ready()
    const native = new Set(registered
      // HEAD comes with every GET; OPTIONS is CORS.
      .filter((route) => route.url.startsWith(`${API_PREFIX}/`) && route.method !== 'HEAD' && route.method !== 'OPTIONS')
      .map((route) => normalize(`${route.method} ${route.url.slice(API_PREFIX.length)}`)))
    await app.close()
    const covered = new Set(Object.values(apiRoutes).map(normalize))

    expect([...native].filter((route) => !covered.has(route) && !notForClients.has(route)).sort(), 'routes with no client method').toEqual([])
    expect([...covered].filter((route) => !native.has(route) && !awaitingServer.has(route)).sort(), 'client methods with no route').toEqual([])
    expect([...notForClients].filter((route) => !native.has(route)), 'stale exceptions').toEqual([])
    expect([...awaitingServer].filter((route) => native.has(route) || !covered.has(route)), 'routes no longer awaiting the server').toEqual([])
  })
})
