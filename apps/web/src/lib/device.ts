import { desktopDeviceName, isDesktopRuntime } from '@/lib/desktop'
import type { ClientDevice } from '@squirmy/contracts'

const idKey = 'squirmy.deviceId'
const nameKey = 'squirmy.deviceName'

/** This device’s default name until the user gives it one in Settings. */
export function deviceName(userAgent: string): string {
  return isDesktopRuntime() ? desktopDeviceName() : browserDeviceName(userAgent)
}

/** A signed-in web session may belong to a different device. */
export function browserDeviceName(userAgent: string): string {
  const browser = /Edg(A|iOS)?\//.test(userAgent) ? 'Edge'
    : /OPR\//.test(userAgent) ? 'Opera'
      : /Firefox\/|FxiOS\//.test(userAgent) ? 'Firefox'
        : /Chrome\/|CriOS\//.test(userAgent) ? 'Chrome'
          : /Safari\//.test(userAgent) ? 'Safari'
            : 'Browser'
  const os = /iPhone/.test(userAgent) ? 'iPhone'
    : /iPad/.test(userAgent) ? 'iPad'
      : /Android/.test(userAgent) ? 'Android'
        : /CrOS/.test(userAgent) ? 'ChromeOS'
          : /Mac OS X/.test(userAgent) ? 'macOS'
            : /Windows/.test(userAgent) ? 'Windows'
              : /Linux/.test(userAgent) ? 'Linux'
                : null
  return os ? `${browser} on ${os}` : browser
}

export const thisDeviceLabel = () => isDesktopRuntime() ? 'This computer' : 'This browser'
export const localStorageLocation = () => isDesktopRuntime() ? 'on this computer' : 'in this browser'

function read(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // Private windows may refuse storage; the value then lasts for this page only.
  }
}

/** Plain HTTP LAN pages may have getRandomValues but no secure-context randomUUID. */
export function randomDeviceId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6]! & 15) | 64
  bytes[8] = (bytes[8]! & 63) | 128
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

let fallbackId: string | null = null

/** The name this browser shows in device lists: the one set in Settings, or one from the user agent. */
export function browserName(): string {
  return read(nameKey) ?? deviceName(navigator.userAgent)
}

/** Saves the name set in Settings; null goes back to the user agent's. */
export function saveBrowserName(name: string | null) {
  write(nameKey, name?.trim() || null)
}

/** This browser as a device of the user's, with an id kept across visits. */
export function webDevice(): ClientDevice {
  let id = read(idKey)
  if (!id) {
    id = fallbackId ?? randomDeviceId()
    fallbackId = id
    write(idKey, id)
  }
  return { id, name: browserName(), kind: isDesktopRuntime() ? 'desktop' : 'web' }
}

export type TabDevice = { device: ClientDevice; slot: number }

let claim: Promise<TabDevice> | null = null

/** A reloading tab's old page can hold its lock for a moment; the new page waits this long for it. */
const RELOAD_WAIT_MS = 1500

/** Takes the named lock and holds it until the page goes away. Resolves false when it is taken elsewhere. */
function hold(locks: LockManager, name: string, waitMs: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const options: LockOptions = waitMs ? { signal: AbortSignal.timeout(waitMs) } : { ifAvailable: true }
    locks.request(name, options, lock => {
      resolve(lock !== null)
      return lock ? new Promise<never>(() => {}) : undefined
    }).catch((error: unknown) => {
      // A reload that timed out can try another slot. Denied access affects every slot.
      if (waitMs && (options.signal?.aborted || (error instanceof DOMException && error.name === 'TimeoutError'))) resolve(false)
      else reject(error)
    })
  })
}

/**
 * The device this tab plays as. Tabs of one browser would otherwise share an id, and every
 * one of them would play while the browser is the active device. So each tab holds a Web
 * Lock on its id until it closes, and a second tab takes the next free slot (`<id>-2`).
 * Every tab keeps the browser's name: lists fold a browser's tabs into one row and call
 * this browser's other tabs "Another tab" (client-core `devices.ts`), so no tab number is
 * ever shown. Slots are stable, so a reloaded tab comes back as the device it was and
 * keeps playing.
 */
export function claimTabDevice(): Promise<TabDevice> {
  if (claim) return claim
  const base = webDevice()
  const claiming: Promise<TabDevice> = (async () => {
    const locks = typeof navigator === 'undefined' ? undefined : navigator.locks
    if (!locks) return { device: base, slot: 1 }
    const nav = typeof performance === 'undefined'
      ? undefined
      : (performance.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined)
    const waitMs = nav?.type === 'reload' ? RELOAD_WAIT_MS : 0
    for (let slot = 1; ; slot += 1) {
      const id = slot === 1 ? base.id : `${base.id}-${slot}`
      if (await hold(locks, `squirmy.device.${id}`, slot === 1 ? waitMs : 0)) {
        return { device: { ...base, id }, slot }
      }
    }
  })().catch(() => {
    // A browser may expose the API but deny access. Use the same fallback as a browser without it.
    return { device: base, slot: 1 }
  })
  // React's `use` reads a promise marked settled this way without suspending, so a page that
  // claimed its device before rendering does not stop at the splash screen first.
  void claiming.then(value => Object.assign(claiming, { status: 'fulfilled', value }), () => {})
  claim = claiming
  return claim
}
