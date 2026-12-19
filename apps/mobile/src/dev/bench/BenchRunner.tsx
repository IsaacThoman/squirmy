import type { AuthResponse } from '@squirmy/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import Bench, { type DeviceInfo } from '../../../modules/bench';
import { useAccount } from '../../account/AccountProvider';
import { useRealtime } from '../../data/realtime';
import { findServer } from '../../account/server';
import { usePlaybackActions, useSessionRuntime } from '../../playback';
import { usePlayerTransition } from '../../player/transition';
import { catalogueEntry } from './catalogue';
import { Ctx, wait, type Deps, type Fixtures, type Phase } from './context';
import { Host } from './host';
import { bundleStart, network, startMonitors, Window } from './monitors';
import { scenarios } from './scenarios';
import { parseScenario, round } from './stats';

/**
 * Bench mode's runner (bench builds only; see `docs/architecture.md`). It reads the launch
 * environment, signs in with the token it was given, then runs the named scenarios one after
 * another and writes a JSON result for each to Documents/bench/<run>/ (and to the bench host).
 */
type BenchEnv = {
  server?: string;
  user?: string;
  token?: string;
  scenarios: string[];
  run: string;
  rep: number;
  label: string;
  host: string | null;
  /** The gesture driver's loopback address on a phone (see Host). */
  driver: string | null;
  fixtures: Fixtures;
};

function readEnv(): BenchEnv {
  const env = Bench?.environment() ?? {};
  let fixtures: Fixtures = {};
  try {
    fixtures = JSON.parse(env.SQUIRMY_BENCH_FIXTURES ?? '{}') as Fixtures;
  } catch {
    // Left empty: scenarios that need a fixture say so.
  }
  return {
    server: env.SQUIRMY_BENCH_SERVER,
    user: env.SQUIRMY_BENCH_USER,
    token: env.SQUIRMY_BENCH_TOKEN,
    scenarios: (env.SQUIRMY_BENCH_SCENARIOS ?? '').split(',').map(name => name.trim()).filter(Boolean),
    run: env.SQUIRMY_BENCH_RUN ?? `run-${Date.now()}`,
    rep: Number(env.SQUIRMY_BENCH_REP ?? 0),
    label: env.SQUIRMY_BENCH_LABEL ?? '',
    host: env.SQUIRMY_BENCH_HOST ?? null,
    driver: env.SQUIRMY_BENCH_DRIVER ?? null,
    fixtures,
  };
}

/** From when the JavaScript started until Home settled after launch. */
let launchWindow: Window | null = null;
let launchStart = 0;

