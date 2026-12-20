import { createEnv, type SimEnv } from './env.js';
import type { FaultHit, FaultRule } from './faults.js';
import { Harness } from './harness.js';
import type { SimInvariant } from './invariants.js';
import { Profiler, type SimProfile } from './profile.js';
import type { SimRandom } from './random.js';

export interface SimActor {
  name: string;
  replica: string;
  tick(): Promise<void>;
  /** Starts a new incarnation after a crash; runs in the new incarnation's context. */
  restart(): Promise<void>;
}

export interface SimSystem {
  actors: SimActor[];
  invariants: SimInvariant[];
  /** Runs outside every replica at the start of each step, eg. to start workflow instances. */
  workload(random: SimRandom, step: number): Promise<void>;
  /** Ends the quiescence phase early once it returns true. */
  quiesced?(): Promise<boolean>;
  dispose(): Promise<void>;
}

export interface SimulationOptions {
  seed: number;
  steps: number;
  faults: FaultRule[];
  pausableReplicas?: string[];
  maxClockStepMs?: number;
  /** Suite name used in the replay command of a failure. */
  suite?: string;
  checkEvery?: number;
  restartProbability?: number;
  pauseProbability?: number;
  maxPauseMs?: number;
  quiesceRounds?: number;
  /** Real milliseconds a tick may take before the run fails as stuck. */
  tickTimeoutMs?: number;
  /** Wall-clock time per phase in `SimReport.profile`; off by default. */
  profile?: boolean;
}

export type ResolvedSimulationOptions = Required<SimulationOptions>;

export type SimTraceAction = 'tick' | 'park' | 'resume' | 'crash' | 'restart' | 'down' | 'pause' | 'frozen' | 'idle';

export interface SimTraceEntry {
  step: number;
  at: number;
  actor: string;
  action: SimTraceAction;
}

export interface SimFailure {
  invariant: string;
  error: unknown;
  step: number;
  replay: string;
}

export interface SimReport {
  seed: number;
  steps: number;
  faults: FaultHit[];
  trace: SimTraceEntry[];
  failure?: SimFailure;
  /** The database file kept for inspection after a failure. */
  databaseFile?: string;
  profile?: SimProfile;
}

export function resolveOptions(o: SimulationOptions): ResolvedSimulationOptions {
  const given = Object.fromEntries(Object.entries(o).filter(([, value]) => value !== undefined)) as SimulationOptions;
  const resolved: ResolvedSimulationOptions = {
    pausableReplicas: [],
    maxClockStepMs: 5_000,
    suite: 'unnamed',
    checkEvery: 10,
    restartProbability: 0.3,
    pauseProbability: 0.05,
    maxPauseMs: 120_000,
    quiesceRounds: 40,
    tickTimeoutMs: 15_000,
    profile: false,
    ...given,
  };
  positiveInteger('maxPauseMs', resolved.maxPauseMs);
  positiveInteger('checkEvery', resolved.checkEvery);
  return resolved;
}

function positiveInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 1) throw new RangeError(`simulate: ${name} must be a positive integer, got ${value}`);
}

export async function simulate(build: (env: SimEnv) => Promise<SimSystem>, options: SimulationOptions): Promise<SimReport> {
  const o = resolveOptions(options);
  const profiler = new Profiler(o.profile);
  const env = createEnv(o, profiler);
  const report: SimReport = { seed: o.seed, steps: 0, faults: env.faults.hits, trace: [] };
  const harness = new Harness(env, o, report, profiler);
  const release = harness.trapRejections();
  let system: SimSystem | undefined;
  try {
    system = await profiler.time('buildMs', () => build(env));
    await harness.run(system);
  } catch (error) {
    report.failure = harness.failureOf(error);
  } finally {
    try {
      await profiler.time('shutdownMs', () => harness.shutdown(system));
    } finally {
      // node reports a rejection only once the current microtask queue drains, and the end of shutdown runs in that drain
      await new Promise((resolve) => setImmediate(resolve));
      release();
    }
  }
  const profile = profiler.result();
  if (profile) report.profile = profile;
  return report;
}
