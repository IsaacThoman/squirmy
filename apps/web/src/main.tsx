// First: it configures zod before any schema is built.
import './zod-config'
import { QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, matchPath } from 'react-router'
import { restoreBeforeRender, startPersisting } from '@/api/persist'
import { homeQuery } from '@/api/queries'
import { createQueryClient } from '@/api/query-client'
import { createServices, ServicesContext } from '@/api/services'
import { ExternalSessionProvider } from '@/auth/external'
import { ErrorBoundary } from '@/components/layout/ErrorBoundary'
import { TooltipProvider } from '@/components/ui/tooltip'
import { startAppearance } from '@/lib/appearance'
import { startDensity } from '@/lib/density'
import { registerServiceWorker } from '@/lib/service-worker'
import { claimTabDevice } from '@/lib/device'
import { EngineProvider } from '@/player/engine/EngineProvider'
import { AppRoutes, JAM_PATH } from './App'
import '@fontsource-variable/inter'
import './index.css'

startAppearance()
startDensity()
// An invite can open in a browser already signed in as someone else. The remote has
// its own services and memory-only cache. Never claim a device, warm an audio output,
// restore the account's queries or prefetch Home in that tab.
async function application() {
  if (matchPath(JAM_PATH, location.pathname)) return <AppRoutes />

  void registerServiceWorker()
  void claimTabDevice()
  const queryClient = createQueryClient()
  const services = createServices()
  await restoreBeforeRender(queryClient, () => void queryClient.prefetchQuery(homeQuery(services.api)))
  startPersisting(queryClient)

  return (
    <ServicesContext value={services}>
      <QueryClientProvider client={queryClient}>
        <ExternalSessionProvider>
          <EngineProvider>
            <AppRoutes />
          </EngineProvider>
        </ExternalSessionProvider>
      </QueryClientProvider>
    </ServicesContext>
  )
}

const app = await application()
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <TooltipProvider delayDuration={500} skipDelayDuration={200}>
        <ErrorBoundary className="min-h-dvh justify-center">
          {app}
        </ErrorBoundary>
      </TooltipProvider>
    </BrowserRouter>
  </StrictMode>,
)
