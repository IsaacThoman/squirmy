import { createContext, useContext } from 'react'

/** Live binary visualizer telemetry subscription + server clock, decoupled from React state renders. */
export type VisualizerTelemetrySource = {
  watchVisualizer: (listener: (frame: ArrayBuffer | Uint8Array) => void) => () => void
  serverNow: () => number
}

export const VisualizerTelemetryContext = createContext<VisualizerTelemetrySource | null>(null)

export function useVisualizerTelemetry(): VisualizerTelemetrySource | null {
  return useContext(VisualizerTelemetryContext)
}
