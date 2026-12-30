import type {
  AccountDeletion,
  AccountSecurity,
  AcquireQuery,
  AcquireResponse,
  AcquisitionCatalog,
  AcquisitionJobList,
  AcquisitionJobListQuery,
  AcquisitionPolicy,
  AcquisitionProvider,
  AcquisitionProviderList,
  AcquisitionUsage,
  ActivityResponse,
  AddPlaylistItemsRequest,
  AddPlaylistItemsResult,
  AdminUploadAlbumQuery,
  AdminUploadsQuery,
  AlbumAcquirableFormats,
  AlbumDetail,
  AlbumPage,
  AlbumSummary,
  AppPassword,
  AppPasswordList,
  ApproveTvPairing,
  ApproveUserRequest,
  ArtistDetail,
  ArtistPage,
  ArtistReleasesQuery,
  ArtistSongsQuery,
  ArtistSummary,
  Artwork,
  AuthResponse,
  AuthSessionList,
  CachePinEntityType,
  CachePinsResponse,
  CatalogIndexStatus,
  ChangePasswordRequest,
  ClearAcquisitionCacheRequest,
  ClearAcquisitionCacheResponse,
  ClearProviderMissesResponse,
  ConfirmTwoFactorRequest,
  ConnectInfo,
  ConnectListenBrainzRequest,
  CreateAcquisitionProviderRequest,
  CreateAppPasswordRequest,
  CreateCustomMixRequest,
  CreateImportRequest,
  CreateLibraryRootRequest,
  CreatePlaylistRequest,
  CreateProviderPeerKeyRequest,
  CreateShareRequest,
  CreateUserRequest,
  CreateWebhook,
  CustomMixConfig,
  CustomMixRunList,
  DeleteAccountRequest,
  DeleteUploadsResponse,
  DetailQuery,
  DeviceInfo,
  DirectoryListing,
  DirectoryQuery,
  DuplicatePage,
  DuplicateQuery,
  EnableTwoFactorRequest,
  EqualizerProfileInput,
  GenrePage,
  GenreRecommendations,
  GenreRecommendationsQuery,
  HealthPage,
  HistoryImport,
  HistoryImports,
  HistoryImportSource,
  HistoryPage,
  HomeQuery,
  HomeResponse,
  HostBackupEntry,
  HostBackupList,
  HostConfig,
  HostLogList,
  HostLogsQuery,
  HostOpenFolderRequest,
  HostPickFolderRequest,
  HostPickFolderResponse,
  HostRelayRegisterRequest,
  HostRelayRegisterResponse,
  HostRelayToggleRequest,
  HostStatus,
  HostUpdateCheckResult,
  HostUpdateInstallRequest,
  Import,
  ImportAlbumList,
  ImportFilesResponse,
  ImportList,
  ImportListQuery,
  ImportOptions,
  IntegrationConfig,
  JamLink,
  JobQueueStats,
  LastFmConnectRequest,
  LastFmConnectStart,
  LibraryItemPage,
  LibraryItemsQuery,
  LibraryPinKind,
  LibraryQuery,
  LibraryRoot,
  LibraryRootList,
  LibraryStats,
  LikeEntityType,
  LikeQuery,
  LinkSsoRequest,
  LoginRequest,
  LookupTvPairing,
  Lyrics,
  MatchActionResult,
  MatchCandidateList,
  MatchCandidatesQuery,
  MatchReviewDetail,
  MatchReviewList,
  MatchReviewQuery,
  MixDetail,
  MixDiscoverQuery,
  MixDiscoverResponse,
  MixPage,
  MixPreview,
  MixSnapshotRequest,
  MixSummary,
  MovePlaylistItemRequest,
  Ok,
  OrganizeBatch,
  OrganizeBatchAccepted,
  OrganizeBatchList,
  OrganizeBatchListQuery,
  OrganizePreviewRequest,
  OrganizeTemplateInfo,
  Page,
  PageQuery,
  Passkey,
  PasskeyLoginRequest,
  PasskeyOptions,
  PlaybackControl,
  PlaybackDescriptor,
  PlaybackQuery,
  PlaylistCollaborator,
  PlaylistCollaboratorRole,
  PlaylistDedupeResult,
  PlaylistDetail,
  PlaylistFolder,
  PlaylistFolderRequest,
  PlaylistItemIdsRequest,
  PlaylistImportResult,
  PlaylistPage,
  PlaylistPerson,
  PlaylistSummary,
  PollTvPairing,
  ProviderPeerKey,
  ProviderPeerKeyList,
  ProviderServerSettings,
  PublicShare,
  QualityPage,
  RatingEntityType,
  RatingRequest,
  RecoveryCodes,
  RegisterPasskeyRequest,
  RematchAlbumRequest,
  RemoveDuplicate,
  RenamePasskeyRequest,
  ResolveReviewRequest,
  ScanRootResponse,
  ScrobblingStatus,
  SearchFacets,
  SearchResponse,
  SearchResultKind,
  ServerSettings,
  SessionSnapshot,
  SetupRequest,
  SetupStatus,
  ShareLink,
  ShareLinkPage,
  ShareTrackPlayback,
  ShareTrackQuery,
  SignupRequest,
  SsoExchangeRequest,
  SsoLinkStart,
  SsoTestResult,
  StartCatalogIndexImport,
  StartPasskeyRequest,
  StartTvPairing,
  StartTwoFactorRequest,
  SyncChanges,
  SyncChangesQuery,
  SyncRows,
  SyncRowsRequest,
  SyncSnapshotPage,
  SyncSnapshotQuery,
  SyncTracks,
  SyncTracksRequest,
  TagEdit,
  TagEditResult,
  TagEditor,
  TrackPage,
  TrackQuery,
  TrackSonic,
  TrackSummariesRequest,
  TrackSummariesResponse,
  TrackSummary,
  TrackVersions,
  TrackVersionsQuery,
  TvPairing,
  TvPairingPoll,
  TvPairingPreview,
  TwoFactorLoginRequest,
  TwoFactorSetup,
  UnlikeResponse,
  UpdateAcquisitionPolicy,
  UpdateAcquisitionProviderRequest,
  UpdateCustomMixRequest,
  UpdateHostConfigRequest,
  UpdateIntegrationConfig,
  UpdateLibraryRootRequest,
  UpdatePlaylistRequest,
  UpdateProviderServerSettings,
  UpdateServerSettings,
  UpdateUserRequest,
  UpdateUserSettings,
  UploadAlbumPage,
  UploadFileList,
  User,
  UserList,
  UserSecurity,
  UserSettings,
  VersionPickRequest,
  VersionPickType,
  WantEntityType,
  WantPage,
  Webhook,
  WebhookDelivery,
} from '@squirmy/contracts'
import { API_PREFIX, ART_SIZES } from '@squirmy/contracts/runtime'
import type { z } from 'zod'
import type { apiRoutes } from './routes.js'

/** An `AbortSignal`; client-core is built without the DOM and Node types that declare it. */
export type AbortSignalLike = { readonly aborted: boolean }

/** The subset of `fetch` the client uses. The platform's `fetch` satisfies it. */
export type FetchLike = (url: string, init: {
  method: string
  headers: Record<string, string>
  body?: string
  credentials: 'include' | 'omit'
  redirect?: 'error'
  signal?: AbortSignalLike
}) => Promise<{ ok: boolean; status: number; statusText: string; text(): Promise<string> }>

export type ApiClientOptions = {
  /**
   * The server's root URL, under which `/api/v1` lives, without a trailing slash:
   * `https://music.example.com`, or `''` for same-origin web.
   */
  baseUrl: string
  /**
   * Returns the bearer token of native clients. When it returns a token the request
   * carries `Authorization: Bearer …`; otherwise it is sent with cookies
   * (`credentials: 'include'`).
   */
  getToken?: () => string | null | undefined | Promise<string | null | undefined>
  /** Defaults to `globalThis.fetch`. */
  fetch?: FetchLike
  /** Called on every 401 before the `ApiError` is thrown, e.g. to sign out. */
  onUnauthorized?: () => void
  /**
   * Sent as `X-Squirmy-Client`. The web app must send `web`: only then does the server
   * set the session cookie on setup, login and sign-up. Defaults to `client-core`.
   */
  client?: string
  /** For uploads. Default to `globalThis.XMLHttpRequest` and `globalThis.FormData`. */
  xhr?: () => XhrLike
  formData?: () => FormDataLike
  /**
   * Parse responses with the contract schemas, throwing on a mismatch. Defaults to true;
   * production builds pass false (`import.meta.env.DEV`, `__DEV__`).
   */
  validate?: boolean
}

