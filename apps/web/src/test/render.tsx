import { QueryClientProvider } from '@tanstack/react-query'
import { render } from '@testing-library/react'
import type { ReactElement } from 'react'
import { MemoryRouter } from 'react-router'
import { createQueryClient } from '@/api/query-client'
import { ServicesContext, type Services } from '@/api/services'
import { ExternalSessionProvider } from '@/auth/external'
import { TooltipProvider } from '@/components/ui/tooltip'
import { FixtureProviders } from '@/fixtures/FixtureProviders'
import { EngineProvider } from '@/player/engine/EngineProvider'
import { fakeServices } from './fake-services'

/**
 * Renders inside the router, the query client, tooltips and the page's engine, like the app.
 * Routes bring the real session and library providers (on the fake services); components
 * rendered on their own get the fixture session around them.
 */
export function renderWithApp(ui: ReactElement, route = '/', services: Services = fakeServices().services) {
  const queryClient = createQueryClient()
  const result = render(
    <ServicesContext value={services}>
      <QueryClientProvider client={queryClient}>
        <ExternalSessionProvider>
          {/* React 19 stalls suspended transitions inside synchronous test-library act(); disable transitions in tests only. */}
          <MemoryRouter initialEntries={[route]} useTransitions={false}>
            <TooltipProvider>
              <EngineProvider>
                <FixtureProviders>{ui}</FixtureProviders>
              </EngineProvider>
            </TooltipProvider>
          </MemoryRouter>
        </ExternalSessionProvider>
      </QueryClientProvider>
    </ServicesContext>,
  )
  return { ...result, queryClient }
}
