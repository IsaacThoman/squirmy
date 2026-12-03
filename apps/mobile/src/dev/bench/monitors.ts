import { AppState } from 'react-native';
import Bench, { type CpuTimes, type FrameStats } from '../../../modules/bench';
import { gapStats, round, topCounts, type GapStats } from './stats';

/** Filled in by `reactHook.js`, which metro.config.js runs before React in bench builds. */
type ReactStats = {
  commits: number;
  /** `performance.now()` of the latest commit, whatever window. */
  lastCommitAt: number;
  /** The same for the latest commit that rendered more than a few components (not a clock tick). */
  lastContentCommitAt: number;
  renderMs: number;
  worstRenderMs: number;
  renders: Record<string, number>;
  mounts: Record<string, number>;
  trackComponents: boolean;
  roots: unknown[];
  /** The window's commits: when each happened (`performance.now()`), what it mounted and rendered. */
  commitLog: { at: number; mounts: number; renders: number }[];
  /** The window's commits that rendered and mounted nothing. */
  emptyCommits: number;
  /** When (`performance.now()`) each watched component first rendered in the window (`reactHook.js`). */
  marks: Record<string, number>;
  reset(): void;
};

type BenchGlobal = typeof globalThis & {
  __squirmyBenchReact?: ReactStats;
  __squirmyBenchBundleStart?: number;
};

const benchGlobal = globalThis as BenchGlobal;

export function reactStats(): ReactStats | undefined {
  return benchGlobal.__squirmyBenchReact;
}

/** When the JavaScript bundle started running, in ms since 1970. */
export function bundleStart(): number {
  return benchGlobal.__squirmyBenchBundleStart ?? 0;
}

/**
 * The JavaScript thread's animation frames. A gap between two of them is the time the thread
 * was busy: a long one is a stall the user feels as a late tap or a stuck list.
 *
 * Paused while the app is not active: there React Native serves animation frames from a timer
 * that fires at once, so the loop would spin (100,000 frames a second were seen) and its own
 * work would be what the JS thread's CPU measures. Time in the background is no stall either.
 */
class JsFrames {
  private gaps: number[] = [];
  private last = 0;
  private running = false;
  private active = true;
  /** Each loop's number: a frame of a loop from before the app left ends that loop. */
  private generation = 0;
  /** The display's frame interval; the native monitor knows it, 60 Hz until then. */
  frameMs = 1000 / 60;

  start() {
    if (this.running) return;
    this.running = true;
    // `unknown` until iOS says, at launch: counted as active, as the app is launched in front.
    this.active = AppState.currentState !== 'background' && AppState.currentState !== 'inactive';
    AppState.addEventListener('change', state => {
      const active = state === 'active';
      if (active === this.active) return;
      this.active = active;
      if (active) this.loop();
    });
    if (this.active) this.loop();
  }

