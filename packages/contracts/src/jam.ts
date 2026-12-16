import { z } from 'zod'
import { Id } from './common.js'
import { SearchQuery } from './search.js'
import { DeviceInfo, JamCommand, JamMember, SessionQueue, SessionState } from './session.js'

/**
 * A link opens /jam/:token. Only the join request sends that token. All subsequent
 * /api/v1/jam calls carry the revocable participant credential in X-Jam-Token.
 */
export const JamNameRequest = z.object({
  name: z.string().trim().max(32).regex(/^[^\p{Cc}\u202a-\u202e\u2066-\u2069]*$/u),
})
export type JamNameRequest = z.infer<typeof JamNameRequest>

export const JamJoinRequest = JamNameRequest.partial().extend({
  token: z.string().min(1).max(128),
  /** Resume this participant, even if the host has since made a new link. */
  guestToken: z.string().min(1).max(128).optional(),
})
export type JamJoinRequest = z.infer<typeof JamJoinRequest>

/** With a version, wait up to 15 seconds for a change. A held queue is not sent again. */
export const JamSessionQuery = z.object({
  version: z.coerce.number().int().nonnegative().optional(),
  queueVersion: z.coerce.number().int().nonnegative().optional(),
})
export type JamSessionQuery = z.infer<typeof JamSessionQuery>

export const JamSnapshot = z.object({
  version: z.number().int(),
  queueVersion: z.number().int(),
  serverTime: z.number(),
  hostName: z.string(),
  /** Includes the host under a temporary participant id. */
  members: z.array(JamMember),
  deviceName: z.string().nullable(),
  /** Used for the active output icon. Older servers only send the display name. */
  deviceKind: DeviceInfo.shape.kind.nullable().optional(),
  /** Opaque within this session, even when two outputs have the same display name. */
  outputId: z.string().nullable(),
  volume: z.number().min(0).max(1),
  state: SessionState.pick({
    current: true, playing: true, positionMs: true, anchorAt: true, rate: true, stalled: true,
    shuffle: true, repeat: true, autoplay: true, context: true, fromManual: true, sleepTimer: true,
  }),
  queue: SessionQueue.pick({ manual: true, queue: true, autoplayQueue: true }).optional(),
})
export type JamSnapshot = z.infer<typeof JamSnapshot>

export const JamJoined = z.object({ guestToken: z.string(), participantId: Id, snapshot: JamSnapshot })
export type JamJoined = z.infer<typeof JamJoined>

export const JamCommandRequest = z.object({
  commandId: z.string().min(1).max(64),
  command: JamCommand,
  /** Ignore a late slider edit after a skip or transfer. */
  ifEntryId: z.string().min(1).max(512).optional(),
  ifOutputId: z.string().min(1).max(64).optional(),
})
export type JamCommandRequest = z.infer<typeof JamCommandRequest>
export const JamCommandResponse = z.object({ ok: z.literal(true), version: z.number().int() })
export type JamCommandResponse = z.infer<typeof JamCommandResponse>

/** Search the collection and the wider catalog without exposing personal playlists or likes. */
export const JamSearchQuery = SearchQuery.omit({ scope: true, liked: true }).extend({
  type: z.enum(['artist', 'album', 'track', 'lyrics', 'credits']).optional(),
})
export type JamSearchQuery = z.infer<typeof JamSearchQuery>
