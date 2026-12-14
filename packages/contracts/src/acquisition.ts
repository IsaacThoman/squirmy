import { z } from 'zod'
import { AudioTier, SpatialAudio, VersionId, VersionQuality } from './catalog.js'
import { Id, IsoDateTime, PageQuery, page } from './common.js'
import { ImportFileResult } from './imports.js'

/**
 * The acquisition provider protocol, version 1. A provider is an HTTP service the
 * operator runs that can supply audio files for music the server does not have.
 * See docs/provider-protocol.md for the narrative version.
 *
 * Schemas prefixed `Provider` describe the wire format between the server and a
 * provider. The rest are the admin and client API.
 */
export const PROVIDER_PROTOCOL_VERSION = 1

/**
 * `assume_available`: the provider claims to cover everything; tracks show as
 * on demand without asking first, and a failed request turns the track gray.
 * `must_resolve`: a track is on demand only after the provider confirmed an offer.
 */
export const ProviderCoverage = z.enum(['assume_available', 'must_resolve'])
export type ProviderCoverage = z.infer<typeof ProviderCoverage>

/**
 * One setting a provider can be given from the admin page. The provider declares them in
 * `capabilities.settings.fields` (and, for an adapter the desktop app can run, in its
 * `adapter.json`); the server draws a form from them and stores what the admin enters.
 */
export const ProviderSettingField = z.object({
  key: z.string().regex(/^[a-z][A-Za-z0-9]{0,39}$/),
  /** The form label. */
  label: z.string().min(1).max(60),
  /** `secret` is a text value that is stored encrypted and never returned. `folder` is a path on the provider's machine. */
  type: z.enum(['text', 'secret', 'folder', 'number', 'boolean', 'select']),
  required: z.boolean().default(false),
  help: z.string().max(200).optional(),
  placeholder: z.string().max(80).optional(),
  /** What the provider uses when the value is unset; forms start from it. */
  default: z.union([z.string(), z.number(), z.boolean()]).optional(),
  /** The choices of a `select`. */
  options: z.array(z.object({ value: z.string(), label: z.string() })).min(1).max(50).optional(),
  /** Bounds of a `number`. */
  min: z.number().optional(),
  max: z.number().optional(),
  /** A short word shown after a `number` input, e.g. "minutes". */
  unit: z.string().max(20).optional(),
})
export type ProviderSettingField = z.infer<typeof ProviderSettingField>

/** A provider's settings, in order: at most 24, with unique keys. */
export const ProviderSettingFields = z.array(ProviderSettingField).max(24)
  .refine((fields) => new Set(fields.map((field) => field.key)).size === fields.length, 'Setting keys must be unique')
export type ProviderSettingFields = z.infer<typeof ProviderSettingFields>

/** A setting's value. Null means unset, as does leaving the key out. */
export const ProviderSettingValue = z.union([z.string().max(4000), z.number(), z.boolean(), z.null()])
export type ProviderSettingValue = z.infer<typeof ProviderSettingValue>

export const ProviderSettingValues = z.record(z.string(), ProviderSettingValue)
export type ProviderSettingValues = z.infer<typeof ProviderSettingValues>

/**
 * `PUT {baseUrl}/settings`: every value, replacing what the provider held (not a merge).
 * The provider keeps them in memory only; the server stores them and sends them again
 * whenever the provider says it is not configured.
 */
export const ProviderSettingsRequest = z.object({ values: ProviderSettingValues })
export type ProviderSettingsRequest = z.infer<typeof ProviderSettingsRequest>

/** `PUT {baseUrl}/settings` answer when the values were accepted (200). */
export const ProviderSettingsResponse = z.object({ configured: z.literal(true) })
export type ProviderSettingsResponse = z.infer<typeof ProviderSettingsResponse>

/** `PUT {baseUrl}/settings` answer when they were not (422): why, and per field where it is known. */
export const ProviderSettingsRejection = z.object({
  error: z.string(),
  fields: z.record(z.string(), z.string()).optional(),
})
export type ProviderSettingsRejection = z.infer<typeof ProviderSettingsRejection>

/** The `error` of the 503 a provider answers to `/resolve` and `/acquire` until it has settings it accepts. */
export const PROVIDER_NOT_CONFIGURED = 'not_configured'

/** The `error` of the 409 a provider answers to `/holdings` with a cursor it can no longer continue: the listing starts again. */
export const PROVIDER_LISTING_EXPIRED = 'listing_expired'

