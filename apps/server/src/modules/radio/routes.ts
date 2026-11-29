import { Id, RadioPresetRequest, type MixDetail, type RadioResponse } from '@squirmy/contracts'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { requireUser } from '../../lib/auth.js'
import { presetRadio, radioPresets } from './presets.js'
import { mixDetail } from './mixes.js'
import { artistRadio, sonicRadio, trackRadio } from './radio.js'
import { openSimilarMix } from './similar-mixes.js'

const IdParams = z.object({ id: Id })

export async function radioRoutes(app: FastifyInstance) {
  app.get('/radio/presets', async request => radioPresets(requireUser(request).id))
  app.post('/radio/preset', async request => presetRadio(requireUser(request).id, RadioPresetRequest.parse(request.body)))
  app.post('/radio/track/:id', async (request): Promise<RadioResponse> =>
    trackRadio(requireUser(request).id, IdParams.parse(request.params).id))
  app.post('/radio/artist/:id', async (request): Promise<RadioResponse> =>
    artistRadio(requireUser(request).id, IdParams.parse(request.params).id))
  // Before `/mixes/:id`, though the router prefers a static segment anyway. GET: to a client
  // it is a read, of a mix made once a day.
  app.get('/mixes/track/:id', async (request): Promise<MixDetail> =>
    openSimilarMix(requireUser(request).id, 'track', IdParams.parse(request.params).id))
  app.get('/mixes/album/:id', async (request): Promise<MixDetail> =>
    openSimilarMix(requireUser(request).id, 'album', IdParams.parse(request.params).id))
  app.get('/mixes/:id', async (request): Promise<MixDetail> =>
    mixDetail(requireUser(request).id, IdParams.parse(request.params).id))
  // Installed apps from before Similar songs still offer "Songs that sound like this".
  app.post('/radio/sonic/:id', async (request): Promise<RadioResponse> =>
    sonicRadio(requireUser(request).id, IdParams.parse(request.params).id))
}
