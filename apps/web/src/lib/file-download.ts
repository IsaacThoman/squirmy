import { isDesktopRuntime, runtimeSessionToken, runtimeTransportUrl } from '@/lib/desktop'
import { streamUrl, type ApiClient, type ExternalBackend } from '@squirmy/client-core'
import { API_PREFIX } from '@squirmy/contracts/runtime'
import type { TrackSummary } from '@squirmy/contracts'
import { ActionError } from '@/api/errors'

const EXTENSIONS: Record<string, string> = {
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
  'audio/ogg': 'ogg',
  'audio/opus': 'opus',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/webm': 'webm',
  'audio/aiff': 'aiff',
  'audio/x-aiff': 'aiff',
  'audio/x-ms-wma': 'wma',
  'audio/ac3': 'ac3',
  'audio/eac3': 'eac3',
  'audio/x-wavpack': 'wv',
  'audio/x-ape': 'ape',
  'audio/alac': 'm4a',
  'application/ogg': 'ogg',
}

function safeDownloadFilename(track: Pick<TrackSummary, 'title' | 'artistCredit'>, mime: string, disposition?: string | null): string {
  const fromHeader = disposition?.match(/filename\*=UTF-8''([^;]+)|filename="([^"]+)"|filename=([^;\s]+)/i)
  let rawName: string | undefined
  if (fromHeader?.[1]) {
    try { rawName = decodeURIComponent(fromHeader[1]) } catch { rawName = fromHeader[1] }
  } else {
    rawName = fromHeader?.[2] ?? fromHeader?.[3]
  }
  const cleanedHeader = rawName?.replace(/[/\\:*?"<>|\p{Cc}\p{Cf}]+/gu, ' ').trim()
  if (cleanedHeader && /\.(flac|mp3|m4a|aac|ogg|oga|opus|wav|webm|aiff?|alac|mpc|wma|wv|ape|dsf|dff|ac3|eac3)$/i.test(cleanedHeader)) return cleanedHeader
  const base = `${track.artistCredit ? `${track.artistCredit} - ` : ''}${track.title}`
    .replace(/[/\\:*?"<>|\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim() || 'track'
  const ext = EXTENSIONS[mime.split(';')[0]!.trim().toLowerCase()]
  return `${base}.${ext ?? 'audio'}`
}

export function trackDownloadUrl(track: Pick<TrackSummary, 'id' | 'album'>): string {
  const params = new URLSearchParams()
  if (track.album?.id) params.set('albumId', track.album.id)
  const query = params.toString()
  return `${API_PREFIX}/tracks/${encodeURIComponent(track.id)}/download${query ? `?${query}` : ''}`
}

/**
 * Checks that the track can be downloaded as a file, then starts a same-origin attachment
 * download so the browser streams the original audio file straight to disk.
 */
export async function downloadTrackFile(track: Pick<TrackSummary, 'id' | 'album'> & Partial<Pick<TrackSummary, 'title' | 'artistCredit'>>): Promise<void> {
  const url = trackDownloadUrl(track)
  const token = runtimeSessionToken()
  if (isDesktopRuntime() && !token) throw new ActionError('Your session ended. Sign in again.')
  let response: Response
  try {
    response = isDesktopRuntime()
      ? await fetch(runtimeTransportUrl() + url, { credentials: 'omit', redirect: 'error', headers: { Authorization: `Bearer ${token}` } })
      : await fetch(url, { method: 'HEAD', credentials: 'same-origin' })
  } catch (error) {
    throw new ActionError('Can’t reach the server. Check your connection and try again.', { cause: error })
  }
  if (!response.ok) {
    if (response.status === 401) throw new ActionError('Your session ended. Sign in again.')
    if (response.status === 403) throw new ActionError('File downloads are not allowed for this account.')
    if (response.status === 404) throw new ActionError('This file is not available on the server.')
    if (response.status === 503) throw new ActionError('This music folder is unavailable right now.')
    throw new ActionError('Couldn’t download this file. Try again.')
  }
  if (isDesktopRuntime()) {
    const blob = await response.blob()
    if (!blob.size) throw new ActionError('The download was incomplete. Try again.')
    const name = { title: track.title ?? track.id, artistCredit: track.artistCredit ?? '' }
    return saveBlob(blob, safeDownloadFilename(name, blob.type, response.headers.get('content-disposition')))
  }
  const link = document.createElement('a')
  link.href = url
  link.download = ''
  link.rel = 'noopener'
  document.body.append(link)
  link.click()
  link.remove()
}

/**
 * Downloads a track from an external OpenSubsonic or Jellyfin server through a temporary Blob URL
 * so credentialed stream URLs never enter browser download history.
 */
export async function downloadExternalTrackFile(
  api: ApiClient & { external?: ExternalBackend },
  track: Pick<TrackSummary, 'id' | 'album' | 'title' | 'artistCredit'>,
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
): Promise<void> {
  // Saving a file can use formats the browser itself cannot play. Offline
  // playback uses the regular player negotiation and may need transcoding.
  const descriptor = api.external?.downloadFile
    ? await api.external.downloadFile(track.id)
    : await api.streaming.playback(track.id, { albumId: track.album?.id, download: true, intent: 'download' })
  if (descriptor.transcoded) throw new ActionError('The original audio file is unavailable.')
  const url = streamUrl('', descriptor)
  let response: Response
  try {
    response = await fetchImpl(url)
  } catch (error) {
    throw new ActionError('Can’t reach the server. Check your connection and try again.', { cause: error })
  }
  if (!response.ok) {
    if (response.status === 401) throw new ActionError('Your session ended. Sign in again.')
    if (response.status === 403) throw new ActionError('File downloads are not allowed for this account.')
    if (response.status === 404) throw new ActionError('This file is not available on the server.')
    throw new ActionError('Couldn’t download this file. Try again.')
  }
  const blob = await response.blob()
  if (response.status !== 200 || !blob.size || (descriptor.bytes && descriptor.bytes > 0 && descriptor.bytes !== blob.size)) {
    throw new ActionError('The download was incomplete. Try again.')
  }
  const blobMime = blob.type.split(';')[0]!.trim().toLowerCase()
  // Some Subsonic servers return an HTTP 200 JSON or XML envelope on a denied download.
  if (blobMime && !blobMime.startsWith('audio/') && !['application/ogg', 'application/octet-stream', 'binary/octet-stream'].includes(blobMime)) {
    throw new ActionError('The server did not return an audio file.')
  }
  const filenameMime = blobMime.startsWith('audio/') || blobMime === 'application/ogg' ? blobMime : descriptor.mime
  saveBlob(blob, safeDownloadFilename(track, filenameMime, response.headers.get('content-disposition')))
}

function saveBlob(blob: Blob, filename: string) {
  const objectUrl = URL.createObjectURL(blob)
  try {
    const link = document.createElement('a')
    link.href = objectUrl
    link.download = filename
    link.rel = 'noopener'
    document.body.append(link)
    link.click()
    link.remove()
  } finally {
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)
  }
}
