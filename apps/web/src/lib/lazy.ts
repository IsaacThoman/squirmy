import { createElement, lazy as reactLazy, type ComponentProps, type ComponentType } from 'react'

/**
 * A part of the app that failed to download: after a new version is deployed, an open tab asks
 * for files that no longer exist, or the connection dropped. Reloading fetches the new version.
 */
export function isChunkLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  return error.name === 'ChunkLoadError'
    || /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS/i.test(error.message)
}

const failed = new Set<() => void>()

/** Lets parts that failed to download be asked for again the next time they render. */
export function forgetFailedParts() {
  for (const forget of failed) forget()
  failed.clear()
}

/**
 * React's `lazy`, except that a failed download is not final. React keeps the first failure for the
 * life of the page, so a page opened once without a connection would stay broken after it returned.
 * The error boundary that shows the failure calls `forgetFailedParts`.
 */
export function lazy<T extends ComponentType<any>>(load: () => Promise<{ default: T }>): ComponentType<ComponentProps<T>> {
  const attempt = () => reactLazy(() => load().catch((error: unknown) => {
    failed.add(() => { current = attempt() })
    throw error
  })) as unknown as ComponentType<ComponentProps<T>>
  let current = attempt()
  return function Lazy(props: ComponentProps<T>) {
    return createElement(current, props)
  }
}
