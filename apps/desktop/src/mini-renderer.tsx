import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter'
import '@/index.css'
import { MiniPlayerWindow } from '@/components/desktop/MiniPlayerWindow'

document.documentElement.dataset.desktop = 'true'
document.documentElement.dataset.desktopOs = window.squirmyDesktop?.os ?? 'linux'
document.documentElement.dataset.desktopWindow = 'mini'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <MiniPlayerWindow />
  </StrictMode>,
)
