import { z } from 'zod'
import { Artwork } from './catalog.js'
import { Id } from './common.js'
import { PlaybackContext, QueueSeed } from './session.js'

/**
 * `POST /api/v1/radio/track/:id` and `POST /api/v1/radio/artist/:id`: about 50 tracks,
 * the first being the seed track (for an artist, one of its top owned tracks). Play them
 * with the `playTracks` session command and this `context`, whose `type` is `radio` and
 * whose `id` is `track:<id>` or `artist:<id>`. With autoplay on, the session keeps the
 * radio going from the tracks just played once these run out.
 */
export const RadioResponse = z.object({ context: PlaybackContext, tracks: z.array(QueueSeed).min(1) })
export type RadioResponse = z.infer<typeof RadioResponse>

export const radioMoods = {
  chill: 'Chill',
  focus: 'Focus',
  energetic: 'Energetic',
  late_night: 'Late night',
  upbeat: 'Upbeat',
} as const
const RadioDecade = z.number().int().min(1000).max(9990).multipleOf(10)

/** `POST /api/v1/radio/preset`. Decades are represented by their first year. */
export const RadioPreset = z.discriminatedUnion('type', [
  z.object({ type: z.literal('mood'), mood: z.enum(Object.keys(radioMoods) as (keyof typeof radioMoods)[]) }),
  z.object({ type: z.literal('decade'), decade: RadioDecade }),
  z.object({ type: z.literal('deep-cuts') }),
])
export type RadioPreset = z.infer<typeof RadioPreset>

/** The song shown on a station card starts the queue if it still qualifies for the station. */
export const RadioPresetRequest = RadioPreset.and(z.object({ startTrackId: Id.optional() }))
export type RadioPresetRequest = z.infer<typeof RadioPresetRequest>

export const StationSummary = z.object({
  /** The station's session context id. */
  id: z.string(),
  title: z.string(),
  preset: RadioPreset,
  startTrackId: Id,
  artwork: Artwork.nullable(),
})
export type StationSummary = z.infer<typeof StationSummary>

/** `GET /api/v1/radio/presets`. Decades with playable tracks on this server. */
export const RadioPresets = z.object({ decades: z.array(RadioDecade) })
export type RadioPresets = z.infer<typeof RadioPresets>