/** `GET {baseUrl}/capabilities` */
export const ProviderCapabilities = z.object({
  protocol: z.literal(PROVIDER_PROTOCOL_VERSION),
  name: z.string().min(1).max(80),
  coverage: ProviderCoverage,
  /** What can be requested: single recordings, whole albums, or both. */
  kinds: z.array(z.enum(['recording', 'album'])).min(1),
  /** Container/codec names the provider can deliver, e.g. flac, mp3, m4a, opus. */
  formats: z.array(z.string()).default([]),
  /** How many acquire jobs the provider wants to run at once. */
  maxConcurrent: z.number().int().min(1).max(32).default(2),
  /**
   * The provider's own software version. Optional; when it changes (or, without one, when
   * anything else here changes) the server stops counting the tracks this provider could
   * not supply before, since the new version may well supply them.
   */
  version: z.string().trim().min(1).max(80).nullable().optional(),
  /**
   * Present when the provider takes settings from the admin page (`PUT /settings`).
   * `configured` is false until it has been given values it accepts.
   */
  settings: z.object({ configured: z.boolean(), fields: ProviderSettingFields }).optional(),
  /**
   * Present when the provider can list what it holds (`POST /holdings`), so the operator
   * can count its holdings as part of the collection. `revision` is opaque and changes
   * whenever the list would: the server lists again when it sees a new one.
   */
  holdings: z.object({ revision: z.string().max(200) }).optional(),
})
export type ProviderCapabilities = z.infer<typeof ProviderCapabilities>

/** Everything the server knows that identifies a recording. Most fields may be absent. */
export const ProviderRecordingQuery = z.object({
  mbid: z.string().nullable(),
  isrcs: z.array(z.string()),
  title: z.string(),
  artist: z.string(),
  durationMs: z.number().int().nonnegative().nullable(),
  album: z.object({
    title: z.string(),
    /** MusicBrainz release group id. */
    mbid: z.string().nullable(),
    year: z.number().int().nullable(),
    disc: z.number().int().nullable(),
    position: z.number().int().nullable(),
  }).nullable(),
})
export type ProviderRecordingQuery = z.infer<typeof ProviderRecordingQuery>

export const ProviderAlbumQuery = z.object({
  /** MusicBrainz release group id. */
  mbid: z.string().nullable(),
  title: z.string(),
  artist: z.string(),
  year: z.number().int().nullable(),
  barcode: z.string().nullable(),
  tracks: z.array(z.object({
    disc: z.number().int(),
    position: z.number().int(),
    title: z.string(),
    durationMs: z.number().int().nonnegative().nullable(),
    recordingMbid: z.string().nullable(),
    isrcs: z.array(z.string()),
    /**
     * False for a track the server already has: it is listed so the provider can tell the
     * edition apart, but must not be delivered. Absent means wanted.
     */
    wanted: z.boolean().optional(),
  })),
})
export type ProviderAlbumQuery = z.infer<typeof ProviderAlbumQuery>

export const ProviderResolveItem = z.discriminatedUnion('kind', [
  z.object({ ref: z.string(), kind: z.literal('recording'), recording: ProviderRecordingQuery }),
  z.object({ ref: z.string(), kind: z.literal('album'), album: ProviderAlbumQuery }),
])
export type ProviderResolveItem = z.infer<typeof ProviderResolveItem>

/** `POST {baseUrl}/resolve` request. */
export const ProviderResolveRequest = z.object({ items: z.array(ProviderResolveItem).min(1).max(100) })
export type ProviderResolveRequest = z.infer<typeof ProviderResolveRequest>

/** One way the provider can fulfil a request. */
export const ProviderOffer = z.object({
  /** Opaque to the server; sent back in `acquire`. */
  offerId: z.string().min(1).max(500),
  format: z.string(),
  lossless: z.boolean(),
  bitrate: z.number().int().nullable().optional(),
  sampleRate: z.number().int().nullable().optional(),
  bitDepth: z.number().int().nullable().optional(),
  channels: z.number().int().min(1).max(16).nullable().optional(),
  /** Set for spatial/immersive mixes (e.g. `dolby_atmos`); omitted or null for stereo/mono. */
  spatial: SpatialAudio.nullable().optional(),
  /** Optional display label supplied by the provider (e.g. "Dolby Atmos", "24-bit FLAC"). */
  label: z.string().trim().min(1).max(80).nullable().optional(),
  bytes: z.number().int().nullable().optional(),
  /** Rough time to deliver, for the "preparing" UI. */
  etaSeconds: z.number().int().nullable().optional(),
  /**
   * Reserved for purchasing. This version of the server ignores any offer that has a
   * price; free offers omit the field or send null.
   */
  price: z.object({ amount: z.string(), currency: z.string().length(3) }).nullable().optional(),
  expiresAt: IsoDateTime.nullable().optional(),
})
export type ProviderOffer = z.infer<typeof ProviderOffer>

/** `POST {baseUrl}/resolve` response. An item with no offers cannot be supplied. */
export const ProviderResolveResponse = z.object({
  items: z.array(z.object({ ref: z.string(), offers: z.array(ProviderOffer) })),
})
export type ProviderResolveResponse = z.infer<typeof ProviderResolveResponse>

