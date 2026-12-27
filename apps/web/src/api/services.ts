import { createUnvalidatedApiClient, type ApiClient } from '@squirmy/client-core/api-unvalidated'
import type { SquirmySocket } from '@squirmy/client-core/socket'
import { createContext, useContext } from 'react'

/** What the app talks to. Tests swap in fakes. */
export type Services = {
  api: ApiClient
  /** Creates the signed-in user's realtime socket, not yet connected. */
  createSocket: () => SquirmySocket
}

type ApiOptions = Parameters<typeof createUnvalidatedApiClient>[0]
async function createApi(options: ApiOptions = { baseUrl: '', client: 'web' }): Promise<ApiClient> {
  if (import.meta.env.DEV) {
    await import('@/zod-config')
    const { createApiClient } = await import('@squirmy/client-core')
    return createApiClient({ ...options, validate: true })
  }
  return createUnvalidatedApiClient(options)
}

/** Public pages that only read from the API and never open a realtime socket. */
export async function createPublicServices(): Promise<Services> {
  return {
    api: await createApi(),
    createSocket: () => { throw new Error('Public views do not use a Squirmy socket') },
  }
}

/** Defaults to same-origin cookie authentication in a browser. */
export async function createServices(createSocket?: () => SquirmySocket, options?: ApiOptions): Promise<Services> {
  const api = await createApi(options)
  if (createSocket) return { api, createSocket }
  const { io } = await import('socket.io-client')
  return {
    api,
    createSocket: () => io({
      path: '/socket.io',
      withCredentials: true,
      transports: ['websocket', 'polling'],
      tryAllTransports: true,
      autoConnect: false,
    }),
  }
}

export const ServicesContext = createContext<Services | null>(null)

function useServices(): Services {
  const services = useContext(ServicesContext)
  if (!services) throw new Error('useApi needs a ServicesContext')
  return services
}

export function useApi(): ApiClient {
  return useServices().api
}

export function useSocketFactory(): Services['createSocket'] {
  return useServices().createSocket
}
