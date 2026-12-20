import { DesktopServerIdentity } from '@/components/desktop/DesktopServerIdentity'
import { isDesktopRuntime } from '@/lib/desktop'
import { useDesktop } from '@/desktop/context'
import { RotateCw, Server, ServerCrash } from 'lucide-react'
import type { ReactNode } from 'react'
import { Logo } from '@/components/layout/Logo'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/feedback'
import { cn } from '@/lib/utils'

type AuthFrameProps = {
  eyebrow?: ReactNode
  title: string
  description?: ReactNode
  /** A strip across the top of the card: the wizard's steps. */
  header?: ReactNode
  /** Under the form, inside the card: the way to the other form. */
  footer?: ReactNode
  /** The server's version, shown under the card. */
  version?: string
  /** For steps with more than a couple of fields. */
  wide?: boolean
  children: ReactNode
}

/** The logo over a centered card, for every page shown before the app itself. */
export function AuthFrame({ eyebrow, title, description, header, footer, version, wide, children }: AuthFrameProps) {
  const desktop = useDesktop()
  const build = version ?? (desktop && !desktop.selecting ? desktop.serverVersion : undefined)
  return (
    <AuthViewport>
      <Logo className="mb-5" />
      <main className={cn('w-full animate-slide-in overflow-hidden rounded-xl border bg-card shadow-xs', wide ? 'max-w-lg' : 'max-w-sm')}>
        {header}
        <div className="p-6">
          {eyebrow && <div className="mb-2">{eyebrow}</div>}
          <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
          {description && <p className="mt-1 text-pretty text-sm text-muted-foreground">{description}</p>}
          {desktop && <DesktopServerIdentity />}
          <div className="mt-5">{children}</div>
          {footer && <p className="mt-5 text-center text-sm text-muted-foreground">{footer}</p>}
        </div>
      </main>
      {build && <p className="mt-5 text-xs text-muted-foreground">{desktop ? 'Squirmy Server' : 'Squirmy'} {build}</p>}
    </AuthViewport>
  )
}

/** While the app asks the server who you are. */
export function SplashView() {
  return (
    <AuthViewport splash>
      <Logo />
      <Spinner label="Connecting" />
      {isDesktopRuntime() && <DesktopServerIdentity />}
    </AuthViewport>
  )
}

export function UnreachableView({ message, onRetry, onExternal }: { message: string; onRetry: () => void; onExternal?: () => void }) {
  return (
    <AuthFrame title="Can’t reach the server" description={message}>
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-3 rounded-lg border bg-muted/40 px-3 py-2.5 text-sm text-muted-foreground">
          <ServerCrash aria-hidden className="size-4 shrink-0" />
          <span>Check that the server is running and that this device can reach it.</span>
        </div>
        <Button variant="primary" className="w-full" onClick={onRetry}><RotateCw />Try again</Button>
        {onExternal && <Button variant="outline" className="w-full" onClick={onExternal}><Server />Other music servers</Button>}
      </div>
    </AuthFrame>
  )
}

function AuthViewport({ children, splash }: { children: ReactNode; splash?: boolean }) {
  if (!isDesktopRuntime()) return <div className={splash ? 'flex min-h-dvh flex-col items-center justify-center gap-6 bg-background' : 'flex min-h-dvh flex-col items-center justify-center bg-background px-4 py-6'}>{children}</div>
  return (
    <div className="h-dvh bg-background pt-(--desktop-top)">
      <div className="flex h-full flex-col overflow-y-auto">
        <div className={cn('my-auto flex shrink-0 flex-col items-center px-4 py-8', splash && 'gap-6')}>{children}</div>
      </div>
    </div>
  )
}