export function BenchRunner() {
  const [env] = useState(() => {
    startMonitors();
    launchWindow = new Window();
    launchStart = performance.now();
    return readEnv();
  });
  const account = useAccount();
  const queryClient = useQueryClient();
  const actions = usePlaybackActions();
  const session = useSessionRuntime();
  const { close } = usePlayerTransition();
  const { socket } = useRealtime();
  const latest = useRef({ account, actions, session, close, socket });
  latest.current = { account, actions, session, close, socket };
  const started = useRef(false);
  const signingIn = useRef(false);
  // Bumped after a sign-in step that changed something, so the next step runs even when the
  // account's state changed while the previous step was still in flight.
  const [stepped, setStepped] = useState(0);

  // Signs in as the bench user with its token: no screens, no password, no rate limit.
  const { state, accounts } = account;
  useEffect(() => {
    const { server, user, token } = env;
    if (!server || !user || !token || signingIn.current) return;
    const same = (url: string) => url.replace(/\/+$/, '') === server.replace(/\/+$/, '');
    const step = async (): Promise<boolean> => {
      if (state.status === 'restoring') return false;
      if (state.status === 'signedIn') {
        if (state.user.username === user && same(state.server.url)) return false;
        const saved = accounts.find(choice => choice.user.username === user && same(choice.server.url) && choice.signedIn);
        if (saved) await account.switchTo(saved.key);
        else account.addAccount();
        return true;
      }
      if (state.status === 'connect' || (state.status === 'signIn' && !same(state.server.url))) {
        account.connect(await findServer(server));
        return true;
      }
      const response = await fetch(`${server.replace(/\/+$/, '')}/api/v1/auth/me`, { headers: { authorization: `Bearer ${token}` } });
      if (!response.ok) throw new Error(`The bench token was refused (${response.status})`);
      const me = await response.json() as AuthResponse['user'];
      await account.acceptTvSession({ token, user: me });
      return true;
    };
    signingIn.current = true;
    step().then(acted => {
      signingIn.current = false;
      if (acted) setStepped(count => count + 1);
    }, error => {
      signingIn.current = false;
      console.warn('[bench] sign-in', error);
    });
  }, [account, accounts, env, state, stepped]);

  // The bench user on the bench server: a restored account of the same name on another server
  // (the other side of an A/B, installed over this one) must not start the run.
  const sameServer = (url: string) => !env.server || url.replace(/\/+$/, '') === env.server.replace(/\/+$/, '');
  const signedIn = state.status === 'signedIn' && (!env.user || state.user.username === env.user) && sameServer(state.server.url);
  const api = account.api;
  useEffect(() => {
    if (!signedIn || !api || !session || started.current || !env.scenarios.length) return;
    started.current = true;
    const host = new Host(env.host, env.driver);
    network.ignored = [env.host, env.driver].filter((url): url is string => Boolean(url));
    void runAll(env, host, () => ({
      queryClient, api, actions: latest.current.actions, closePlayer: latest.current.close,
      // As if the server sent it: the socket's own `invalidate` handlers run.
      serverInvalidate: keys => latest.current.socket?.listeners('invalidate').forEach(listener => listener({ keys })),
      session: latest.current.session!, host, fixtures: env.fixtures, conditions: [],
    }));
  }, [api, env, queryClient, session, signedIn]);

  return null;
}

type Result = {
  scenario: string;
  base: string;
  conditions: string[];
  run: string;
  rep: number;
  label: string;
  bundle: string;
  user: string | undefined;
  platform: string;
  /** At the scenario's start; `thermalEnd` is the heat at its end (a phone slows down when hot). */
  device?: DeviceInfo & { thermalEnd?: string };
  startedAt: string;
  launch?: Record<string, number | null>;
  phases: Record<string, Phase>;
  notes: Record<string, unknown>;
  error?: string;
  memoryMB: number;
};

