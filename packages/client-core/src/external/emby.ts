import { loginMediaBrowser } from './jellyfin-client.js'
import { createJellyfin } from './jellyfin.js'
import type { ExternalLogin, ExternalOptions } from './types.js'

// Emby accepts both a bare server URL and its /emby API root. Keep any reverse
// proxy prefix on every endpoint, including artwork, downloads and streams.
function atApiRoot<T extends { baseUrl: string }>(options: T): T {
  const base = options.baseUrl.replace(/\/+$/, '')
  return { ...options, baseUrl: /\/emby$/i.test(base) ? base : base + '/emby' }
}

export const loginEmby = (input: ExternalLogin) => loginMediaBrowser(atApiRoot(input), 'emby')
export const createEmby = (options: ExternalOptions) => createJellyfin(atApiRoot(options))
