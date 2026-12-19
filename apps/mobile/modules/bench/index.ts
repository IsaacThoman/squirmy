import { requireOptionalNativeModule } from 'expo';

/** One window of the main thread's frames, from `resetFrames()` to `readFrames()`. */
export type FrameStats = {
  frames: number;
  /** Wall time since the window started. */
  elapsedMs: number;
  /** Sum of the frame intervals (the window from its first frame to its last). */
  measuredMs?: number;
  /** The display's frame interval (16.7 ms at 60 Hz). */
  frameMs?: number;
  /** Frames that came more than 1.5 frame intervals after the one before. */
  hitches?: number;
  /** Time those frames were late by, summed. */
  hitchMs?: number;
  /** Milliseconds of hitch per second measured: Apple's hitch time ratio. */
  hitchRatio?: number;
  worstMs?: number;
  p95Ms?: number;
  p99Ms?: number;
  /** Frames on time, one frame late, 2–3, 4–7, 8–15 and 16 or more frames late. */
  histogram?: number[];
  /**
   * The window's first view controller transition (a push's zoom, a sheet), in `mediaTime()`
   * milliseconds: its first frame, the first frame after it (0 while under way), and its worst
   * frame interval. Empty when none ran.
   */
  transition?: { startAt?: number; endAt?: number; worstMs?: number };
};

export type CpuTimes = { mainMs: number; jsMs: number; processMs: number };

/** What a run was measured on (`thermal`: nominal, fair, serious or critical). */
export type DeviceInfo = {
  model: string;
  simulator: boolean;
  screen: { width: number; height: number; scale: number };
  maxFps: number;
  thermal: string;
  lowPower?: boolean;
};

export type ImageStats = { started: number; finished: number; firstFinishedAt: number };

type BenchModule = {
  environment(): Record<string, string>;
  processStart(): number;
  launchMarks?(): { dyldConstructorAt?: number; didFinishLaunchingAt?: number; moduleCreateAt?: number };
  device(): DeviceInfo;
  start(): void;
  resetFrames(): void;
  readFrames(): FrameStats;
  /** The main thread's latest frame times, in `mediaTime()` milliseconds. */
  recentFrames(): number[];
  mediaTime(): number;
  /** Called from JavaScript, so `jsMs` is the JavaScript thread's. */
  cpuTimes(): CpuTimes;
  memory(): number;
  readImages(): ImageStats;
  resetImages(): void;
  writeFile(relativePath: string, contents: string): string;
};

/** iOS bench builds; `null` where the native module is missing. */
export default requireOptionalNativeModule<BenchModule>('SquirmyBench');
