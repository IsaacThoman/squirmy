import type { MilkdropPresetData } from './manifest.js'
export type { MilkdropPresetData, MilkdropPresetFunction, MilkdropPresetShape, MilkdropPresetWave } from './manifest.js'

export declare const milkdropPresets: Record<string, MilkdropPresetData>
export declare function cloneMilkdropPreset(id: string): MilkdropPresetData
