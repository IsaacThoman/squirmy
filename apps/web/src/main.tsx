import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, matchPath, Route, Routes } from 'react-router'
import { startAppearance } from '@/lib/appearance'
import { startDensity } from '@/lib/density'
import '@fontsource-variable/inter'
import './index.css'

const JAM_PATH = '/jam/:id'
const SHARE_PATH = '/s/:token'

function scheduleServiceWorker() {
  const register = () => {
    const run = () => { void import('@/lib/service-worker').then(module => module.registerServiceWorker()) }
    if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 5000 })
    else setTimeout(run, 1000)
  }
  if (document.readyState === 'complete') register()
  else window.addEventListener('load', register, { once: true })
}

startAppearance()
startDensity()

// Public invites and share pages stay independent of the signed-in app: they never download
// the signed-in shell, register the service worker, claim a Web Lock, open IndexedDB or mount
// an audio engine.
async function application() {
  if (import.meta.env.DEV) await import('./zod-config')

  if (matchPath(JAM_PATH, location.pathname)) {
    const [{ TooltipProvider }, { ErrorBoundary }, { JoinJamPage }] = await Promise.all([
      import('@/components/ui/tooltip'),
      import('@/components/layout/ErrorBoundary'),
      import('@/pages/jam'),
    ])
    return (
      <TooltipProvider delayDuration={500} skipDelayDuration={200}>
        <ErrorBoundary className="min-h-dvh justify-center">
          <Routes><Route path={JAM_PATH} element={<JoinJamPage />} /></Routes>
        </ErrorBoundary>
      </TooltipProvider>
    )
  }

  if (matchPath(SHARE_PATH, location.pathname)) {
    const [{ QueryClientProvider }, { createQueryClient }, { createPublicServices, ServicesContext }, { TooltipProvider }, { ErrorBoundary }, { SharePage }] = await Promise.all([
      import('@tanstack/react-query'),
      import('@/api/query-client'),
      import('@/api/services'),
      import('@/components/ui/tooltip'),
      import('@/components/layout/ErrorBoundary'),
      import('@/pages/share'),
    ])
    const queryClient = createQueryClient()
    const services = await createPublicServices()
    return (
      <TooltipProvider delayDuration={500} skipDelayDuration={200}>
        <ErrorBoundary className="min-h-dvh justify-center">
          <ServicesContext value={services}>
            <QueryClientProvider client={queryClient}>
              <Routes><Route path={SHARE_PATH} element={<SharePage />} /></Routes>
            </QueryClientProvider>
          </ServicesContext>
        </ErrorBoundary>
      </TooltipProvider>
    )
  }

  scheduleServiceWorker()
  const { createSignedInApp } = await import('./SignedInApp')
  return createSignedInApp()
}

const app = await application()
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      {app}
    </BrowserRouter>
  </StrictMode>,
)
