// First: it configures zod before any schema is built.
import './zod-config'
import { QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'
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
import { AppRoutes } from './App'
import '@fontsource-variable/inter'
import './index.css'

startAppearance()
startDensity()
// Start precaching as soon as the entry module runs, even before the first tab is controlled.
void registerServiceWorker()
// The player waits for this tab's device; asked now, it is usually settled before the first
// render, which then does not stop at the splash screen.
void claimTabDevice()
const queryClient = createQueryClient()
const services = createServices()

// The last session's pages first, so a reload paints them before any request returns.
await restoreBeforeRender(queryClient, () => void queryClient.prefetchQuery(homeQuery(services.api)))
startPersisting(queryClient)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ServicesContext value={services}>
      <QueryClientProvider client={queryClient}>
        <ExternalSessionProvider>
          <BrowserRouter>
            <TooltipProvider delayDuration={500} skipDelayDuration={200}>
              <EngineProvider>
                {/* The last resort: the shell has its own for pages, so this catches sign-in, setup and the shell itself. */}
                <ErrorBoundary className="min-h-dvh justify-center">
                  <AppRoutes />
                </ErrorBoundary>
              </EngineProvider>
            </TooltipProvider>
          </BrowserRouter>
        </ExternalSessionProvider>
      </QueryClientProvider>
    </ServicesContext>
  </StrictMode>,
)