/** `POST {baseUrl}/acquire` request. The provider uploads the files to `delivery`. */
export const ProviderAcquireRequest = z.object({
  /** The server's job id. Use it as an idempotency key: the same id may be sent twice. */
  jobId: Id,
  offerId: z.string(),
  delivery: z.object({
    /** POST multipart/form-data here, one or more `file` parts. */
    uploadUrl: z.string().url(),
    /** POST `ProviderDeliveryComplete` here when done or failed. */
    completeUrl: z.string().url(),
    /** Bearer token valid only for this job's two URLs. */
    token: z.string(),
  }),
})
export type ProviderAcquireRequest = z.infer<typeof ProviderAcquireRequest>

export const ProviderAcquireResponse = z.object({
  accepted: z.boolean(),
  /** The provider's own id, used for status polling and cancellation. */
  providerJobId: z.string().nullable().optional(),
  error: z.string().nullable().optional(),
  /**
   * Why a job was declined, when the provider knows. `busy`: it cannot take the job now
   * (too many at once); the server tries again later and does not count it against the
   * tracks. Any other value, or none, is a definite refusal.
   */
  reason: z.string().max(40).nullable().optional(),
})
export type ProviderAcquireResponse = z.infer<typeof ProviderAcquireResponse>

/** `GET {baseUrl}/jobs/{providerJobId}`, polled when the provider goes quiet. */
export const ProviderJobStatus = z.object({
  status: z.enum(['queued', 'running', 'completed', 'failed']),
  progress: z.number().min(0).max(1).nullable().optional(),
  error: z.string().nullable().optional(),
  /** Why a `failed` job failed, as in `ProviderAcquireResponse.reason`: `busy` is asked again later. */
  reason: z.string().max(40).nullable().optional(),
})
export type ProviderJobStatus = z.infer<typeof ProviderJobStatus>

/**
 * Answer to a `delivery.uploadUrl` request: what happened to each file part. A file is
 * `rejected` by name or type (see `ImportFileRejection`); a file over the operator's size
 * limit ends the request with 413 and fails the job.
 */
export const ProviderUploadResponse = z.object({ files: z.array(ImportFileResult) })
export type ProviderUploadResponse = z.infer<typeof ProviderUploadResponse>

/** Body the provider posts to `delivery.completeUrl`. */
export const ProviderDeliveryComplete = z.object({
  status: z.enum(['completed', 'failed']),
  error: z.string().nullable().optional(),
  /**
   * Why it failed, as in `ProviderAcquireResponse.reason`. `busy` (rate limited, or out of
   * capacity at the source) gets the job again later without counting it against the tracks.
   */
  reason: z.string().max(40).nullable().optional(),
})
export type ProviderDeliveryComplete = z.infer<typeof ProviderDeliveryComplete>

/**
 * What a held file's own tags say, as far as they identify it. All optional: files are often
 * badly tagged, and the server matches a holding from these the way it matches a file on
 * disk from the tags it reads.
 */
export const ProviderHoldingTags = z.object({
  title: z.string().max(1000),
  artist: z.string().max(1000),
  artists: z.array(z.string().max(1000)).max(100),
  album: z.string().max(1000),
  albumArtist: z.string().max(1000),
  /** As written: a year, or an ISO date. */
  date: z.string().max(40),
  year: z.number().int().min(0).max(9999),
  track: z.number().int().min(0).max(32_000),
  trackTotal: z.number().int().min(0).max(32_000),
  disc: z.number().int().min(0).max(32_000),
  discTotal: z.number().int().min(0).max(32_000),
  genres: z.array(z.string().max(200)).max(100),
  compilation: z.boolean(),
  isrcs: z.array(z.string().max(40)).max(50),
  barcode: z.string().max(40),
  label: z.string().max(500),
  catalogNumber: z.string().max(200),
  mbRecordingId: z.string().uuid(),
  mbTrackId: z.string().uuid(),
  mbReleaseId: z.string().uuid(),
  mbReleaseGroupId: z.string().uuid(),
  mbArtistIds: z.array(z.string().uuid()).max(100),
  mbAlbumArtistIds: z.array(z.string().uuid()).max(100),
}).partial()
export type ProviderHoldingTags = z.infer<typeof ProviderHoldingTags>

/** One file a provider holds for the operator. */
export const ProviderHolding = z.object({
  /** The provider's id for the item, stable while it is the same item. */
  id: z.string().min(1).max(200),
  /** Opaque; changes whenever anything else here would (the file was replaced or retagged). */
  version: z.string().min(1).max(200),
  /** Sent back unchanged in `/acquire` to have the file delivered. */
  offerId: z.string().min(1).max(500),
  /**
   * Where the item is at the provider, with forward slashes, relative and unique among its
   * holdings. Files in one folder are grouped as one album, and it orders tracks without a number.
   */
  path: z.string().min(1).max(1000),
  bytes: z.number().int().nonnegative().nullable().optional(),
  modifiedAt: IsoDateTime.nullable().optional(),
  durationMs: z.number().int().nonnegative(),
  /** Container or codec name, e.g. flac, mp3, m4a. */
  format: z.string().min(1).max(20),
  lossless: z.boolean(),
  bitrate: z.number().int().nonnegative().nullable().optional(),
  sampleRate: z.number().int().nonnegative().nullable().optional(),
  bitDepth: z.number().int().nonnegative().nullable().optional(),
  channels: z.number().int().min(1).max(16).nullable().optional(),
  tags: ProviderHoldingTags,
  /**
   * Identifies the content whatever its path (a checksum, an ETag). With it, an item that
   * moved keeps its match and its plays; without it a move is a removal and an addition.
   */
  contentId: z.string().min(1).max(200).nullable().optional(),
  /** A cover the provider can serve from `GET /holdings/artwork/{id}`, shared by the items of one album. */
  artwork: z.object({ id: z.string().min(1).max(200) }).nullable().optional(),
})
export type ProviderHolding = z.infer<typeof ProviderHolding>

