import type { TrackSummary } from '@squirmy/contracts';
import type { QueryClient } from '@tanstack/react-query';
import { router, type Href } from 'expo-router';
import { Dimensions } from 'react-native';
import Bench from '../../../modules/bench';
import type { Api } from '../../account/AccountProvider';
import { forgetSavedPages } from '../../data/cache';
import type { PlaybackActions } from '../../playback';
import * as finder from './finder';
import type { Gesture, Host, Point } from './host';
import { Window, reactStats, type Metrics } from './monitors';
import { round, settledFrame, type Condition } from './stats';

/** Ids the bench stack's seed wrote for the signed-in user (stack/users.json). */
export type Fixtures = {
  album?: string;
  albumMultiDisc?: string;
  albumHuge?: string;
  albumLyrics?: string;
  artist?: string;
  track?: string;
  playlistBig?: string;
  playlistQueue?: string;
  playlistSmall?: string;
};

export type Phase = Metrics & {
  /** From the step's start to its content rendered and two main-thread frames on time after it. */
  timeToContentMs?: number;
  /**
   * From the step's start to the first frame of the view controller transition it started (a
   * push's zoom): how long a tap waits before anything moves. `transitionMs` is how long the
   * transition ran, `transitionWorstMs` its worst frame interval.
   */
  timeToTransitionMs?: number;
  transitionMs?: number;
  transitionWorstMs?: number;
  /** Components mounted, and rendered, by the commits before the transition's first frame: what a tap waited for. */
  mountsBeforeTransition?: number;
  rendersBeforeTransition?: number;
  /** Settling gave up (20 s): something kept fetching or rendering. */
  settleTimedOut?: boolean;
};

export type SessionAccess = {
  snapshot: () => {
    session: { playing: boolean; current: { trackId: string } | null; stalled?: boolean };
    queue: { queue: readonly unknown[] };
    connection: string;
  };
  positionMs: () => number;
  /** Resolves true once the server has answered every command sent (`command`), or playback has started too (`playback`). */
  settled: (wait: 'command' | 'playback', timeoutMs: number) => Promise<boolean>;
};

export type Deps = {
  queryClient: QueryClient;
  api: Api;
  actions: PlaybackActions;
  session: SessionAccess;
  closePlayer: () => void;
  /** Delivers an `invalidate` message as the server's socket would. */
  serverInvalidate: (keys: readonly (readonly unknown[])[]) => void;
  host: Host;
  fixtures: Fixtures;
  conditions: readonly Condition[];
};

const nextFrame = () => new Promise<number>(resolve => requestAnimationFrame(resolve));
export const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** The window's transition (`FrameStats.transition`) on the step's clock. */
function transitionTimes(metrics: Metrics, start: number): Pick<Phase, 'timeToTransitionMs' | 'transitionMs' | 'transitionWorstMs' | 'mountsBeforeTransition' | 'rendersBeforeTransition'> {
  const transition = metrics.frames.transition;
  if (!Bench || !transition?.startAt) return {};
  // Frame times are CACurrentMediaTime(); performance.now() is another clock.
  const offset = performance.now() - Bench.mediaTime();
  const at = transition.startAt + offset - start;
  // The window's clock starts a moment before the step's.
  const before = (metrics.react.commitLog ?? []).filter(commit => commit.atMs < at);
  return {
    timeToTransitionMs: round(at),
    mountsBeforeTransition: before.reduce((sum, commit) => sum + commit.mounts, 0),
    rendersBeforeTransition: before.reduce((sum, commit) => sum + commit.renders, 0),
    ...(transition.endAt ? { transitionMs: round(transition.endAt - transition.startAt) } : {}),
    ...(transition.worstMs !== undefined ? { transitionWorstMs: round(transition.worstMs) } : {}),
  };
}

/** What a scenario works with: navigation, measured steps, real gestures, the session. */
export class Ctx {
  readonly phases: Record<string, Phase> = {};
  readonly notes: Record<string, unknown> = {};
  readonly find = finder;
  private frameMs = 1000 / 60;