/**
 * The parts of `XMLHttpRequest` an upload uses. Browsers and React Native have it; `fetch`
 * cannot report how much of a request body has been sent.
 */
export type XhrLike = {
  open(method: string, url: string): void
  setRequestHeader(name: string, value: string): void
  withCredentials: boolean
  upload: { onprogress: ((event: { loaded: number; total: number; lengthComputable: boolean }) => void) | null }
  onload: (() => void) | null
  onerror: (() => void) | null
  onabort: (() => void) | null
  status: number
  statusText: string
  responseText: string
  send(body: unknown): void
  abort(): void
}

/** The parts of `FormData` an upload uses. */
export type FormDataLike = { append(name: string, value: unknown, filename?: string): void }

/** One file of an upload. */
export type UploadFile = {
  /** A `File` or `Blob` in browsers, `{ uri, name, type }` in React Native. */
  data: unknown
  name: string
  /** Its path inside the import, such as a dropped folder's `webkitRelativePath`. */
  relativePath?: string
}

/** Browser `File` or `Blob` shape; client-core builds without DOM types. */
export type BlobLike = {
  readonly size: number
  readonly type: string
  readonly name?: string
}

export type UploadOptions = {
  /** Bytes of the request sent so far; `total` is null when the platform cannot tell. */
  onProgress?: (progress: { loaded: number; total: number | null }) => void
  /** Aborting it cancels the upload, which then fails with `ApiError` code `aborted`. */
  signal?: AbortSignalLike & { addEventListener(type: 'abort', listener: () => void): void }
}

/**
 * Any failed request. `status` is the HTTP status, or 0 when the request never got a
 * response (`code: 'network_error'`). `code` is the server's stable error code.
 */
export class ApiError extends Error {
  override readonly name = 'ApiError'
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message)
  }
}

/**
 * The per-field messages of a save a provider rejected (`provider_settings_rejected`, from
 * creating a managed provider or patching `settings`), by field key. Null for any other
 * error. The error's `message` is the provider's summary.
 */
export function providerSettingErrors(error: unknown): Record<string, string> | null {
  if (!(error instanceof ApiError) || error.code !== 'provider_settings_rejected') return null
  const details = error.details
  if (!details || typeof details !== 'object' || Array.isArray(details)) return {}
  const raw = (details as { fields?: unknown }).fields
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const fields: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== 'string') return {}
    fields[key] = value
  }
  return fields
}

/** Per-call options of the methods that accept them. `signal` aborts the request (it then fails with `network_error`). */
export type CallOptions = { signal?: AbortSignalLike }

export type ApiRouteKey = Exclude<keyof typeof apiRoutes, 'search.library'>
export type SyncInputRouteKey = 'sync.snapshot' | 'sync.changes' | 'sync.tracks' | 'sync.rows'

/** Optional validation hooks wired in by `createApiClient`; omitted by `createUnvalidatedApiClient`. */
export type ApiClientHooks = {
  parseResponse?: (route: ApiRouteKey, json: unknown, variant?: string) => unknown
  parseInput?: (route: SyncInputRouteKey, value: unknown) => unknown
}

type Query = Record<string, string | number | boolean | null | undefined>
type RequestOptions = { query?: Query; body?: unknown; signal?: AbortSignalLike; variant?: string }
/** Request bodies accept the schema's input type, so fields with defaults are optional. */
type Input<T extends z.ZodType> = z.input<T>
type SearchParams = SearchFacets & { genre?: string; catalog?: boolean; q: string; limit?: number; type?: SearchResultKind; offset?: number; scope?: 'library' | 'server'; wait?: number }
type LikedItems = { track: TrackSummary; album: AlbumSummary; artist: ArtistSummary; mix: MixSummary }

/**
 * Shared client factory with optional validation hooks so `createUnvalidatedApiClient`
 * (zero Zod dependency) and `createApiClient` share every route definition without duplication.
 */
