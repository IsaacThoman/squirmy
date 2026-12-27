export type MilkdropPresetFunction = (a: Record<string, unknown>) => Record<string, unknown>

export type MilkdropPresetShape = {
  baseVals: Record<string, number>
  init_eqs?: MilkdropPresetFunction
  frame_eqs?: MilkdropPresetFunction
}

export type MilkdropPresetWave = {
  baseVals: Record<string, number>
  init_eqs?: MilkdropPresetFunction
  frame_eqs?: MilkdropPresetFunction
  point_eqs?: MilkdropPresetFunction | ''
}

export type MilkdropPresetData = {
  baseVals: Record<string, number>
  shapes: MilkdropPresetShape[]
  waves: MilkdropPresetWave[]
  init_eqs: MilkdropPresetFunction
  frame_eqs: MilkdropPresetFunction
  pixel_eqs: MilkdropPresetFunction | ''
  warp: string
  comp: string
}

export declare const DEFAULT_MILKDROP_PRESET_ID: string
export declare const MILKDROP_EXTRA_IMAGE_PRESETS: ReadonlySet<string>
export declare function presetNeedsExtraImages(id: string): boolean
export declare function cloneMilkdropPresetData(source: MilkdropPresetData): MilkdropPresetData
export declare const milkdropPresetLoaders: Record<string, () => Promise<{ default: MilkdropPresetData }>>
export declare function peekMilkdropPreset(id: string): MilkdropPresetData | null
export declare function loadMilkdropPreset(id: string): Promise<MilkdropPresetData>
export declare function prefetchMilkdropPreset(id: string): void
