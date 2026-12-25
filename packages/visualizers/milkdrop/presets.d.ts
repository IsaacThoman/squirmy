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

export declare const milkdropPresets: Record<string, MilkdropPresetData>
export declare function cloneMilkdropPreset(id: string): MilkdropPresetData