/** The most items one `POST /holdings` answer may carry. */
export const PROVIDER_HOLDINGS_PAGE = 500

/**
 * `POST {baseUrl}/holdings`: one page of what the provider holds. `cursor` is null for the
 * first page of a listing and the previous page's `next` after that. `since` is the
 * `checkpoint` of the last listing the server finished, or null when it wants everything.
 */
export const ProviderHoldingsRequest = z.object({
  cursor: z.string().max(1000).nullable().default(null),
  since: z.string().max(1000).nullable().default(null),
  limit: z.number().int().min(1).max(PROVIDER_HOLDINGS_PAGE).default(PROVIDER_HOLDINGS_PAGE),
})
export type ProviderHoldingsRequest = z.infer<typeof ProviderHoldingsRequest>

/**
 * `POST {baseUrl}/holdings` response.
 *
 * `full: true`: the listing is everything the provider holds, page by page; when it ends
 * (`next` null) the server removes the holdings it was not given. `full: false`: the listing
 * is only what changed since `since`: `items` added or changed, `removed` ids gone; nothing
 * else is touched. A provider that cannot tell what changed since `since` (or was given
 * none) answers `full: true`. Every page of one listing says the same.
 *
 * `checkpoint` is what to send as `since` next time; it counts on the last page.
 */
export const ProviderHoldingsResponse = z.object({
  items: z.array(ProviderHolding).max(PROVIDER_HOLDINGS_PAGE),
  removed: z.array(z.string().min(1).max(200)).max(PROVIDER_HOLDINGS_PAGE).default([]),
  next: z.string().max(1000).nullable(),
  checkpoint: z.string().max(1000).nullable().default(null),
  full: z.boolean(),
})
export type ProviderHoldingsResponse = z.infer<typeof ProviderHoldingsResponse>

// ---------------------------------------------------------------------------
// Admin and client API
// ---------------------------------------------------------------------------

/** The id of an adapter the desktop app ships (`adapter.json`). */
export const AdapterId = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/)

/**
 * `adapter.json` in an adapter's package folder: what the desktop app needs to offer and
 * run it. `settings` is the same list the adapter answers in `capabilities.settings.fields`.
 */
export const AdapterManifest = z.object({
  id: AdapterId,
  name: z.string().min(1).max(80),
  summary: z.string().max(200),
  /** The script Node runs, relative to the adapter folder. */
  entry: z.string().min(1),
  settings: ProviderSettingFields,
})
export type AdapterManifest = z.infer<typeof AdapterManifest>

/**
 * How a managed provider's process is doing, as the desktop app reports it. `error` also
 * covers what the server found itself: the desktop app cannot be reached, it no longer
 * ships the adapter, or the server is not run by it any more. `error` (the text) says which.
 */
export const ManagedProviderStatus = z.object({
  adapterId: AdapterId,
  state: z.enum(['starting', 'running', 'stopped', 'error']),
  error: z.string().nullable(),
})
export type ManagedProviderStatus = z.infer<typeof ManagedProviderStatus>

/**
 * A provider's settings as the admin API shows them. `values` holds what is stored, by
 * field key; a key without a stored value is absent. A `secret` field's value is never
 * returned: its entry is `true` when one is stored and absent otherwise.
 */
export const AcquisitionProviderSettings = z.object({
  fields: ProviderSettingFields,
  values: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
  /** Whether the provider has accepted the stored values. */
  configured: z.boolean(),
})
export type AcquisitionProviderSettings = z.infer<typeof AcquisitionProviderSettings>

/**
 * Where a provider's holdings stand as part of the collection. `off`: the option is off.
 * `syncing`: its listing is being read, or is about to be for the first time. `synced`: the
 * collection has what the last listing said. `error`: the last sync did not finish, or was
 * not believed (`error` says why); what was there before is kept. `removing`: the option
 * was turned off and its holdings are being taken out.
 */
export const ProviderCollectionState = z.enum(['off', 'syncing', 'synced', 'error', 'removing'])
export type ProviderCollectionState = z.infer<typeof ProviderCollectionState>

