import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import { getConfig } from '../../config.js'

/** A normal web URL is the fallback on every server, including private LAN installs.
 * When this server is also a signed invocation domain, the same URL can open iOS. */
export async function jamWeb(app: FastifyInstance) {
  const { SQUIRMY_IOS_APP_CLIP_PARENT_ID: parent, SQUIRMY_IOS_APP_STORE_ID: storeId, SQUIRMY_WEB_DIST: dist } = getConfig()
  app.get('/.well-known/apple-app-site-association', async (_request, reply) => {
    if (!parent) return reply.code(404).send({ error: { code: 'not_found', message: 'Not found' } })
    return {
      appclips: { apps: [`${parent}.Clip`] },
      applinks: { details: [{ appIDs: [parent], components: [{ '/': '/jam/*' }] }] },
    }
  })

  if (!dist) return
  const index = await readFile(path.join(dist, 'index.html'), 'utf8')
  const bundleId = parent?.slice(parent.indexOf('.') + 1)
  const page = bundleId && storeId
    ? index.replace('</head>', `<meta name="apple-itunes-app" content="app-id=${storeId}, app-clip-bundle-id=${bundleId}.Clip, app-clip-display=card"></head>`)
    : index
  app.get('/jam/*', async (_request, reply) => {
    // Keep the invitation out of intermediary caches, outgoing requests and search results.
    return reply.type('text/html; charset=utf-8')
      .header('cache-control', 'private, no-store')
      .header('referrer-policy', 'no-referrer')
      .header('x-robots-tag', 'noindex, nofollow')
      .send(page)
  })
}
