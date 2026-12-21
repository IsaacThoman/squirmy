import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter'
import '@/index.css'
import { DesktopEntry } from '@/desktop/DesktopEntry'

document.documentElement.dataset.desktop = 'true'
document.documentElement.dataset.desktopOs = window.squirmyDesktop?.os ?? 'linux'
document.documentElement.dataset.desktopWindow = 'main'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <DesktopEntry />
  </StrictMode>,
)