/** "Include in collection" for one provider: what it holds counts as part of the server's collection. */
export const AcquisitionProviderCollection = z.object({
  /** The provider can list what it holds (`capabilities.holdings`); the option can only be on when it can. */
  supported: z.boolean(),
  /** The admin's choice. */
  enabled: z.boolean(),
  state: ProviderCollectionState,
  /** Files of the provider that are in the collection now. */
  items: z.number().int().nonnegative(),
  /** When a listing was last read to its end. */
  lastSyncedAt: IsoDateTime.nullable(),
  error: z.string().nullable(),
})
export type AcquisitionProviderCollection = z.infer<typeof AcquisitionProviderCollection>

export const AcquisitionProvider = z.object({
  id: Id,
  name: z.string(),
  baseUrl: z.string(),
  enabled: z.boolean(),
  coverage: ProviderCoverage,
  /** Providers are tried in descending priority. */
  priority: z.number().int(),
  capabilities: ProviderCapabilities.nullable(),
  /** When it last answered a connection test or delivered a fetch. */
  lastOkAt: IsoDateTime.nullable(),
  lastError: z.string().nullable(),
  /**
   * Set while the provider is failing: fetches of several different tracks failed with
   * nothing delivered since this time (`lastError` says why). Null while it delivers.
   */
  failingSince: IsoDateTime.nullable(),
  /**
   * Tracks this provider could not supply that are unavailable from it now: misses from its
   * current version and configuration, less than a day old.
   */
  unavailableTracks: z.number().int().nonnegative(),
  /** Set for a provider the desktop app runs; null for a custom one the operator runs. */
  managed: ManagedProviderStatus.nullable(),
  /** Set for a provider that declares settings; null otherwise. */
  settings: AcquisitionProviderSettings.nullable(),
  collection: AcquisitionProviderCollection,
})
export type AcquisitionProvider = z.infer<typeof AcquisitionProvider>

/** An adapter the desktop app can run for this server: its `adapter.json` without the entry point. */
export const AcquisitionCatalogItem = z.object({
  id: AdapterId,
  name: z.string().min(1).max(80),
  summary: z.string().max(200),
  settings: ProviderSettingFields,
})
export type AcquisitionCatalogItem = z.infer<typeof AcquisitionCatalogItem>

/**
 * `GET /admin/acquisition/catalog`: the adapters this server can run as managed providers.
 * Empty when the server is not run by the desktop app.
 */
export const AcquisitionCatalog = z.object({ items: z.array(AcquisitionCatalogItem) })
export type AcquisitionCatalog = z.infer<typeof AcquisitionCatalog>

/**
 * `POST /admin/acquisition/providers/:id/clear-misses`: the provider is asked again for every
 * track it could not supply. `cleared` is how many were unavailable from it.
 */
export const ClearProviderMissesResponse = z.object({
  cleared: z.number().int().nonnegative(),
  provider: AcquisitionProvider,
})
export type ClearProviderMissesResponse = z.infer<typeof ClearProviderMissesResponse>

/** `GET /admin/acquisition/providers`: every provider, with `nextCursor: null`. */
export const AcquisitionProviderList = page(AcquisitionProvider)
export type AcquisitionProviderList = z.infer<typeof AcquisitionProviderList>

/**
 * A custom provider: one the operator runs. The server calls `GET {baseUrl}/capabilities`
 * right away; an unreachable provider is still saved, with `lastError` set.
 */
export const CreateCustomProviderRequest = z.object({
  name: z.string().trim().min(1).max(80),
  baseUrl: z.string().url(),
  /** Shared secret the server sends as a bearer token. Never returned. */
  secret: z.string().min(8),
  enabled: z.boolean().default(true),
  priority: z.number().int().default(0),
})
export type CreateCustomProviderRequest = z.infer<typeof CreateCustomProviderRequest>

/**
 * A managed provider: an adapter from `GET /admin/acquisition/catalog`, which the desktop
 * app starts. `name` defaults to the adapter's. `settings` are the values for the adapter's
 * fields; when it rejects them the request fails with 422 `provider_settings_rejected`
 * (`ProviderSettingsRejectedDetails`) and nothing is created.
 */
export const CreateManagedProviderRequest = z.object({
  adapterId: AdapterId,
  name: z.string().trim().min(1).max(80).optional(),
  settings: ProviderSettingValues.default({}),
})
export type CreateManagedProviderRequest = z.infer<typeof CreateManagedProviderRequest>

/** `POST /admin/acquisition/providers`: a managed provider (it has `adapterId`) or a custom one. */
export const CreateAcquisitionProviderRequest = z.union([CreateManagedProviderRequest, CreateCustomProviderRequest])
export type CreateAcquisitionProviderRequest = z.infer<typeof CreateAcquisitionProviderRequest>

/**
 * `details` of the 422 `provider_settings_rejected` error: the provider's message for each
 * field it named. The error's own message is the provider's summary.
 */
export const ProviderSettingsRejectedDetails = z.object({ fields: z.record(z.string(), z.string()) })
export type ProviderSettingsRejectedDetails = z.infer<typeof ProviderSettingsRejectedDetails>