  /** A loop of frames from the next one on; a frame after the app came back starts a new run. */
  private loop() {
    this.last = 0;
    const generation = ++this.generation;
    const tick = (now: number) => {
      if (!this.active || generation !== this.generation) return;
      if (this.last) this.gaps.push(now - this.last);
      this.last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  reset() {
    this.gaps = [];
  }

  read(): GapStats {
    return gapStats(this.gaps, this.frameMs);
  }
}

type Request = { url: string; bytes: number; ms: number; status: number };

/** Every `fetch` (Expo's native one) and XMLHttpRequest. Images load natively and are counted there. */
class Network {
  private requests: Request[] = [];
  private installed = false;
  /** The bench host's and the driver's own calls are not the app's. */
  ignored: string[] = [];

  install() {
    if (this.installed) return;
    this.installed = true;
    const record = (request: Request) => {
      if (!this.ignored.some(prefix => request.url.startsWith(prefix))) this.requests.push(request);
    };
    const original = globalThis.fetch;
    const counted: typeof fetch = async (input, init) => {
      const started = Date.now();
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      try {
        const response = await original(input, init);
        record({ url, bytes: Number(response.headers.get('content-length') ?? 0) || 0, ms: Date.now() - started, status: response.status });
        return response;
      } catch (error) {
        record({ url, bytes: 0, ms: Date.now() - started, status: 0 });
        throw error;
      }
    };
    Object.defineProperty(globalThis, 'fetch', { value: counted, writable: true, configurable: true });
    const proto = XMLHttpRequest.prototype;
    const open = proto.open;
    const send = proto.send;
    type Tagged = XMLHttpRequest & { __benchUrl?: string };
    proto.open = function (this: Tagged, ...args: Parameters<XMLHttpRequest['open']>) {
      this.__benchUrl = String(args[1]);
      return open.apply(this, args);
    } as XMLHttpRequest['open'];
    proto.send = function (this: Tagged, body?: Document | XMLHttpRequestBodyInit | null) {
      const started = Date.now();
      this.addEventListener('loadend', () => {
        const length = Number(this.getResponseHeader('content-length') ?? '');
        const response = this.response as { size?: number } | string | null;
        const bytes = Number.isFinite(length) && length > 0 ? length
          : typeof response === 'string' ? response.length : typeof response?.size === 'number' ? response.size : 0;
        record({ url: this.__benchUrl ?? '', bytes, ms: Date.now() - started, status: this.status });
      });
      return send.call(this, body);
    };
  }

  reset() {
    this.requests = [];
  }

  read() {
    const byPath: Record<string, number> = {};
    for (const request of this.requests) {
      const path = request.url.replace(/^https?:\/\/[^/]+/, '').replace(/\?.*$/, '')
        .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, ':id');
      byPath[path] = (byPath[path] ?? 0) + 1;
    }
    return {
      requests: this.requests.length,
      distinctUrls: new Set(this.requests.map(request => request.url)).size,
      bytes: this.requests.reduce((sum, request) => sum + request.bytes, 0),
      failed: this.requests.filter(request => request.status === 0 || request.status >= 400).length,
      byPath: topCounts(byPath, 12),
    };
  }
}

export const jsFrames = new JsFrames();
export const network = new Network();

/** Starts every monitor. Called once, as early as bench mode runs. */
export function startMonitors() {
  Bench?.start();
  jsFrames.start();
  network.install();
}

export type Metrics = {
  wallMs: number;
  frames: FrameStats;
  js: GapStats;
  cpu: { mainMs: number; jsMs: number; processMs: number };
  react: {
    commits: number; renderMs?: number; worstRenderMs?: number; renders: Record<string, number>; mounts: Record<string, number>; totalRenders: number; totalMounts: number;
    /** Commits that rendered and mounted nothing (a frozen screen's Suspense retries, updates that came to nothing). */
    emptyCommits: number;
    /** The window's commits: when each happened from the window's start, what it mounted and rendered. */
    commitLog?: { atMs: number; mounts: number; renders: number }[];
    /** When each watched component first rendered, from the window's start: an album page's songs (`SongListPage`) and sections. */
    marks?: Record<string, number>;
  };
  network: ReturnType<Network['read']>;
  images: { started: number; finished: number };
  memoryMB: number;
};

/** One measured window: everything from `begin()` to `end()`. */
export class Window {
  private started = performance.now();
  private cpu: CpuTimes | undefined;

  constructor() {
    Bench?.resetFrames();
    Bench?.resetImages();
    jsFrames.reset();
    network.reset();
    reactStats()?.reset();
    this.cpu = Bench?.cpuTimes();
    this.started = performance.now();
  }

  end(): Metrics {
    const wallMs = performance.now() - this.started;
    const cpu = Bench?.cpuTimes();
    const react = reactStats();
    const renders = react?.renders ?? {};
    const mounts = react?.mounts ?? {};
    const sum = (counts: Record<string, number>) => Object.values(counts).reduce((total, count) => total + count, 0);
    const images = Bench?.readImages();
    return {
      wallMs: round(wallMs),
      frames: roundAll(Bench?.readFrames() ?? { frames: 0, elapsedMs: wallMs }),
      js: jsFrames.read(),
      cpu: {
        mainMs: round((cpu?.mainMs ?? 0) - (this.cpu?.mainMs ?? 0)),
        jsMs: round((cpu?.jsMs ?? 0) - (this.cpu?.jsMs ?? 0)),
        processMs: round((cpu?.processMs ?? 0) - (this.cpu?.processMs ?? 0)),
      },
      react: {
        commits: react?.commits ?? 0,
        emptyCommits: react?.emptyCommits ?? 0,
        ...(react && react.renderMs > 0 ? { renderMs: round(react.renderMs), worstRenderMs: round(react.worstRenderMs) } : {}),
        totalRenders: sum(renders),
        totalMounts: sum(mounts),
        ...(react?.commitLog ? { commitLog: react.commitLog.map(commit => ({ atMs: round(commit.at - this.started), mounts: commit.mounts, renders: commit.renders })) } : {}),
        ...(react?.marks && Object.keys(react.marks).length
          ? { marks: Object.fromEntries(Object.entries(react.marks).map(([name, at]) => [name, round(at - this.started)])) } : {}),
        renders: topCounts(renders, 25),
        mounts: topCounts(mounts, 15),
      },
      network: network.read(),
      images: { started: images?.started ?? 0, finished: images?.finished ?? 0 },
      memoryMB: round((Bench?.memory() ?? 0) / 1024 / 1024),
    };
  }
}

function roundAll<T extends Record<string, unknown>>(stats: T): T {
  return Object.fromEntries(Object.entries(stats).map(([key, value]) => [key, typeof value === 'number' ? round(value) : value])) as T;
}
