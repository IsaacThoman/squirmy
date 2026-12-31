import { Suspense, useState, type ReactNode } from 'react'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { ErrorBoundary, ErrorMessage } from './ErrorBoundary'

/** Loads on first open and stays mounted so the usual close animation can finish. */
export function LazyDialog({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  const [mounted, setMounted] = useState(open)
  const [wasOpen, setWasOpen] = useState(open)
  const [attempt, setAttempt] = useState(0)
  if (open && !mounted) setMounted(true)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setAttempt(n => n + 1)
  }
  if (!mounted) return null
  return (
    <ErrorBoundary resetKey={attempt} fallback={({ error, retry }) => (
      <Dialog open={open} onOpenChange={next => { if (!next) onClose() }}>
        <DialogContent title={title}>
          <ErrorMessage error={error} onRetry={retry} headingLevel={3} className="py-6" />
        </DialogContent>
      </Dialog>
    )}>
      <Suspense fallback={null}>{children}</Suspense>
    </ErrorBoundary>
  )
}