/**
 * `PATCH /admin/acquisition/providers/:id`. Keys left out keep their value, so nothing here
 * has a default. A managed provider's `baseUrl` and `secret` cannot be set
 * (409 `provider_managed`).
 */
export const UpdateAcquisitionProviderRequest = z.object({
  name: z.string().trim().min(1).max(80),
  baseUrl: z.string().url(),
  secret: z.string().min(8),
  enabled: z.boolean(),
  priority: z.number().int(),
  /**
   * Overrides the coverage the provider declares, and survives later `capabilities`
   * answers: an operator whose provider fetches nearly anything sets `assume_available` so
   * search results are playable on first sight instead of after a resolve.
   */
  coverage: ProviderCoverage,
  /**
   * Values for the settings the provider declares, replacing the stored ones: a key left
   * out or null is unset. `secret` fields are the exception: left out keeps the stored
   * value, null removes it. The provider is given the values before they are stored, and
   * when it rejects them the request fails with 422 `provider_settings_rejected` and
   * nothing changes.
   */
  settings: ProviderSettingValues,
  /**
   * Counts what the provider holds as part of the collection (`collection` on the provider).
   * Turning it on needs a provider that lists its holdings (409 `provider_has_no_holdings`
   * otherwise) and starts a sync; turning it off takes its holdings out of the collection.
   */
  includeInCollection: z.boolean(),
}).partial()
export type UpdateAcquisitionProviderRequest = z.infer<typeof UpdateAcquisitionProviderRequest>

/**
 * `resolving`: asking providers for offers (or waiting for a free slot at the provider).
 * `queued`: the provider accepted the job. `downloading`: files are arriving.
 * `importing`: the delivery is complete and the import pipeline has it. `rejected`: refused
 * by policy or by the provider before anything was fetched.
 */
export const AcquisitionJobStatus = z.enum(['resolving', 'queued', 'downloading', 'importing', 'completed', 'failed', 'rejected'])
export type AcquisitionJobStatus = z.infer<typeof AcquisitionJobStatus>

/**
 * Why a job was started, which orders waiting jobs (`play` first, then `prefetch`,
 * `download`, `library`). `play`: the current queue entry. `prefetch`: an upcoming entry.
 * `library`: added to someone's library or an explicit request. `download`: a device is
 * downloading it.
 */
export const AcquisitionOrigin = z.enum(['play', 'prefetch', 'library', 'download'])
export type AcquisitionOrigin = z.infer<typeof AcquisitionOrigin>

export const AcquisitionJob = z.object({
  id: Id,
  providerId: Id,
  providerName: z.string(),
  /** Username of whoever asked; null once that user is deleted or when requested by a peer server. */
  requestedBy: z.string().nullable(),
  /** Name of the peer Squirmy instance that triggered this fetch via passthrough, when applicable. */
  requestedByPeer: z.string().nullable().optional(),
  trackId: Id.nullable(),
  albumId: Id.nullable(),
  title: z.string(),
  status: AcquisitionJobStatus,
  error: z.string().nullable(),
  /** The import that received the delivery, once files arrived. */
  importId: Id.nullable(),
  origin: AcquisitionOrigin,
  /** Target quality tier requested for this job, or null/omitted for the server's default stereo policy. */
  tier: AudioTier.nullable().optional(),
  /** Spatial format requested for this job (`dolby_atmos`), or null/omitted for standard stereo. */
  spatial: SpatialAudio.nullable().optional(),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  completedAt: IsoDateTime.nullable(),
})
export type AcquisitionJob = z.infer<typeof AcquisitionJob>

/** `GET /admin/acquisition/jobs`: newest first. */
export const AcquisitionJobListQuery = PageQuery.extend({ status: AcquisitionJobStatus.optional() })
export type AcquisitionJobListQuery = z.infer<typeof AcquisitionJobListQuery>
export const AcquisitionJobList = page(AcquisitionJob)
export type AcquisitionJobList = z.infer<typeof AcquisitionJobList>

/**
 * Query of `POST /tracks/:id/acquire` and `POST /albums/:id/acquire`. `albumId` (tracks
 * only) is the album the track is played from, so the request names it. `origin` defaults
 * to `library`; a device downloading music says `download`. Play and prefetch requests come
 * from the server itself, so clients cannot claim them.
 */
export const AcquireQuery = z.object({
  albumId: Id.optional(),
  origin: z.enum(['library', 'download']).optional(),
  /** Request a specific quality tier (`hi_res_lossless`, `lossless`, `dolby_atmos`, `lossy`) instead of the default policy. */
  tier: AudioTier.optional(),
  /** Request an additional spatial format (`dolby_atmos`); equivalent to `tier: 'dolby_atmos'`. */
  spatial: SpatialAudio.optional(),
})
export type AcquireQuery = z.infer<typeof AcquireQuery>

