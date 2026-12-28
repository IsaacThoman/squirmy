import { startJellyfinConnect as _startJellyfinConnect } from './external/jellyfin.js'
import { startPlexLink as _startPlexLink, type PlexServerChoice } from './external/plex-link.js'

export * from './session/core.js'
export { reduceSession } from './session/reducer.js'
export { applyUndo, fresh as freshUndo, pushUndo, undoStepFor, type UndoStep } from './session/undo.js'
export * from './session/queue-ops.js'
export * from './session/scope.js'
export * from './session/sleep.js'
export * from './session/jam.js'
export * from './session/client.js'
export * from './session/notices.js'
export * from './session/fetched.js'
export type * from './session/transport.js'
export * from './engine.js'
export * from './abr.js'
export * from './transition.js'
export * from './normalization.js'
export * from './equalizer.js'
export {
  ApiError,
  artworkUrl,
  createUnvalidatedApiClient,
  hostBackupDownloadUrl,
  hostDiagnosticsUrl,
  providerSettingErrors,
  publicArtworkUrl,
  registerExternalArtwork,
  streamUrl,
  visualizerEnvelopeUrl,
  type AbortSignalLike,
  type ApiClient,
  type ApiClientOptions,
  type BlobLike,
  type CallOptions,
  type FetchLike,
  type FormDataLike,
  type UploadFile,
  type UploadOptions,
  type XhrLike,
} from './api/unvalidated.js'
export { createApiClient } from './api/client.js'
export * from './api/routes.js'
export * from './artist-songs.js'
export * from './tracks.js'
export * from './format.js'
export * from './availability.js'
export * from './search.js'
export * from './devices.js'
export * from './context.js'
export * from './recent-searches.js'
export * from './credits.js'
export * from './mix-config.js'
export * from './changes.js'
export * from './lyrics.js'
export * from './hearts.js'
export * from './related.js'
export * from './signal.js'
export * from './versions.js'
export * from './backdrop.js'
export * from './backgrounds.js'
export * from './cover-art.js'
export * from './visualizer-palette.js'
export * from './visualizer-timeline.js'
export * from './visualizer-mode.js'
export * from './milkdrop-catalog.js'
export * from './milkdrop-audio.js'
export * from './detail-wait.js'
export * from './home.js'
export * from './played.js'
export * from './session/local.js'
export type * from './external/types.js'
export * from './external/client.js'
export type { PlexServerChoice }
// Thin wrappers so Metro's inlineRequires defers loading Plex/Jellyfin modules (and their Zod schemas) until actually called.
export const startPlexLink: typeof _startPlexLink = (...args) => _startPlexLink(...args)
export const startJellyfinConnect: typeof _startJellyfinConnect = (...args) => _startJellyfinConnect(...args)
