import { QueryClientProvider } from '@tanstack/react-query'
import { io } from 'socket.io-client'
import { restoreBeforeRender, startPersisting } from '@/api/persist'
import { homeQuery } from '@/api/queries'
import { createQueryClient } from '@/api/query-client'
import { createServices, ServicesContext } from '@/api/services'
import { ExternalSessionProvider } from '@/auth/external'
import { meQuery, setupStatusQuery } from '@/auth/session'
import { ErrorBoundary } from '@/components/layout/ErrorBoundary'
import { TooltipProvider } from '@/components/ui/tooltip'
import { claimTabDevice } from '@/lib/device'
import { EngineProvider } from '@/player/engine/EngineProvider'
import { AppRoutes } from './App'

export async function createSignedInApp() {
  void claimTabDevice()
  const queryClient = createQueryClient()
  const services = await createServices(() => io({
    path: '/socket.io',
    withCredentials: true,
    transports: ['websocket', 'polling'],
    tryAllTransports: true,
    autoConnect: false,
  }))
  if (typeof navigator === 'undefined' || navigator.onLine !== false) {
    void queryClient.prefetchQuery(setupStatusQuery(services.api))
    void queryClient.prefetchQuery(meQuery(services.api, queryClient))
  }
  await restoreBeforeRender(queryClient, () => void queryClient.prefetchQuery(homeQuery(services.api)))
  startPersisting(queryClient)

  return (
    <TooltipProvider delayDuration={500} skipDelayDuration={200}>
      <ErrorBoundary className="min-h-dvh justify-center">
        <ServicesContext value={services}>
          <QueryClientProvider client={queryClient}>
            <ExternalSessionProvider>
              <EngineProvider>
                <AppRoutes />
              </EngineProvider>
            </ExternalSessionProvider>
          </QueryClientProvider>
        </ServicesContext>
      </ErrorBoundary>
    </TooltipProvider>
  )
}
