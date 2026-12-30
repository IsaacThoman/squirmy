import { z } from 'zod'
import { AlbumSummary, ArtistSummary, TrackSummary } from './catalog.js'

/** The last 7 or 30 days (`week`, `month`), the last 12 calendar months (`year`), today or this month included, or everything. */
export const ListeningPeriod = z.enum(['week', 'month', 'year', 'all'])
export type ListeningPeriod = z.infer<typeof ListeningPeriod>

/** Query of `GET /me/listening`. `tz`: the device's IANA time zone, in which days, months and years begin. */
export const ListeningQuery = z.object({
  period: ListeningPeriod.default('month'),
  tz: z.string().max(64).regex(/^[A-Za-z][A-Za-z0-9_+/-]*$/).default('UTC'),
})
export type ListeningQuery = z.infer<typeof ListeningQuery>

const Totals = z.object({ plays: z.number().int(), msPlayed: z.number() })
const Rank = z.object({ key: z.string(), name: z.string(), plays: z.number().int() })

/**
 * `GET /me/listening`: what the user played themselves, with imported history and without skips.
 * The rankings are the ten most played, longest listened first on a tie. A listen imported for
 * music this server does not know is counted and ranked by name, with a null summary.
 */
export const Listening = Totals.extend({
  /** What each `timeline` entry covers. Under `all`, months for a history of up to three years, else years. */
  unit: z.enum(['day', 'month', 'year']),
  /** Oldest first, with quiet ones as zeros. `date` is the first day, as `2026-12-01`. Empty without a play. */
  timeline: z.array(Totals.extend({ date: z.iso.date() })),
  artists: z.array(Rank.extend({ artist: ArtistSummary.nullable() })),
  albums: z.array(Rank.extend({ credit: z.string().nullable(), album: AlbumSummary.nullable() })),
  tracks: z.array(Rank.extend({ credit: z.string().nullable(), track: TrackSummary.nullable() })),
})
export type Listening = z.infer<typeof Listening>
