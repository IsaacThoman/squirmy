import type { ReactNode } from 'react'
import { isDesktopRuntime } from '@/lib/desktop'
import { DesktopContext } from './context'
import { useDesktopController } from './use-desktop-controller'

function Controller({ children }: { children: ReactNode }) {
  const value = useDesktopController()
  return <DesktopContext value={value}>{children}</DesktopContext>
}

export function DesktopProvider({ children }: { children: ReactNode }) {
  return isDesktopRuntime() ? <Controller>{children}</Controller> : children
}
