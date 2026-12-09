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
// Defer SW registration until after initial load settles so shell precaching does not compete with critical assets.
const startWorker = () => {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(() => void registerServiceWorker(), { timeout: 5000 })
  else setTimeout(() => void registerServiceWorker(), 1000)
}
if (document.readyState === 'complete') startWorker()
else window.addEventListener('load', startWorker, { once: true })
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
      </QueryClientProvider>
    </ServicesContext>
  </StrictMode>,
)