async function runAll(env: BenchEnv, host: Host, deps: () => Omit<Deps, 'conditions'> & { conditions: never[] }) {
  // Launch: Home settled for the first time after the process started.
  const first = new Ctx(deps());
  // When the session first answers: its socket's messages wait for nothing else.
  let onlineAt: number | null = null;
  const watchOnline = setInterval(() => {
    if (deps().session.snapshot().connection !== 'online') return;
    onlineAt = performance.now();
    clearInterval(watchOnline);
  }, 5);
  const settledAt = await first.settle(launchStart, { quietMs: 500, timeoutMs: 60_000 });
  const launchPhase = launchWindow?.end();
  const toEpoch = (at: number) => Date.now() - (performance.now() - at);
  const processStart = Bench?.processStart() ?? 0;
  const nativeMarks = Bench?.launchMarks?.() ?? {};
  const benchMarks = (globalThis as { __squirmyBenchLaunchMarks?: Record<string, number> }).__squirmyBenchLaunchMarks ?? {};
  const images = Bench?.readImages();
  const launch = {
    processToDyldConstructorMs: nativeMarks.dyldConstructorAt ? round(nativeMarks.dyldConstructorAt - processStart) : null,
    processToDidFinishLaunchingMs: nativeMarks.didFinishLaunchingAt ? round(nativeMarks.didFinishLaunchingAt - processStart) : null,
    processToNativeModulesMs: nativeMarks.moduleCreateAt ? round(nativeMarks.moduleCreateAt - processStart) : null,
    processToJsMs: round(bundleStart() - processStart),
    jsBundleEvalMs: benchMarks.rootEvalAt ? round(benchMarks.rootEvalAt - bundleStart()) : null,
    processToSplashHideMs: benchMarks.splashHideAt ? round(benchMarks.splashHideAt - processStart) : null,
    jsToSplashHideMs: benchMarks.splashHideAt ? round(benchMarks.splashHideAt - bundleStart()) : null,
    processToHomeMs: settledAt === null ? null : round(toEpoch(settledAt) - processStart),
    jsToHomeMs: settledAt === null ? null : round(toEpoch(settledAt) - bundleStart()),
    processToFirstArtworkMs: images?.firstFinishedAt ? round(images.firstFinishedAt - processStart) : null,
    jsToOnlineMs: onlineAt === null ? null : round(toEpoch(onlineAt) - bundleStart()),
  };
  clearInterval(watchOnline);
  host.log(`launch ${JSON.stringify(launch)}`);

  for (const [index, scenario] of env.scenarios.entries()) {
    const { base, conditions } = parseScenario(scenario);
    const ctx = new Ctx({ ...deps(), conditions });
    const result: Result = {
      scenario, base, conditions, run: env.run, rep: env.rep, label: env.label,
      bundle: process.env.EXPO_PUBLIC_SQUIRMY_BENCH_COMMIT ?? '', user: env.user,
      platform: `${Platform.OS} ${String(Platform.Version)}`, device: Bench?.device(), startedAt: new Date().toISOString(),
      phases: {}, notes: ctx.notes, memoryMB: 0,
    };
    try {
      const entry = catalogueEntry(base);
      const run = scenarios[base];
      if (!entry || !run) throw new Error(`Unknown scenario ${base}`);
      if (entry.driver && !host.available) throw new Error('Needs the bench host and gesture driver');
      if (entry.launch) {
        if (index > 0) throw new Error('A launch scenario must come first');
        result.launch = launch;
        if (launchPhase) ctx.phases.launch = { ...launchPhase, ...(launch.jsToHomeMs !== null ? { timeToContentMs: launch.jsToHomeMs } : {}) };
      } else {
        if (index > 0) await ctx.reset();
        await prepare(ctx, conditions);
      }
      await run(ctx);
    } catch (error) {
      result.error = error instanceof Error ? `${error.message}` : String(error);
    }
    result.phases = ctx.phases;
    if (result.device) result.device.thermalEnd = Bench?.device().thermal;
    result.memoryMB = round((Bench?.memory() ?? 0) / 1024 / 1024);
    await save(env, host, `${scenario}.json`, result);
  }
  // Quiet again before the host stops the app.
  if (deps().session.snapshot().session.playing) deps().actions.pause();
  await save(env, host, 'done.json', { run: env.run, rep: env.rep, scenarios: env.scenarios, finishedAt: new Date().toISOString() });
}

/** Puts the session as the conditions ask: playing, or paused with the mini-player (the default), or nothing at all. */
async function prepare(ctx: Ctx, conditions: readonly string[]) {
  if (conditions.includes('nosong')) {
    if (ctx.deps.session.snapshot().session.current) throw new Error('.nosong needs a user whose session has no song yet (nosongN)');
  } else if (ctx.fixtures.playlistQueue) {
    await ctx.startQueue({ play: conditions.includes('playing') });
  }
  await ctx.idle(500);
  await wait(300);
}

async function save(env: BenchEnv, host: Host, name: string, body: unknown) {
  const json = JSON.stringify(body, null, 1);
  try {
    Bench?.writeFile(`${env.run}/${name}`, json);
  } catch (error) {
    console.warn('[bench] write', error);
  }
  await host.post(name === 'done.json' ? '/done' : '/results', body).catch(error => console.warn('[bench] host', error));
}
