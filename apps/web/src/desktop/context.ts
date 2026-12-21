import { createContext, useContext, type CSSProperties } from 'react'
import type { useDesktopController } from './use-desktop-controller'

export type DesktopChromeState = {
  sidebarWidth: number
  collapsed: boolean
  mobile: boolean
  drawerOpen: boolean
  transitions: boolean
  onArtwork?: CSSProperties
  nowPlayingOpen: boolean
  nowPlayingArtwork?: CSSProperties
  modalOpen: boolean
  queueOpen: boolean
  lyricsOpen: boolean
}

export const DesktopContext = createContext<ReturnType<typeof useDesktopController> | null>(null)
export const useDesktop = () => useContext(DesktopContext)
