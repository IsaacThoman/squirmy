import { API_PREFIX, type TrackSummary } from '@squirmy/contracts'
import { ActionError } from '@/api/errors'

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
export async function downloadTrackFile(track: Pick<TrackSummary, 'id' | 'album'>): Promise<void> {
  const url = trackDownloadUrl(track)
  let response: Response
  try {
    response = await fetch(url, { method: 'HEAD', credentials: 'same-origin' })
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
  const link = document.createElement('a')
  link.href = url
  link.download = ''
  link.rel = 'noopener'
  document.body.append(link)
  link.click()
  link.remove()
}