export function buildApiClient(options: Omit<ApiClientOptions, 'validate'>, hooks?: ApiClientHooks) {
  const base = `${trimSlash(options.baseUrl)}${API_PREFIX}`

  async function baseHeaders() {
    const token = await options.getToken?.()
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'X-Squirmy-Request': '1',
      'X-Squirmy-Client': options.client ?? 'client-core',
    }
    if (token) headers.Authorization = `Bearer ${token}`
    return { token, headers }
  }

  /** The response's contract type, or its `ApiError`. */
  function finish<T>(response: { ok: boolean; status: number; statusText: string }, text: string, route: ApiRouteKey, variant?: string): T {
    const json = parseJson(text)
    if (!response.ok) {
      if (response.status === 401) options.onUnauthorized?.()
      if (json && typeof json === 'object' && 'error' in json) {
        const err = (json as { error?: unknown }).error
        if (err && typeof err === 'object') {
          const { code, message, details } = err as { code?: unknown; message?: unknown; details?: unknown }
          if (typeof code === 'string' && typeof message === 'string') {
            throw new ApiError(response.status, code, message, details)
          }
        }
      }
      throw new ApiError(response.status, `http_${response.status}`, response.statusText || `HTTP ${response.status}`)
    }
    if (!hooks?.parseResponse) return json as T
    return hooks.parseResponse(route, json, variant) as T
  }

  async function request<T>(route: ApiRouteKey, method: string, path: string, { query, body, signal, variant }: RequestOptions = {}): Promise<T> {
    const doFetch = options.fetch ?? (globalThis as unknown as { fetch: FetchLike }).fetch
    const { token, headers } = await baseHeaders()
    if (body !== undefined) headers['Content-Type'] = 'application/json'

    let response: Awaited<ReturnType<FetchLike>>
    let text: string
    try {
      response = await doFetch(`${base}${path}${queryString(query)}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: token ? 'omit' : 'include',
        signal,
      })
      text = await response.text()
    } catch (error) {
      throw new ApiError(0, 'network_error', error instanceof Error ? error.message : 'Network request failed')
    }
    return finish<T>(response, text, route, variant)
  }

  /**
   * Posts files as `multipart/form-data` through `XMLHttpRequest`, which reports progress.
   * Each file part follows its `relativePath` field when it has one.
   */
  async function upload<T>(route: ApiRouteKey, path: string, files: readonly UploadFile[], { onProgress, signal }: UploadOptions = {}): Promise<T> {
    const platform = globalThis as unknown as { XMLHttpRequest?: new () => XhrLike; FormData?: new () => FormDataLike }
    const Xhr = platform.XMLHttpRequest
    const Form = platform.FormData
    const makeXhr = options.xhr ?? (Xhr ? () => new Xhr() : undefined)
    const makeForm = options.formData ?? (Form ? () => new Form() : undefined)
    if (!makeXhr || !makeForm) throw new ApiError(0, 'upload_unavailable', 'This platform cannot upload files')
    const form = makeForm()
    for (const file of files) {
      if (file.relativePath) form.append('relativePath', file.relativePath)
      form.append('file', file.data, file.name)
    }
    const { token, headers } = await baseHeaders()
    if (signal?.aborted) throw new ApiError(0, 'aborted', 'The upload was cancelled')
    const xhr = makeXhr()
    const response = new Promise<{ ok: boolean; status: number; statusText: string; text: string }>((resolve, reject) => {
      xhr.onload = () => resolve({ ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status, statusText: xhr.statusText, text: xhr.responseText })
      xhr.onerror = () => reject(new ApiError(0, 'network_error', 'Network request failed'))
      xhr.onabort = () => reject(new ApiError(0, 'aborted', 'The upload was cancelled'))
    })
    xhr.open('POST', `${base}${path}`)
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value)
    xhr.withCredentials = !token
    if (onProgress) xhr.upload.onprogress = (event) => onProgress({ loaded: event.loaded, total: event.lengthComputable ? event.total : null })
    signal?.addEventListener('abort', () => xhr.abort())
    xhr.send(form)
    const answer = await response
    return finish<T>(answer, answer.text, route)
  }

  const get = <T>(route: ApiRouteKey, path: string, query?: Query, callOptions: CallOptions = {}, variant?: string) =>
    request<T>(route, 'GET', path, { query, variant, ...callOptions })
  const send = <T>(route: ApiRouteKey, method: string, path: string, body?: unknown) =>
    request<T>(route, method, path, { body })
  const search = (query: SearchParams, callOptions?: CallOptions) =>
    get<SearchResponse>('search.find', '/search', query, callOptions)
  const prepareInput = <T>(route: SyncInputRouteKey, value: T): T =>
    hooks?.parseInput ? hooks.parseInput(route, value) as T : value
  const id = encodeURIComponent

  return {
    auth: {
      setupStatus: () => get<SetupStatus>('auth.setupStatus', '/setup/status'),
      setup: (body: SetupRequest) => send<AuthResponse>('auth.setup', 'POST', '/setup', body),
      startTvPairing: (body: Input<typeof StartTvPairing>, callOptions?: CallOptions) =>
        request<TvPairing>('auth.startTvPairing', 'POST', '/auth/tv-pairing/start', { body, signal: callOptions?.signal }),
      pollTvPairing: (body: Input<typeof PollTvPairing>, callOptions?: CallOptions) =>
        request<TvPairingPoll>('auth.pollTvPairing', 'POST', '/auth/tv-pairing/poll', { body, signal: callOptions?.signal }),
      lookupTvPairing: (body: Input<typeof LookupTvPairing>) => send<TvPairingPreview>('auth.lookupTvPairing', 'POST', '/auth/tv-pairing/lookup', body),
      approveTvPairing: (body: Input<typeof ApproveTvPairing>) => send<Ok>('auth.approveTvPairing', 'POST', '/auth/tv-pairing/approve', body),
      login: (body: LoginRequest) => send<AuthResponse>('auth.login', 'POST', '/auth/login', body),
      logout: () => send<Ok>('auth.logout', 'POST', '/auth/logout'),
      signup: (body: SignupRequest) => send<AuthResponse>('auth.signup', 'POST', '/auth/signup', body),
      changePassword: (body: ChangePasswordRequest) => send<Ok>('auth.changePassword', 'POST', '/auth/password', body),
      me: () => get<User>('auth.me', '/auth/me'),
      /** What deleting the account asks for, or why it can't be deleted now. */
      deletion: () => get<AccountDeletion>('auth.deletion', '/me/deletion'),
      deleteAccount: (body: DeleteAccountRequest) => send<Ok>('auth.deleteAccount', 'DELETE', '/me', body),
      appPasswords: () => get<AppPasswordList>('auth.appPasswords', '/auth/app-passwords'),
      /** The response is the only time `secret` is returned. */
      createAppPassword: (body: CreateAppPasswordRequest) => send<AppPassword>('auth.createAppPassword', 'POST', '/auth/app-passwords', body),
      deleteAppPassword: (passwordId: string) => send<Ok>('auth.deleteAppPassword', 'DELETE', `/auth/app-passwords/${id(passwordId)}`),
      /** The second step after `login` answered `two_factor_required`, with the challenge it gave. */
      loginTwoFactor: (body: Input<typeof TwoFactorLoginRequest>) => send<AuthResponse>('auth.loginTwoFactor', 'POST', '/auth/login/two-factor', body),
      sessions: () => get<AuthSessionList>('auth.sessions', '/auth/sessions'),
      revokeSession: (sessionId: string) => send<Ok>('auth.revokeSession', 'DELETE', `/auth/sessions/${id(sessionId)}`),
      revokeOtherSessions: () => send<Ok>('auth.revokeOtherSessions', 'POST', '/auth/sessions/revoke-others'),
      security: () => get<AccountSecurity>('auth.security', '/auth/security'),
      startTwoFactor: (body: StartTwoFactorRequest) => send<TwoFactorSetup>('auth.startTwoFactor', 'POST', '/auth/two-factor/setup', body),
      /** The response is the only time the recovery codes are returned. */
      enableTwoFactor: (body: Input<typeof EnableTwoFactorRequest>) => send<RecoveryCodes>('auth.enableTwoFactor', 'POST', '/auth/two-factor/enable', body),
      disableTwoFactor: (body: ConfirmTwoFactorRequest) => send<Ok>('auth.disableTwoFactor', 'POST', '/auth/two-factor/disable', body),
      regenerateRecoveryCodes: (body: ConfirmTwoFactorRequest) => send<RecoveryCodes>('auth.regenerateRecoveryCodes', 'POST', '/auth/two-factor/recovery-codes', body),
      /** Creation options for `navigator.credentials.create`, and the challenge to send back with its answer. */
      startPasskey: (body: StartPasskeyRequest) => send<PasskeyOptions>('auth.startPasskey', 'POST', '/auth/passkeys/options', body),
      addPasskey: (body: RegisterPasskeyRequest) => send<Passkey>('auth.addPasskey', 'POST', '/auth/passkeys', body),
      renamePasskey: (passkeyId: string, body: RenamePasskeyRequest) => send<Passkey>('auth.renamePasskey', 'PATCH', `/auth/passkeys/${id(passkeyId)}`, body),
      deletePasskey: (passkeyId: string) => send<Ok>('auth.deletePasskey', 'DELETE', `/auth/passkeys/${id(passkeyId)}`),
      /** Request options for `navigator.credentials.get`, for any passkey of this server. */
      passkeyLoginOptions: () => send<PasskeyOptions>('auth.passkeyLoginOptions', 'POST', '/auth/passkey-login/options'),
      loginWithPasskey: (body: PasskeyLoginRequest) => send<AuthResponse>('auth.loginWithPasskey', 'POST', '/auth/passkey-login', body),
      /** Where to send the browser to link the single sign-on account; it comes back to `/settings/security`. */
      linkSso: (body: LinkSsoRequest) => send<SsoLinkStart>('auth.linkSso', 'POST', '/auth/sso/link', body),
      unlinkSso: (identityId: string) => send<Ok>('auth.unlinkSso', 'DELETE', `/auth/sso/identities/${id(identityId)}`),
      /** The app's half of single sign-on: the one-time code from `/auth/sso/start`'s redirect. */
      ssoExchange: (body: SsoExchangeRequest) => send<AuthResponse>('auth.ssoExchange', 'POST', '/auth/sso/exchange', body),
    },
    admin: {
      duplicates: (query: Partial<DuplicateQuery> = {}) =>
        request<DuplicatePage>('admin.duplicates', 'GET', '/admin/library/duplicates', { query }),
      removeDuplicate: (fileId: string, body: RemoveDuplicate) =>
        request<Ok>('admin.removeDuplicate', 'DELETE', `/admin/library/duplicates/${id(fileId)}`, { body }),
      lowQuality: (query: { cursor?: string } = {}) =>
        request<QualityPage>('admin.lowQuality', 'GET', '/admin/library/quality', { query }),
      fileHealth: (query: { cursor?: string; issues?: boolean } = {}) =>
        request<HealthPage>('admin.fileHealth', 'GET', '/admin/library/file-health', { query }),
      recheckFile: (fileId: string) =>
        request<Ok>('admin.recheckFile', 'POST', `/admin/library/file-health/${id(fileId)}`),
      albumTags: (albumId: string) =>
        request<TagEditor>('admin.albumTags', 'GET', `/admin/albums/${id(albumId)}/tags`),
      tagCovers: (albumId: string) =>
        request<TagEditor['covers']>('admin.tagCovers', 'GET', `/admin/albums/${id(albumId)}/tag-covers`),
      editAlbumTags: (albumId: string, body: TagEdit) =>
        request<TagEditResult>('admin.editAlbumTags', 'PATCH', `/admin/albums/${id(albumId)}/tags`, { body }),
      users: () => get<UserList>('admin.users', '/admin/users'),
      createUser: (body: Input<typeof CreateUserRequest>) => send<User>('admin.createUser', 'POST', '/admin/users', body),
      updateUser: (userId: string, body: UpdateUserRequest) => send<User>('admin.updateUser', 'PATCH', `/admin/users/${id(userId)}`, body),
      /** Lets a `pending` account in. Denying one is `deleteUser`. */
      approveUser: (userId: string, body: Input<typeof ApproveUserRequest> = {}) => send<User>('admin.approveUser', 'POST', `/admin/users/${id(userId)}/approve`, body),
      deleteUser: (userId: string) => send<Ok>('admin.deleteUser', 'DELETE', `/admin/users/${id(userId)}`),
      userSecurity: (userId: string) => get<UserSecurity>('admin.userSecurity', `/admin/users/${id(userId)}/security`),
      revokeUserSession: (userId: string, sessionId: string) => send<Ok>('admin.revokeUserSession', 'DELETE', `/admin/users/${id(userId)}/sessions/${id(sessionId)}`),
      revokeUserSessions: (userId: string) => send<Ok>('admin.revokeUserSessions', 'DELETE', `/admin/users/${id(userId)}/sessions`),
      resetTwoFactor: (userId: string) => send<Ok>('admin.resetTwoFactor', 'DELETE', `/admin/users/${id(userId)}/two-factor`),
      testSso: () => send<SsoTestResult>('admin.testSso', 'POST', '/admin/sso/test'),
      settings: () => get<ServerSettings>('admin.settings', '/admin/settings'),
      updateSettings: (body: UpdateServerSettings) => send<ServerSettings>('admin.updateSettings', 'PATCH', '/admin/settings', body),
      jobs: () => get<JobQueueStats[]>('admin.jobs', '/admin/jobs'),
      directories: (query: DirectoryQuery = {}) => get<DirectoryListing>('admin.directories', '/admin/fs', query),
      /** How much the provider cache holds against its limit. */
      acquisitionUsage: () => get<AcquisitionUsage>('admin.acquisitionUsage', '/admin/acquisition/usage'),
      /** Reachable connection URLs, QR codes, Bonjour and relay state. */
      connect: () => get<ConnectInfo>('admin.connect', '/admin/connect'),
      hostStatus: () => get<HostStatus>('admin.hostStatus', '/admin/host/status'),
      hostConfig: () => get<HostConfig>('admin.hostConfig', '/admin/host/config'),
      updateHostConfig: (body: UpdateHostConfigRequest) => send<HostConfig>('admin.updateHostConfig', 'PATCH', '/admin/host/config', body),
      restartHost: () => send<Ok>('admin.restartHost', 'POST', '/admin/host/restart'),
      hostRelayRegister: (body: HostRelayRegisterRequest) => send<HostRelayRegisterResponse>('admin.hostRelayRegister', 'POST', '/admin/host/relay/register', body),
      hostRelayToggle: (body: HostRelayToggleRequest) => send<HostStatus>('admin.hostRelayToggle', 'POST', '/admin/host/relay/toggle', body),
      hostRelayReconnect: () => send<Ok>('admin.hostRelayReconnect', 'POST', '/admin/host/relay/reconnect'),
      hostRelayRotateKey: () => send<HostStatus>('admin.hostRelayRotateKey', 'POST', '/admin/host/relay/rotate-key'),
      hostBackups: () => get<HostBackupList>('admin.hostBackups', '/admin/host/backups'),
      hostCreateBackup: () => send<HostBackupEntry>('admin.hostCreateBackup', 'POST', '/admin/host/backups'),
      hostDeleteBackup: (name: string) => send<Ok>('admin.hostDeleteBackup', 'DELETE', `/admin/host/backups/${id(name)}`),
      hostRestoreBackup: (file: UploadFile | BlobLike, uploadOptions?: UploadOptions) =>
        upload<Ok>('admin.hostRestoreBackup', '/admin/host/restore', [toUploadFile(file, 'backup.tar.gz')], uploadOptions),
      hostCheckUpdates: () => send<HostUpdateCheckResult>('admin.hostCheckUpdates', 'POST', '/admin/host/updates/check'),
      hostInstallUpdate: (body: HostUpdateInstallRequest = {}) => send<Ok>('admin.hostInstallUpdate', 'POST', '/admin/host/updates/install', body),
      hostLogs: (query: Partial<HostLogsQuery> = {}) => get<HostLogList>('admin.hostLogs', '/admin/host/logs', query),
      hostPickFolder: (body: HostPickFolderRequest = {}) => send<HostPickFolderResponse>('admin.hostPickFolder', 'POST', '/admin/host/pick-folder', body),
      hostOpenFolder: (body: HostOpenFolderRequest) => send<Ok>('admin.hostOpenFolder', 'POST', '/admin/host/open-folder', body),
    },
    sync: {
      snapshot: (query: SyncSnapshotQuery = {}, callOptions?: CallOptions) =>
        get<SyncSnapshotPage>('sync.snapshot', '/sync/snapshot', prepareInput('sync.snapshot', query), callOptions),
      changes: (query: SyncChangesQuery, callOptions?: CallOptions) =>
        get<SyncChanges>('sync.changes', '/sync/changes', prepareInput('sync.changes', query), callOptions),
      tracks: (body: SyncTracksRequest) =>
        send<SyncTracks>('sync.tracks', 'POST', '/sync/tracks', prepareInput('sync.tracks', body)),
      rows: (body: Input<typeof SyncRowsRequest>) =>
        send<SyncRows>('sync.rows', 'POST', '/sync/rows', prepareInput('sync.rows', body)),
    },
    library: {
      roots: () => get<LibraryRootList>('library.roots', '/admin/library/roots'),
      createRoot: (body: Input<typeof CreateLibraryRootRequest>) => send<LibraryRoot>('library.createRoot', 'POST', '/admin/library/roots', body),
      updateRoot: (rootId: string, body: UpdateLibraryRootRequest) => send<LibraryRoot>('library.updateRoot', 'PATCH', `/admin/library/roots/${id(rootId)}`, body),
      deleteRoot: (rootId: string) => send<Ok>('library.deleteRoot', 'DELETE', `/admin/library/roots/${id(rootId)}`),
      scanRoot: (rootId: string) => send<ScanRootResponse>('library.scanRoot', 'POST', `/admin/library/roots/${id(rootId)}/scan`),
      stats: () => get<LibraryStats>('library.stats', '/admin/library/stats'),
    },
    matching: {
      reviews: (query: Partial<MatchReviewQuery> = {}) => get<MatchReviewList>('matching.reviews', '/admin/reviews', query),
      review: (reviewId: string) => get<MatchReviewDetail>('matching.review', `/admin/reviews/${id(reviewId)}`),
      resolveReview: (reviewId: string, body: ResolveReviewRequest) => send<MatchActionResult>('matching.resolveReview', 'POST', `/admin/reviews/${id(reviewId)}/resolve`, body),
      /** Searches MusicBrainz, so it can take several seconds at the public rate limit. */
      candidates: (albumId: string, query: MatchCandidatesQuery = {}) => get<MatchCandidateList>('matching.candidates', `/admin/albums/${id(albumId)}/candidates`, query),
      /** With a release, applies it and locks the files; without one, queues automatic matching again. */
      rematch: (albumId: string, body: RematchAlbumRequest = {}) => send<MatchActionResult>('matching.rematch', 'POST', `/admin/albums/${id(albumId)}/rematch`, body),
      unmatch: (albumId: string) => send<MatchActionResult>('matching.unmatch', 'POST', `/admin/albums/${id(albumId)}/unmatch`),
    },
    organize: {
      /** The default path template and the tokens a template may use. */
      template: () => get<OrganizeTemplateInfo>('organize.template', '/admin/organize/template'),
      preview: (body: Input<typeof OrganizePreviewRequest>) => send<OrganizeBatch>('organize.preview', 'POST', '/admin/organize/preview', body),
      batches: (query: Partial<OrganizeBatchListQuery> = {}) => get<OrganizeBatchList>('organize.batches', '/admin/organize/batches', query),
      batch: (batchId: string) => get<OrganizeBatch>('organize.batch', `/admin/organize/batches/${id(batchId)}`),
      /** Starts a job; follow it with `batch`. */
      apply: (batchId: string) => send<OrganizeBatchAccepted>('organize.apply', 'POST', `/admin/organize/batches/${id(batchId)}/apply`),
      /** Moves files back. Tags the batch wrote stay written. */
      revert: (batchId: string) => send<OrganizeBatchAccepted>('organize.revert', 'POST', `/admin/organize/batches/${id(batchId)}/revert`),
    },
    catalogIndex: {
      status: () => get<CatalogIndexStatus>('catalogIndex.status', '/admin/catalog-index'),
      startImport: (body: Input<typeof StartCatalogIndexImport> = {}) => send<Ok>('catalogIndex.startImport', 'POST', '/admin/catalog-index/import', body),
      /** Stops the running import; the index in use stays. */
      cancelImport: () => send<Ok>('catalogIndex.cancelImport', 'DELETE', '/admin/catalog-index/import'),
      /** Cancels a running import and empties the index. */
      remove: () => send<Ok>('catalogIndex.remove', 'DELETE', '/admin/catalog-index'),
    },
    catalog: {
      /** The Library's All: albums, artists, playlists and Liked Songs in one list, recently played first by default. */
      items: (query: Partial<LibraryItemsQuery> = {}) => get<LibraryItemPage>('catalog.items', '/library/items', query),
      albums: (query: Partial<LibraryQuery> = {}) => get<AlbumPage>('catalog.albums', '/library/albums', query),
      artists: (query: Partial<LibraryQuery> = {}) => get<ArtistPage>('catalog.artists', '/library/artists', query),
      tracks: (query: Partial<LibraryQuery> = {}) => get<TrackPage>('catalog.tracks', '/library/tracks', query),
      genres: (query: Partial<PageQuery> = {}) => get<GenrePage>('catalog.genres', '/library/genres', query),
      /** Albums of a genre picked for the user, none in their library: a genre page's Recommended. */
      genreRecommendations: (query: GenreRecommendationsQuery) => get<GenreRecommendations>('catalog.genreRecommendations', '/genres/recommended', query),
      /** The server's albums (its collection), whatever is in the user's library: Home's See all. */
      collectionAlbums: (query: Partial<LibraryQuery> = {}) => get<AlbumPage>('catalog.collectionAlbums', '/collection/albums', query),
      /** The artists of the server's albums, by name. */
      collectionArtists: (query: Partial<LibraryQuery> = {}) => get<ArtistPage>('catalog.collectionArtists', '/collection/artists', query),
      /** The server's songs. */
      collectionTracks: (query: Partial<LibraryQuery> = {}) => get<TrackPage>('catalog.collectionTracks', '/collection/tracks', query),
      /** Home's rails, ordered for the time of day in the device's time zone. */
      home: (query: HomeQuery = {}) => get<HomeResponse>('catalog.home', '/home', query),
      /** With `wait`, a pending page (`detailPending`) answers when it has more (`DetailQuery`). */
      artist: (artistId: string, query: DetailQuery = {}, callOptions?: CallOptions) => get<ArtistDetail>('catalog.artist', `/artists/${id(artistId)}`, query, callOptions),
      artistSongs: (artistId: string, kind: ArtistSongsQuery['kind']) => get<MixDetail>('catalog.artistSongs', `/artists/${id(artistId)}/songs`, { kind }),
      /** One section of an artist page, paged ("See all"). */
      artistReleases: (artistId: string, query: Partial<ArtistReleasesQuery> & Pick<ArtistReleasesQuery, 'section'>) => get<AlbumPage>('catalog.artistReleases', `/artists/${id(artistId)}/releases`, query),
      /** With `wait`, a pending page (`detailPending`) answers when it has more (`DetailQuery`). */
      album: (albumId: string, query: DetailQuery = {}, callOptions?: CallOptions) => get<AlbumDetail>('catalog.album', `/albums/${id(albumId)}`, query, callOptions),
      track: (trackId: string, query: TrackQuery = {}, callOptions?: CallOptions) => get<TrackSummary>('catalog.track', `/tracks/${id(trackId)}`, query, callOptions),
      lyrics: (trackId: string, query: DetailQuery = {}, callOptions?: CallOptions) => get<Lyrics>('catalog.lyrics', `/tracks/${id(trackId)}/lyrics`, query, callOptions),
      /** Tempo, key, energy and per-file timing (for transitions); see `TrackSonic`. */
      sonic: (trackId: string) => get<TrackSonic>('catalog.sonic', `/tracks/${id(trackId)}/sonic`),
      trackSummaries: (body: TrackSummariesRequest) => send<TrackSummariesResponse>('catalog.trackSummaries', 'POST', '/tracks/summaries', body),
      /** Every version of a song the server holds, with the user's picks: Track info's list. */
      trackVersions: (trackId: string, query: TrackVersionsQuery = {}) => get<TrackVersions>('catalog.trackVersions', `/tracks/${id(trackId)}/versions`, query),
      /** Makes a version or format tier the one that plays by default for an album or a song, for this user everywhere. */
      pickVersion: (type: VersionPickType, entityId: string, pick: string | VersionPickRequest) =>
        send<Ok>('catalog.pickVersion', 'PUT', `/me/versions/${type}/${id(entityId)}`, (typeof pick === 'string' ? { versionId: pick } : pick) satisfies VersionPickRequest),
      /** Back to Automatic: the album's own edition, each song from its best copy. */
      clearVersion: (type: VersionPickType, entityId: string) => send<Ok>('catalog.clearVersion', 'DELETE', `/me/versions/${type}/${id(entityId)}`),
    },
    streaming: {
      playback: (trackId: string, query: Partial<PlaybackQuery> = {}) =>
        get<PlaybackDescriptor>('streaming.playback', `/tracks/${id(trackId)}/playback`, query),
    },
    userdata: {
      settings: () => get<UserSettings>('userdata.settings', '/me/settings'),
      activity: () => get<ActivityResponse>('userdata.activity', '/me/activity'),
      updateSettings: (body: UpdateUserSettings) => send<UserSettings>('userdata.updateSettings', 'PATCH', '/me/settings', body),
      createEqualizerProfile: (body: EqualizerProfileInput) => send<UserSettings>('userdata.createEqualizerProfile', 'POST', '/me/equalizer-profiles', body),
      updateEqualizerProfile: (profileId: string, body: EqualizerProfileInput) => send<UserSettings>('userdata.updateEqualizerProfile', 'PUT', `/me/equalizer-profiles/${id(profileId)}`, body),
      deleteEqualizerProfile: (profileId: string) => send<UserSettings>('userdata.deleteEqualizerProfile', 'DELETE', `/me/equalizer-profiles/${id(profileId)}`),
      /**
       * The heart: saves to your library (the only way in). For a requester the server also
       * fetches what an album or track is missing.
       */
      like: (type: LikeEntityType, entityId: string, query: LikeQuery = {}) =>
        request<Ok>('userdata.like', 'PUT', `/me/likes/${type}/${id(entityId)}`, { query }),
      /**
       * Removes the save only: files and playlists stay. Answers when the save was made; Undo
       * passes it back to `like` so the item returns to its place.
       */
      unlike: (type: LikeEntityType, entityId: string) => send<UnlikeResponse>('userdata.unlike', 'DELETE', `/me/likes/${type}/${id(entityId)}`),
      /** The user's 1 to 5 stars for a track, album or artist; 0 removes them. */
      rate: (type: RatingEntityType, entityId: string, rating: number) => send<Ok>('userdata.rate', 'PUT', `/me/ratings/${type}/${id(entityId)}`, { rating } satisfies RatingRequest),
      likes: <T extends LikeEntityType>(type: T, query: Partial<PageQuery> = {}, callOptions?: CallOptions) =>
        get<Page<LikedItems[T]>>('userdata.likes', `/me/likes/${type}`, query, callOptions, type),
      /** Pins an item to the top of the Library's All, on every device; Liked Songs by `LIKED_SONGS_ID`. */
      pin: (kind: LibraryPinKind, entityId: string) => send<Ok>('userdata.pin', 'PUT', `/me/pins/${kind}/${id(entityId)}`),
      unpin: (kind: LibraryPinKind, entityId: string) => send<Ok>('userdata.unpin', 'DELETE', `/me/pins/${kind}/${id(entityId)}`),
      playlists: (query: Partial<PageQuery> = {}, callOptions?: CallOptions) => get<PlaylistPage>('userdata.playlists', '/playlists', query, callOptions),
      createPlaylist: (body: CreatePlaylistRequest) => send<PlaylistSummary>('userdata.createPlaylist', 'POST', '/playlists', body),
      playlist: (playlistId: string, callOptions?: CallOptions) => get<PlaylistDetail>('userdata.playlist', `/playlists/${id(playlistId)}`, undefined, callOptions),
      updatePlaylist: (playlistId: string, body: UpdatePlaylistRequest) => send<PlaylistSummary>('userdata.updatePlaylist', 'PATCH', `/playlists/${id(playlistId)}`, body),
      deletePlaylist: (playlistId: string) => send<Ok>('userdata.deletePlaylist', 'DELETE', `/playlists/${id(playlistId)}`),
      addPlaylistItems: (playlistId: string, body: AddPlaylistItemsRequest) =>
        send<AddPlaylistItemsResult>('userdata.addPlaylistItems', 'POST', `/playlists/${id(playlistId)}/items`, body),
      movePlaylistItem: (playlistId: string, body: MovePlaylistItemRequest) =>
        send<PlaylistDetail>('userdata.movePlaylistItem', 'POST', `/playlists/${id(playlistId)}/items/move`, body),
      removePlaylistItem: (playlistId: string, itemId: string) =>
        send<PlaylistDetail>('userdata.removePlaylistItem', 'DELETE', `/playlists/${id(playlistId)}/items/${id(itemId)}`),
      /** Removes several songs in one change. Those gone already are left out. */
      removePlaylistItems: (playlistId: string, itemIds: string[]) =>
        send<PlaylistDetail>('userdata.removePlaylistItems', 'POST', `/playlists/${id(playlistId)}/items/remove`, { itemIds } satisfies PlaylistItemIdsRequest),
      /** Undo: puts back songs this user just removed, where they were. */
      restorePlaylistItems: (playlistId: string, itemIds: string[]) =>
        send<PlaylistDetail>('userdata.restorePlaylistItems', 'POST', `/playlists/${id(playlistId)}/items/restore`, { itemIds } satisfies PlaylistItemIdsRequest),
      playlistFolders: () => get<PlaylistFolder[]>('userdata.playlistFolders', '/playlists/folders'),
      createPlaylistFolder: (body: PlaylistFolderRequest) => send<PlaylistFolder>('userdata.createPlaylistFolder', 'POST', '/playlists/folders', body),
      deletePlaylistFolder: (folderId: string) => send<Ok>('userdata.deletePlaylistFolder', 'DELETE', `/playlists/folders/${id(folderId)}`),
      playlistCollaborators: (playlistId: string) => get<PlaylistCollaborator[]>('userdata.playlistCollaborators', `/playlists/${id(playlistId)}/collaborators`),
      playlistPeople: (playlistId: string, q: string, callOptions?: CallOptions) => get<PlaylistPerson[]>('userdata.playlistPeople', `/playlists/${id(playlistId)}/people`, { q }, callOptions),
      setPlaylistCollaborator: (playlistId: string, userId: string, role: PlaylistCollaboratorRole) =>
        send<Ok>('userdata.setPlaylistCollaborator', 'PUT', `/playlists/${id(playlistId)}/collaborators/${id(userId)}`, { role }),
      removePlaylistCollaborator: (playlistId: string, userId: string) =>
        send<Ok>('userdata.removePlaylistCollaborator', 'DELETE', `/playlists/${id(playlistId)}/collaborators/${id(userId)}`),
      uploadPlaylistCover: (playlistId: string, file: UploadFile) => upload<PlaylistSummary>('userdata.uploadPlaylistCover', `/playlists/${id(playlistId)}/cover`, [file]),
      resetPlaylistCover: (playlistId: string) => send<PlaylistSummary>('userdata.resetPlaylistCover', 'DELETE', `/playlists/${id(playlistId)}/cover`),
      importPlaylist: (file: UploadFile) => upload<PlaylistImportResult>('userdata.importPlaylist', '/playlists/import', [file]),
      dedupePlaylist: (playlistId: string, editions: boolean) => send<PlaylistDedupeResult>('userdata.dedupePlaylist', 'POST', `/playlists/${id(playlistId)}/items/dedupe`, { editions }),
      history: (query: Partial<PageQuery> = {}) => get<HistoryPage>('userdata.history', '/me/history', query),
      historyImports: () => get<HistoryImports>('userdata.historyImports', '/me/history/imports'),
      importHistory: (source: HistoryImportSource, file: UploadFile, uploadOptions: UploadOptions = {}) =>
        upload<HistoryImport>('userdata.importHistory', `/me/history/imports?source=${id(source)}`, [file], uploadOptions),
      wants: (query: Partial<PageQuery> = {}) => get<WantPage>('userdata.wants', '/me/wants', query),
      want: (type: WantEntityType, entityId: string) => send<Ok>('userdata.want', 'PUT', `/me/wants/${type}/${id(entityId)}`),
      unwant: (type: WantEntityType, entityId: string) => send<Ok>('userdata.unwant', 'DELETE', `/me/wants/${type}/${id(entityId)}`),
      cachePins: () => get<CachePinsResponse>('userdata.cachePins', '/me/cache-pins'),
      pinCache: (type: CachePinEntityType, entityId: string) => send<Ok>('userdata.pinCache', 'PUT', `/me/cache-pins/${type}/${id(entityId)}`),
      unpinCache: (type: CachePinEntityType, entityId: string) => send<Ok>('userdata.unpinCache', 'DELETE', `/me/cache-pins/${type}/${id(entityId)}`),
      blockedArtists: (query: Partial<PageQuery> = {}) => get<ArtistPage>('userdata.blockedArtists', '/me/blocked-artists', query),
      blockArtist: (artistId: string) => send<Ok>('userdata.blockArtist', 'PUT', `/me/blocked-artists/${id(artistId)}`),
      unblockArtist: (artistId: string) => send<Ok>('userdata.unblockArtist', 'DELETE', `/me/blocked-artists/${id(artistId)}`),
      blockTrack: (trackId: string) => send<Ok>('userdata.blockTrack', 'PUT', `/me/blocked-tracks/${id(trackId)}`),
      unblockTrack: (trackId: string) => send<Ok>('userdata.unblockTrack', 'DELETE', `/me/blocked-tracks/${id(trackId)}`),
    },
    sessions: {
      session: () => get<SessionSnapshot>('sessions.session', '/me/session'),
      controlPlayback: (body: PlaybackControl) => send<SessionSnapshot>('sessions.controlPlayback', 'POST', '/me/session/command', body),
      devices: () => get<Page<DeviceInfo>>('sessions.devices', '/me/devices'),
      jamLink: () => get<JamLink>('sessions.jamLink', '/me/jam/link'),
    },
    search: {
      find: search,
      library: async (query: Omit<SearchParams, 'catalog'>, callOptions?: CallOptions) => (await search({ ...query, catalog: false }, callOptions)).library,
    },
    integrations: {
      personalWebhooks: () => get<Webhook[]>('integrations.personalWebhooks', '/me/webhooks'),
      createPersonalWebhook: (body: CreateWebhook) => send<Webhook>('integrations.createPersonalWebhook', 'POST', '/me/webhooks', body),
      deletePersonalWebhook: (webhookId: string) => send<Ok>('integrations.deletePersonalWebhook', 'DELETE', `/me/webhooks/${id(webhookId)}`),
      testPersonalWebhook: (webhookId: string) => send<Ok>('integrations.testPersonalWebhook', 'POST', `/me/webhooks/${id(webhookId)}/test`),
      webhooks: () => get<Webhook[]>('integrations.webhooks', '/admin/webhooks'),
      createWebhook: (body: CreateWebhook) => send<Webhook>('integrations.createWebhook', 'POST', '/admin/webhooks', body),
      deleteWebhook: (webhookId: string) => send<Ok>('integrations.deleteWebhook', 'DELETE', `/admin/webhooks/${id(webhookId)}`),
      testWebhook: (webhookId: string) => send<Ok>('integrations.testWebhook', 'POST', `/admin/webhooks/${id(webhookId)}/test`),
      deliveries: () => get<WebhookDelivery[]>('integrations.deliveries', '/admin/webhook-deliveries'),
      config: () => get<IntegrationConfig>('integrations.config', '/admin/integrations'),
      saveConfig: (body: UpdateIntegrationConfig) => send<IntegrationConfig>('integrations.saveConfig', 'PUT', '/admin/integrations', body),
    },
    scrobble: {
      status: () => get<ScrobblingStatus>('scrobble.status', '/me/scrobbling'),
      connectListenBrainz: (body: ConnectListenBrainzRequest) => send<ScrobblingStatus>('scrobble.connectListenBrainz', 'PUT', '/me/scrobbling/listenbrainz', body),
      disconnectListenBrainz: () => send<ScrobblingStatus>('scrobble.disconnectListenBrainz', 'DELETE', '/me/scrobbling/listenbrainz'),
      /**
       * Open the returned `url` in a browser; the server finishes the connection and redirects to
       * `/settings`, or to `returnTo` (an app address, see `lastFmReturnSchemes`).
       */
      startLastFm: (body: LastFmConnectRequest = {}) => send<LastFmConnectStart>('scrobble.startLastFm', 'POST', '/me/scrobbling/lastfm/start', body),
      disconnectLastFm: () => send<ScrobblingStatus>('scrobble.disconnectLastFm', 'DELETE', '/me/scrobbling/lastfm'),
    },
    radio: {
      /** The user's custom mixes, newest first. */
      mixes: () => get<MixPage>('radio.mixes', '/mixes'),
      /** Categorized daily and lazy preset mixes available for discovery. */
      discoverMixes: (query: Partial<MixDiscoverQuery> = {}) => get<MixDiscoverResponse>('radio.discoverMixes', '/mixes/discover', query),
      /** Opens a lazy preset mix by slug (`mood:chill`, `genre:indie-folk`, etc.), generating it for today if needed. */
      presetMix: (slug: string, callOptions?: CallOptions) => get<MixDetail>('radio.presetMix', `/mixes/preset/${encodeURIComponent(slug)}`, undefined, callOptions),
      /** Creates a custom mix and runs its initial generation. */
      createMix: (body: CreateCustomMixRequest) => send<MixDetail>('radio.createMix', 'POST', '/mixes', body),
      /** Dry-runs a custom mix recipe and returns sample tracks and totals. */
      previewMix: (body: CustomMixConfig, callOptions?: CallOptions) => request<MixPreview>('radio.previewMix', 'POST', '/mixes/preview', { body, signal: callOptions?.signal }),
      /** A mix made for the user: Home's Made for you, Home's live song mixes, Similar songs, or a custom mix. */
      mix: (mixId: string, callOptions?: CallOptions) => get<MixDetail>('radio.mix', `/mixes/${id(mixId)}`, undefined, callOptions),
      /** Updates a custom mix's name, recipe or schedule. */
      updateMix: (mixId: string, body: UpdateCustomMixRequest) => send<MixDetail>('radio.updateMix', 'PATCH', `/mixes/${id(mixId)}`, body),
      /** Deletes a custom mix. */
      deleteMix: (mixId: string) => send<Ok>('radio.deleteMix', 'DELETE', `/mixes/${id(mixId)}`),
      /** Rebuilds a custom mix immediately with fresh picks. */
      refreshMix: (mixId: string) => send<MixDetail>('radio.refreshMix', 'POST', `/mixes/${id(mixId)}/refresh`),
      /** Saves a mix's current songs as a static playlist. */
      snapshotMix: (mixId: string, body: MixSnapshotRequest = {}) => send<PlaylistSummary>('radio.snapshotMix', 'POST', `/mixes/${id(mixId)}/snapshot`, body),
      /** Past runs archived for a custom mix. */
      mixRuns: (mixId: string) => get<CustomMixRunList>('radio.mixRuns', `/mixes/${id(mixId)}/runs`),
      /** Restores an archived run of a custom mix. */
      restoreMixRun: (mixId: string, runId: string) => send<MixDetail>('radio.restoreMixRun', 'POST', `/mixes/${id(mixId)}/runs/${id(runId)}/restore`),
      /** A song's Similar songs mix: the song and songs like it, made at most once a day. */
      trackMix: (trackId: string) => get<MixDetail>('radio.trackMix', `/mixes/track/${id(trackId)}`),
      /** An album's Similar songs mix: its best-known song and songs like the album, made at most once a day. */
      albumMix: (albumId: string) => get<MixDetail>('radio.albumMix', `/mixes/album/${id(albumId)}`),
      /** An artist's Similar songs mix: their best-known song and songs like them, made at most once a day. */
      artistMix: (artistId: string, callOptions?: CallOptions) => get<MixDetail>('radio.artistMix', `/mixes/artist/${id(artistId)}`, undefined, callOptions),
    },
    imports: {
      /** Your own imports, or every import for an admin, newest first. */
      list: (query: Partial<ImportListQuery> = {}) => get<ImportList>('imports.list', '/imports', query),
      /** Whether uploads can be filed (and why not), and their size limits. */
      options: () => get<ImportOptions>('imports.options', '/imports/options'),
      create: (body: CreateImportRequest = {}) => send<Import>('imports.create', 'POST', '/imports', body),
      get: (importId: string) => get<Import>('imports.get', `/imports/${id(importId)}`),
      /** The albums an import's files belong to, and whether each was filed. */
      albums: (importId: string) => get<ImportAlbumList>('imports.albums', `/imports/${id(importId)}/albums`),
      /**
       * Uploads files into an import that is receiving; several calls may add to one. A file
       * over the limits fails the request with 413, and the files before it are kept.
       */
      addFiles: (importId: string, files: readonly UploadFile[], uploadOptions?: UploadOptions) =>
        upload<ImportFilesResponse>('imports.addFiles', `/imports/${id(importId)}/files`, files, uploadOptions),
      /** Starts processing; follow it with `get` or `import.updated` events. */
      commit: (importId: string) => send<Import>('imports.commit', 'POST', `/imports/${id(importId)}/commit`),
      /** Cancels an import that is still receiving. */
      cancel: (importId: string) => send<Import>('imports.cancel', 'DELETE', `/imports/${id(importId)}`),
    },
    uploads: {
      /** The music you uploaded, by album, newest first. */
      list: (query: Partial<PageQuery> = {}) => get<UploadAlbumPage>('uploads.list', '/me/uploads', query),
      /** Your uploaded files on one album, in track order. */
      album: (albumId: string) => get<UploadFileList>('uploads.album', `/me/uploads/albums/${id(albumId)}`),
      /** Deletes your uploaded files on the album from the server, for everyone. Cannot be undone. */
      deleteAlbum: (albumId: string) => send<DeleteUploadsResponse>('uploads.deleteAlbum', 'DELETE', `/me/uploads/albums/${id(albumId)}`),
      /** Deletes one of your uploaded files from the server, for everyone. Cannot be undone. */
      deleteFile: (fileId: string) => send<DeleteUploadsResponse>('uploads.deleteFile', 'DELETE', `/me/uploads/files/${id(fileId)}`),
      /** Admins: everyone's uploads, or one uploader's (a user id, or `inbox`). */
      adminList: (query: Partial<AdminUploadsQuery> = {}) => get<UploadAlbumPage>('uploads.adminList', '/admin/uploads', query),
      adminAlbum: (albumId: string, query: AdminUploadAlbumQuery = {}) => get<UploadFileList>('uploads.adminAlbum', `/admin/uploads/albums/${id(albumId)}`, query),
      /** Admins: deletes the album's uploaded files (of one uploader, when given) from the server. */
      adminDeleteAlbum: (albumId: string, query: AdminUploadAlbumQuery = {}) =>
        request<DeleteUploadsResponse>('uploads.adminDeleteAlbum', 'DELETE', `/admin/uploads/albums/${id(albumId)}`, { query }),
      adminDeleteFile: (fileId: string) => send<DeleteUploadsResponse>('uploads.adminDeleteFile', 'DELETE', `/admin/uploads/files/${id(fileId)}`),
    },
    share: {
      /** Your share links, newest first, expired ones included until they are cleaned up. */
      list: (query: Partial<PageQuery> = {}) => get<ShareLinkPage>('share.list', '/me/shares', query),
      /** The answer's `url` (`/s/<token>`) is the only time the link is returned. */
      create: (body: Input<typeof CreateShareRequest>) => send<ShareLink>('share.create', 'POST', '/me/shares', body),
      revoke: (shareId: string) => send<Ok>('share.revoke', 'DELETE', `/me/shares/${id(shareId)}`),
      /** Admins: everyone's links. */
      adminList: (query: Partial<PageQuery> = {}) => get<ShareLinkPage>('share.adminList', '/admin/shares', query),
      adminRevoke: (shareId: string) => send<Ok>('share.adminRevoke', 'DELETE', `/admin/shares/${id(shareId)}`),
      /** The public page of a link, without a session. 404 `share_not_found` for any link that does not work. */
      page: (token: string) => get<PublicShare>('share.page', `/share/${id(token)}`),
      /** A short-lived URL for one song of a shared item; resolve it with `streamUrl`. */
      trackPlayback: (token: string, trackId: string, query: ShareTrackQuery = {}) =>
        get<ShareTrackPlayback>('share.trackPlayback', `/share/${id(token)}/tracks/${id(trackId)}/playback`, query),
    },
    acquisition: {
      providers: () => get<AcquisitionProviderList>('acquisition.providers', '/admin/acquisition/providers'),
      /** The adapters the desktop app can run for this server. Empty when it is not run by the desktop app. */
      catalog: () => get<AcquisitionCatalog>('acquisition.catalog', '/admin/acquisition/catalog'),
      /**
       * A custom provider (`baseUrl` and `secret`: its `capabilities` are called straight away,
       * and the secret is never returned) or a managed one (`adapterId` and `settings`). Settings
       * the provider rejects fail with 422 `provider_settings_rejected`; `providerSettingErrors`
       * reads the per-field messages.
       */
      createProvider: (body: Input<typeof CreateAcquisitionProviderRequest>) => send<AcquisitionProvider>('acquisition.createProvider', 'POST', '/admin/acquisition/providers', body),
      updateProvider: (providerId: string, body: UpdateAcquisitionProviderRequest) =>
        send<AcquisitionProvider>('acquisition.updateProvider', 'PATCH', `/admin/acquisition/providers/${id(providerId)}`, body),
      deleteProvider: (providerId: string) => send<Ok>('acquisition.deleteProvider', 'DELETE', `/admin/acquisition/providers/${id(providerId)}`),
      /** Restarts a managed provider's process and gives it its settings again. */
      restartProvider: (providerId: string) => send<AcquisitionProvider>('acquisition.restartProvider', 'POST', `/admin/acquisition/providers/${id(providerId)}/restart`),
      /** Calls `capabilities` again and records the answer or the error. */
      testProvider: (providerId: string) => send<AcquisitionProvider>('acquisition.testProvider', 'POST', `/admin/acquisition/providers/${id(providerId)}/test`),
      /** "Retry unavailable tracks": the provider's misses stop counting, so its tracks are asked for again. */
      clearProviderMisses: (providerId: string) =>
        send<ClearProviderMissesResponse>('acquisition.clearProviderMisses', 'POST', `/admin/acquisition/providers/${id(providerId)}/clear-misses`),
      /**
       * "Sync now" for a provider whose holdings are part of the collection: its whole listing
       * is read again. Answers at once with `collection.state` `syncing`; 409
       * `provider_not_in_collection` when the option is off.
       */
      syncProviderHoldings: (providerId: string) => send<AcquisitionProvider>('acquisition.syncProviderHoldings', 'POST', `/admin/acquisition/providers/${id(providerId)}/sync-holdings`),
      policy: () => get<AcquisitionPolicy>('acquisition.policy', '/admin/acquisition/policy'),
      updatePolicy: (body: UpdateAcquisitionPolicy) => send<AcquisitionPolicy>('acquisition.updatePolicy', 'PATCH', '/admin/acquisition/policy', body),
      /** Deletes cached provider deliveries by scope so they free space or re-fetch under the current policy. */
      clearCache: (body: Input<typeof ClearAcquisitionCacheRequest> = {}) =>
        send<ClearAcquisitionCacheResponse>('acquisition.clearCache', 'POST', '/admin/acquisition/cache/clear', body),
      jobs: (query: Partial<AcquisitionJobListQuery> = {}) => get<AcquisitionJobList>('acquisition.jobs', '/admin/acquisition/jobs', query),
      serverSettings: () => get<ProviderServerSettings>('acquisition.serverSettings', '/admin/acquisition/server'),
      updateServerSettings: (body: UpdateProviderServerSettings) => send<ProviderServerSettings>('acquisition.updateServerSettings', 'PATCH', '/admin/acquisition/server', body),
      peerKeys: () => get<ProviderPeerKeyList>('acquisition.peerKeys', '/admin/acquisition/server/keys'),
      /** Creates a named peer key; the secret is returned once. */
      createPeerKey: (body: CreateProviderPeerKeyRequest) => send<ProviderPeerKey>('acquisition.createPeerKey', 'POST', '/admin/acquisition/server/keys', body),
      deletePeerKey: (keyId: string) => send<Ok>('acquisition.deletePeerKey', 'DELETE', `/admin/acquisition/server/keys/${id(keyId)}`),
      /** Fetches a track the server lacks. Playing one does this by itself. */
      acquireTrack: (trackId: string, query: AcquireQuery = {}) => request<AcquireResponse>('acquisition.acquireTrack', 'POST', `/tracks/${id(trackId)}/acquire`, { query }),
      acquireAlbum: (albumId: string, query: Omit<AcquireQuery, 'albumId'> = {}) =>
        request<AcquireResponse>('acquisition.acquireAlbum', 'POST', `/albums/${id(albumId)}/acquire`, { query }),
      /** Lists formats enabled providers can supply for an album, with per-tier ownership counts. */
      albumFormats: (albumId: string) => get<AlbumAcquirableFormats>('acquisition.albumFormats', `/albums/${id(albumId)}/acquire/formats`),
    },
  }
}

/**
 * Schema-free typed client for the native API. Imports zero Zod schemas so production web,
 * mobile and speaker bundles stay small and start without constructing contract schemas.
 */
export function createUnvalidatedApiClient(options: Omit<ApiClientOptions, 'validate'>): ApiClient {
  return buildApiClient(options)
}

/** What `createApiClient` and `createUnvalidatedApiClient` return. */
export type ApiClient = ReturnType<typeof buildApiClient>

type ArtworkBackend = { artwork(id: string, size: number): string }
const externalArtwork = new Map<string, ArtworkBackend>()

/** Applications register only the active account. URLs with credentials never enter catalog rows. */
export function registerExternalArtwork(baseUrl: string, backend: ArtworkBackend): () => void {
  const root = trimSlash(baseUrl)
  // A salted Subsonic URL would otherwise change at every render. The cache belongs to
  // this registration only, including when two accounts share the same server address.
  const covers = new Map<string, string>()
  const resolver: ArtworkBackend = {
    artwork(id, size) {
      const key = id + ':' + size
      const cached = covers.get(key)
      if (cached) return cached
      const url = backend.artwork(id, size)
      if (covers.size >= 2048) covers.delete(covers.keys().next().value!)
      covers.set(key, url)
      return url
    },
  }
  externalArtwork.set(root, resolver)
  return () => {
    covers.clear()
    if (externalArtwork.get(root) === resolver) externalArtwork.delete(root)
  }
}

/** Safe to share with widgets, shortcuts and other consumers outside the app. */
export function publicArtworkUrl(baseUrl: string, artwork: Artwork | null | undefined, size: number): string | null {
  return artwork?.id[14] === '8' ? null : artworkUrl(baseUrl, artwork, size)
}

/** Native artwork is public. External renditions can contain session credentials. */
export function artworkUrl(baseUrl: string, artwork: Artwork | null | undefined, size: number): string | null {
  if (!artwork) return null
  const served = ART_SIZES.find(candidate => candidate >= size) ?? ART_SIZES[ART_SIZES.length - 1]
  // Only external artwork uses the account-specific UUIDv8 namespace.
  if (artwork.id[14] === '8') {
    try {
      return externalArtwork.get(trimSlash(baseUrl))?.artwork(artwork.id, served!) ?? null
    } catch {
      return null
    }
  }
  return `${trimSlash(baseUrl)}${API_PREFIX}/art/${encodeURIComponent(artwork.id)}/${served}.webp`
}

/** Binary visualizer envelope URL for a track (optionally pinned to the playing file or album). */
export function visualizerEnvelopeUrl(
  baseUrl: string,
  trackId: string,
  options?: { fileId?: string | null; albumId?: string | null },
): string {
  const query = queryString({ fileId: options?.fileId ?? undefined, albumId: options?.albumId ?? undefined })
  return `${trimSlash(baseUrl)}${API_PREFIX}/tracks/${encodeURIComponent(trackId)}/visualizer${query}`
}

/** Playable URL of a descriptor: its signed `url` resolved against the server root. */
export function streamUrl(baseUrl: string, descriptor: Pick<PlaybackDescriptor, 'url'>): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(descriptor.url)) return descriptor.url
  return `${trimSlash(baseUrl)}${descriptor.url.startsWith('/') ? '' : '/'}${descriptor.url}`
}

/** Browser download URL for a saved desktop supervisor backup archive. */
export function hostBackupDownloadUrl(baseUrl: string, name: string): string {
  return `${trimSlash(baseUrl)}${API_PREFIX}/admin/host/backups/${encodeURIComponent(name)}`
}

/** Browser download URL for a desktop supervisor diagnostics bundle. */
export function hostDiagnosticsUrl(baseUrl: string): string {
  return `${trimSlash(baseUrl)}${API_PREFIX}/admin/host/diagnostics`
}

function toUploadFile(file: UploadFile | BlobLike, fallbackName: string): UploadFile {
  if (file && typeof file === 'object' && 'data' in file && 'name' in file && typeof file.name === 'string') {
    return file
  }
  const name = file && typeof file === 'object' && 'name' in file && typeof file.name === 'string' && file.name
    ? file.name
    : fallbackName
  return { data: file, name }
}

function trimSlash(url: string): string {
  return url.endsWith('/') ? url.slice(0, -1) : url
}

function queryString(query: Query | undefined): string {
  const parts = Object.entries(query ?? {})
    .filter((entry): entry is [string, string | number | boolean] => entry[1] !== undefined && entry[1] !== null)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
  return parts.length ? `?${parts.join('&')}` : ''
}

function parseJson(text: string): unknown {
  if (!text) return undefined
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