/** One format an enabled provider can supply for an album (`GET /albums/:id/acquire/formats`). */
export const AcquirableFormat = z.object({
  tier: AudioTier,
  /** The album's version id for this tier (`<displayReleaseId>:<tier>`), when the album has a display release. */
  versionId: VersionId.optional(),
  /** Provider-supplied label when present; clients otherwise format `quality`. */
  label: z.string().nullable().optional(),
  quality: VersionQuality,
  /** Tracks on the album's display edition. */
  trackCount: z.number().int().nonnegative(),
  /** Tracks already held on the server in this tier. */
  ownedTrackCount: z.number().int().nonnegative(),
  /** Tracks missing in this tier that can be requested. */
  missingTrackCount: z.number().int().nonnegative(),
  /** True while an acquisition job for this album and tier is already running. */
  inFlight: z.boolean(),
})
export type AcquirableFormat = z.infer<typeof AcquirableFormat>

/** `GET /albums/:id/acquire/formats`: formats providers can supply for an album. */
export const AlbumAcquirableFormats = z.object({
  albumId: Id,
  items: z.array(AcquirableFormat),
})
export type AlbumAcquirableFormats = z.infer<typeof AlbumAcquirableFormats>

/**
 * `POST /tracks/:id/acquire` and `POST /albums/:id/acquire` (202). The jobs now working on
 * the request: an existing job when one is already in flight, one job for an album the
 * provider takes whole, or one per missing track otherwise. Error codes: `acquire_not_allowed`
 * (the user may not trigger fetches), `already_available`, `not_available` (no enabled
 * provider covers it), `acquire_limit_reached` (429: a member has too many fetches
 * running). The cache limit never refuses a request; it evicts instead.
 */
export const AcquireResponse = z.object({ items: z.array(AcquisitionJob) })
export type AcquireResponse = z.infer<typeof AcquireResponse>

/** Operator policy for on-demand fetching, stored with the server settings. */
export const AcquisitionPolicy = z.object({
  /** Prefer lossless offers when a provider returns several. */
  preferLossless: z.boolean().default(true),
  /** Also queue a Dolby Atmos copy when a provider offers one alongside stereo. */
  fetchDolbyAtmos: z.boolean().default(false),
  subsonicOnDemand: z.boolean().default(false),
  subsonicStreamWaitSeconds: z.number().int().min(5).max(120).default(30),
  /** Reject deliveries larger than this per file. */
  maxFileBytes: z.number().int().min(0).default(500 * 1024 ** 2),
  /**
   * Cache limit for files delivered by providers. Reaching it evicts the least recently
   * played unpinned files instead of refusing a fetch, so playback never fails on it.
   * 0 means unlimited.
   */
  storageQuotaBytes: z.number().int().min(0).default(0),
  /**
   * Keep saved (hearted) albums, songs and playlist tracks from being evicted, and fetch
   * missing tracks when an album or song is saved. When false, saving has no effect on
   * fetching or cache retention: cached files are kept only while queued, played in the
   * last day, within their arrival grace period, or explicitly pinned in the cache.
   */
  keepSavedMusic: z.boolean().default(true),
  /**
   * Allow pinning albums, songs or playlists in the server cache so eviction never deletes
   * their cached files. Disabled by default.
   */
  cachePinsEnabled: z.boolean().default(false),
  /** Fail a job whose provider has not delivered after this long. */
  timeoutSeconds: z.number().int().min(30).max(86_400).default(900),
  /** Managed library root that receives the files. Null means the root imports go to (`importRootId`). */
  targetRootId: Id.nullable().default(null),
  /**
   * Origin the delivery URLs handed to providers start with, e.g. `http://app:4747` for
   * a provider in another container. Null means `PUBLIC_URL`, else `http://localhost:<PORT>`.
   */
  deliveryBaseUrl: z.string().url().nullable().default(null),
})
export type AcquisitionPolicy = z.infer<typeof AcquisitionPolicy>

/**
 * `GET /admin/acquisition/usage`: the provider cache against its limit. Pinned files (in a
 * stored queue or played in the last day, plus saved/playlist music while `keepSavedMusic`
 * is on and cache-pinned items while `cachePinsEnabled` is on) are never evicted.
 * `limitBytes` is `storageQuotaBytes`, 0 for unlimited.
 */
export const AcquisitionUsage = z.object({
  cachedFiles: z.number().int().nonnegative(),
  cachedBytes: z.number().int().nonnegative(),
  pinnedFiles: z.number().int().nonnegative(),
  pinnedBytes: z.number().int().nonnegative(),
  lossyFiles: z.number().int().nonnegative(),
  lossyBytes: z.number().int().nonnegative(),
  lossyPinnedFiles: z.number().int().nonnegative(),
  lossyPinnedBytes: z.number().int().nonnegative(),
  limitBytes: z.number().int().nonnegative(),
})
export type AcquisitionUsage = z.infer<typeof AcquisitionUsage>

/**
 * `POST /admin/acquisition/cache/clear`: deletes cached provider deliveries from managed
 * folders so they free space or re-fetch under the current policy and providers. Active
 * imports and tracks currently playing in a live session are kept.
 */