  constructor(readonly deps: Deps) {
    const frames = Bench?.readFrames();
    if (frames?.frameMs) this.frameMs = frames.frameMs;
  }

  get fixtures() { return this.deps.fixtures; }
  get host() { return this.deps.host; }
  get actions() { return this.deps.actions; }
  get api() { return this.deps.api; }
  has(condition: Condition) { return this.deps.conditions.includes(condition); }

  fixture(name: keyof Fixtures): string {
    const id = this.deps.fixtures[name];
    if (!id) throw new Error(`No fixture ${name} for this user (stack/users.json)`);
    return id;
  }

  /**
   * Waits until the step that began at `start` (performance.now()) is done: no query fetching,
   * no React commit that rendered content for `quietMs`, then two main-thread frames on time
   * after the last such commit. Resolves with that frame's time, or null after `timeoutMs`.
   */
  async settle(start: number, { quietMs = 300, timeoutMs = 20_000 } = {}): Promise<number | null> {
    const { queryClient } = this.deps;
    const react = reactStats();
    const deadline = performance.now() + timeoutMs;
    while (performance.now() < deadline) {
      await nextFrame();
      const now = performance.now();
      const last = Math.max(react?.lastContentCommitAt ?? 0, start);
      if (queryClient.isFetching() + queryClient.isMutating() > 0 || now - last < quietMs) continue;
      if (!Bench) return last;
      // A push or sheet still moving is not done: what a page draws once it lands counts too.
      const transition = Bench.readFrames().transition;
      if (transition?.startAt && !transition.endAt) continue;
      // Frame times are CACurrentMediaTime(); performance.now() is another clock.
      const offset = performance.now() - Bench.mediaTime();
      const at = settledFrame(Bench.recentFrames(), last - offset, this.frameMs);
      if (at !== null) return at + offset;
    }
    return null;
  }

  /** Runs `step` as one measured window named `name`; with `settle`, also waits for it to settle and times it. */
  async measure(name: string, step: () => unknown | Promise<unknown>, { settle = true, quietMs }: { settle?: boolean; quietMs?: number } = {}): Promise<Phase> {
    const window = new Window();
    const start = performance.now();
    await step();
    let timeToContentMs: number | undefined;
    let settleTimedOut: boolean | undefined;
    if (settle) {
      const at = await this.settle(start, { quietMs });
      if (at === null) settleTimedOut = true;
      else timeToContentMs = round(at - start);
    }
    const metrics = window.end();
    const phase: Phase = {
      ...metrics, ...(timeToContentMs !== undefined ? { timeToContentMs } : {}), ...(settleTimedOut ? { settleTimedOut } : {}),
      ...transitionTimes(metrics, start),
    };
    let key = name;
    for (let n = 2; key in this.phases; n++) key = `${name}#${n}`;
    this.phases[key] = phase;
    return phase;
  }

  /** Settles without measuring, so the next step starts from a still app. */
  async idle(quietMs = 400) {
    await this.settle(performance.now(), { quietMs });
  }

  /**
   * Forgets the queries whose key mentions any of `parts` (an id, or a key's first part such
   * as `library`), so the next screen that reads them asks the server: the "cold" condition.
   */
  forget(...parts: string[]) {
    // And the pages saved on the device, which an opened page reads back.
    forgetSavedPages(this.forgetInMemory(...parts));
  }

  /**
   * Forgets the queries whose key mentions any of `parts` in memory only: the next screen that
   * reads them finds what is saved on the device, as after a relaunch. Returns the key test.
   */
  forgetInMemory(...parts: string[]) {
    const matches = (queryKey: readonly unknown[]) => {
      const key = JSON.stringify(queryKey);
      return parts.some(part => key.includes(part));
    };
    this.deps.queryClient.removeQueries({ predicate: query => matches(query.queryKey) });
    return matches;
  }

