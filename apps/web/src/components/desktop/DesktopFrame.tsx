import { useLayoutEffect, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useDesktop } from '@/desktop/context'
import { DesktopTitleBar } from './DesktopTitleBar'

export function DesktopFrame({ children }: { children: ReactNode }) {
  const desktop = useDesktop()
  const setChrome = desktop?.setChrome
  useLayoutEffect(() => {
    if (!setChrome) return
    let previous = false
    const modal = () => {
      const modalOpen = !!document.querySelector('[role="dialog"]:not([data-player-keys]), [role="alertdialog"], [role="menu"]')
      if (previous === modalOpen) return
      previous = modalOpen
      setChrome(last => last && last.modalOpen !== modalOpen ? { ...last, modalOpen } : last)
    }
    const observer = new MutationObserver(modal)
    observer.observe(document.body, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [setChrome])
  return <>{children}{desktop && createPortal(<DesktopTitleBar />, document.body)}</>
}