export const ClearAcquisitionCacheScope = z.enum(['lossy', 'all'])
export type ClearAcquisitionCacheScope = z.infer<typeof ClearAcquisitionCacheScope>

export const ClearAcquisitionCacheRequest = z.object({
  /** `'lossy'` deletes only probed non-lossless cached files; `'all'` deletes every cached format. */
  scope: ClearAcquisitionCacheScope.default('lossy'),
  /** Also delete pinned cached files (in a stored queue, played in the last day, saved/playlist when `keepSavedMusic` is on, or explicitly pinned when `cachePinsEnabled` is on). */
  includePinned: z.boolean().default(false),
})
export type ClearAcquisitionCacheRequest = z.infer<typeof ClearAcquisitionCacheRequest>

export const ClearAcquisitionCacheResponse = z.object({
  deletedFiles: z.number().int().nonnegative(),
  deletedBytes: z.number().int().nonnegative(),
  usage: AcquisitionUsage,
})
export type ClearAcquisitionCacheResponse = z.infer<typeof ClearAcquisitionCacheResponse>

/** `PATCH /admin/acquisition/policy`. Keys left out keep their value. */
export const UpdateAcquisitionPolicy = z.object({
  preferLossless: z.boolean(),
  fetchDolbyAtmos: z.boolean(),
  subsonicOnDemand: z.boolean(),
  subsonicStreamWaitSeconds: z.number().int().min(5).max(120),
  maxFileBytes: z.number().int().min(0),
  storageQuotaBytes: z.number().int().min(0),
  keepSavedMusic: z.boolean(),
  cachePinsEnabled: z.boolean(),
  timeoutSeconds: z.number().int().min(30).max(86_400),
  targetRootId: Id.nullable(),
  deliveryBaseUrl: z.string().url().nullable(),
}).partial()
export type UpdateAcquisitionPolicy = z.infer<typeof UpdateAcquisitionPolicy>

// ---------------------------------------------------------------------------
// Serving this server as an acquisition provider to other Squirmy instances
// ---------------------------------------------------------------------------

/**
 * Settings for exposing this server as a protocol v1 acquisition provider under
 * `/api/v1/acquisition/provider`. Off by default.
 */
export const ProviderServerSettings = z.object({
  /** Whether peer Squirmy instances may query and fetch music from this server. */
  enabled: z.boolean().default(false),
  /** Also serve cached files fetched by this server's own acquisition providers (`_Fetched/`). */
  includeCachedFiles: z.boolean().default(true),
  /** Forward missing track requests to this server's own enabled acquisition providers. */
  passthroughEnabled: z.boolean().default(false),
  /** Maximum seconds to wait for an upstream provider to deliver a passthrough track. */
  passthroughTimeoutSeconds: z.number().int().min(10).max(600).default(60),
  /** Maximum chained Squirmy hops allowed when forwarding passthrough requests. */
  passthroughMaxHops: z.number().int().min(1).max(3).default(1),
  /** Maximum concurrent acquire jobs accepted from downstream peers. */
  maxConcurrent: z.number().int().min(1).max(32).default(4),
  /** Allow delivering files to RFC1918 LAN / Docker private addresses. */
  allowPrivateDelivery: z.boolean().default(false),
  /** Base URL downstream instances configure as a provider, derived from PUBLIC_URL. Read only. */
  providerUrl: z.string().nullable().default(null),
})
export type ProviderServerSettings = z.infer<typeof ProviderServerSettings>

/** `PATCH /admin/acquisition/server`. Keys left out keep their value. */
export const UpdateProviderServerSettings = z.object({
  enabled: z.boolean(),
  includeCachedFiles: z.boolean(),
  passthroughEnabled: z.boolean(),
  passthroughTimeoutSeconds: z.number().int().min(10).max(600),
  passthroughMaxHops: z.number().int().min(1).max(3),
  maxConcurrent: z.number().int().min(1).max(32),
  allowPrivateDelivery: z.boolean(),
}).partial()
export type UpdateProviderServerSettings = z.infer<typeof UpdateProviderServerSettings>

/** Named shared secret authorizing a peer Squirmy instance to use this server as a provider. */
export const ProviderPeerKey = z.object({
  id: Id,
  name: z.string(),
  createdAt: IsoDateTime,
  lastUsedAt: IsoDateTime.nullable(),
  /** Returned once, on creation. */
  secret: z.string().optional(),
})
export type ProviderPeerKey = z.infer<typeof ProviderPeerKey>

/** `GET /admin/acquisition/server/keys`: every peer key, with `nextCursor: null`. */
export const ProviderPeerKeyList = page(ProviderPeerKey)
export type ProviderPeerKeyList = z.infer<typeof ProviderPeerKeyList>

/** `POST /admin/acquisition/server/keys`. */
export const CreateProviderPeerKeyRequest = z.object({
  name: z.string().trim().min(1).max(80),
})
export type CreateProviderPeerKeyRequest = z.infer<typeof CreateProviderPeerKeyRequest>
