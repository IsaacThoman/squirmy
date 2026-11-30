import { z } from 'zod'
import { Id, IsoDateTime } from './common.js'

export const HistoryExportQuery = z.object({ format: z.enum(['json', 'csv']).default('json') })
export type HistoryExportFormat = z.infer<typeof HistoryExportQuery>['format']

// Exported as a streaming JSON array or the equivalent CSV columns.
export const HistoryExportEntry = z.object({
  id: Id,
  startedAt: IsoDateTime,
  title: z.string(),
  artist: z.string(),
  album: z.string().nullable(),
  recordingId: Id.nullable(),
  albumId: Id.nullable(),
  msPlayed: z.number().int().nullable(),
  completed: z.boolean().nullable(),
  skipped: z.boolean(),
  source: z.string(),
  contextType: z.string().nullable(),
  contextId: z.string().nullable(),
})
export type HistoryExportEntry = z.infer<typeof HistoryExportEntry>

/** One file sent as multipart/form-data to POST /me/history/imports. */
export const HistoryImportSource = z.enum(['listenbrainz', 'lastfm', 'spotify'])
export type HistoryImportSource = z.infer<typeof HistoryImportSource>
export const HistoryImportQuery = z.object({ source: HistoryImportSource })
export const HISTORY_IMPORT_MAX_BYTES = 128 * 1024 ** 2
export const HistoryImport = z.object({
  id: Id,
  source: HistoryImportSource,
  status: z.enum(['queued', 'running', 'completed', 'failed']),
  createdAt: IsoDateTime,
  processed: z.number().int(),
  matched: z.number().int(),
  unmatched: z.number().int(),
  duplicates: z.number().int(),
  ignored: z.number().int(),
  error: z.string().nullable(),
})
export type HistoryImport = z.infer<typeof HistoryImport>
export const HistoryImports = z.object({ items: z.array(HistoryImport) })
export type HistoryImports = z.infer<typeof HistoryImports>