  /** Pushes `href` measured as `name`; with `.warm` it is opened and closed once first, with `.cold` its data is forgotten first. */
  async open(href: Href, { name = 'open', forget = [] as string[] } = {}): Promise<Phase> {
    if (this.has('warm')) {
      router.push(href);
      await this.idle();
      router.back();
      await this.idle();
    } else if (forget.length) {
      this.forget(...forget);
    }
    return this.measure(name, () => router.push(href));
  }

  back(name = 'back') {
    return this.measure(name, () => router.back());
  }

  /** Switches tabs (expo-router's tab routes). */
  tab(tab: 'home' | 'library' | 'search') {
    router.navigate(`/(tabs)/(${tab})` as Href);
  }

  get screen() {
    return Dimensions.get('window');
  }

  gesture(gesture: Gesture) {
    return this.deps.host.gesture(gesture);
  }

  tap(at: Point) {
    return this.gesture({ kind: 'tap', at });
  }

  /**
   * `count` real flings, each `distance` points in `seconds` (a fixed velocity, about 4,800 pt/s
   * by default), `pauseMs` apart so each one's deceleration is part of the window.
   */
  async fling(name: string, {
    direction = 'up', count = 5, at, distance, seconds = 0.08, pauseMs = 1300,
  }: { direction?: 'up' | 'down' | 'left' | 'right'; count?: number; at?: Point; distance?: number; seconds?: number; pauseMs?: number } = {}) {
    const { width, height } = this.screen;
    const vertical = direction === 'up' || direction === 'down';
    const length = distance ?? (vertical ? height * 0.44 : width * 0.6);
    const centre = at ?? { x: width / 2, y: height * 0.5 };
    const sign = direction === 'up' || direction === 'left' ? -1 : 1;
    const from = vertical ? { x: centre.x, y: centre.y - (sign * length) / 2 } : { x: centre.x - (sign * length) / 2, y: centre.y };
    const to = vertical ? { x: centre.x, y: centre.y + (sign * length) / 2 } : { x: centre.x + (sign * length) / 2, y: centre.y };
    return this.measure(name, async () => {
      for (let index = 0; index < count; index++) {
        await this.gesture({ kind: 'drag', from, to, seconds });
        await wait(pauseMs);
      }
    }, { settle: false });
  }

  /** Loads the queue fixture (synced-lyrics songs first) and starts it here; resolves once the position moves. */
  async startQueue({ play = true }: { play?: boolean } = {}) {
    const { session } = this.deps;
    const queueId = this.fixture('playlistQueue');
    const current = session.snapshot().session.current;
    const playlist = await this.deps.api.userdata.playlist(queueId);
    const tracks: TrackSummary[] = playlist.items.map(item => item.track);
    if (current?.trackId !== tracks[0]?.id || session.snapshot().queue.queue.length < 100) {
      this.deps.actions.playHere(tracks, { start: 0, context: { type: 'playlist', id: queueId, title: playlist.name } });
    } else if (play && !session.snapshot().session.playing) {
      this.deps.actions.resumeHere();
    }
    if (!play) {
      await this.until(() => session.snapshot().session.current !== null, 15_000, 'a current song');
      this.deps.actions.pause();
      await this.until(() => !session.snapshot().session.playing, 10_000, 'pause');
      return;
    }
    await this.until(() => session.snapshot().session.playing, 15_000, 'playback to start');
    const before = session.positionMs();
    await this.until(() => session.positionMs() > before + 500, 20_000, 'the position to move');
  }

  async until(check: () => boolean, timeoutMs: number, what: string) {
    const deadline = Date.now() + timeoutMs;
    while (!check()) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
      await wait(100);
    }
  }

  /** Leaves Now Playing, sheets and pushed pages, and goes to Home. */
  async reset() {
    this.deps.closePlayer();
    if (router.canDismiss()) router.dismissAll();
    this.tab('home');
    await this.idle();
  }
}
