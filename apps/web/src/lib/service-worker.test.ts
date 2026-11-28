import { describe, expect, it, vi } from 'vitest'
import { registerServiceWorker } from './service-worker'

describe('service worker registration', () => {
  it('registers the root worker only for production', async () => {
    const register = vi.fn(async () => ({ scope: '/' })) as unknown as ServiceWorkerContainer['register']
    const workers = { register } as ServiceWorkerContainer
    await expect(registerServiceWorker(false, workers)).resolves.toBeUndefined()
    expect(register).not.toHaveBeenCalled()
    await expect(registerServiceWorker(true, workers)).resolves.toEqual({ scope: '/' })
    expect(register).toHaveBeenCalledExactlyOnceWith('/sw.js')
  })

  it('allows the app to start when service workers are unsupported or denied', async () => {
    await expect(registerServiceWorker(true)).resolves.toBeUndefined()
    const register = vi.fn().mockRejectedValue(new DOMException('Storage denied', 'SecurityError'))
    await expect(registerServiceWorker(true, { register } as unknown as ServiceWorkerContainer)).resolves.toBeUndefined()
  })
})
