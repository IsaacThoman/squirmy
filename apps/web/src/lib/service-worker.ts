/** Only the built app has a versioned shell. An unavailable worker leaves streaming usable. */
export async function registerServiceWorker(
  production = import.meta.env.PROD,
  workers = globalThis.navigator?.serviceWorker,
): Promise<ServiceWorkerRegistration | undefined> {
  if (!production || !workers) return
  try {
    return await workers.register('/sw.js')
  } catch {
    return undefined
  }
}
