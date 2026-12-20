import 'mocha';
import { expect } from 'chai';
import { ensure, invariant, resolveOptions, runInContext, simulate, type FaultRule, type SimActor, type SimEnv, type SimSystem } from '../src/index.js';

const RULES: FaultRule[] = [
  { point: 'outbox.after-insert', when: { probability: 0.1 }, effect: 'crash' },
  { point: 'outbox.before-mark', when: { probability: 0.1 }, effect: 'delay', delayMs: 3_000 },
];

/** Three replicas that touch both fault points, park at random and keep a heartbeat timer per incarnation. */
function toy(env: SimEnv, log: string[]): SimSystem {
  const ticks = new Map<string, number>();
  const actor = (name: string): SimActor => ({
    name,
    replica: name,
    tick: async () => {
      await env.faults.point('outbox.after-insert');
      log.push(`${name}:${env.clock.now()}`);
      if (env.random.chance(0.2)) await env.park(7_000);
      await env.faults.point('outbox.before-mark');
      ticks.set(name, (ticks.get(name) ?? 0) + 1);
    },
    restart: async () => {
      env.clock.setInterval(() => log.push(`${name}:beat:${env.clock.now()}`), 2_000);
    },
  });
  return {
    actors: ['a', 'b', 'c'].map(actor),
    invariants: [invariant('ticks-counted', async () => ensure([...ticks.values()].every((n) => n > 0), 'a tick counter went missing'))],
    workload: async (random, step) => {
      if (step % 7 === 0) log.push(`w:${random.int(100)}`);
    },
    dispose: () => Promise.resolve(),
  };
}

async function runToy(seed: number) {
  const log: string[] = [];
  const report = await simulate((env) => Promise.resolve(toy(env, log)), { seed, steps: 300, faults: RULES, pausableReplicas: ['a', 'b', 'c'], suite: 'toy' });
  return { report, log };
}

const single = (tick: (env: SimEnv) => Promise<void>, extra: SimSystem['invariants'] = []) => (env: SimEnv): Promise<SimSystem> =>
  Promise.resolve({ actors: [{ name: 'a', replica: 'a', tick: () => tick(env), restart: () => Promise.resolve() }], invariants: extra, workload: () => Promise.resolve(), dispose: () => Promise.resolve() });

describe('simulate', () => {
  it('replays a seed identically: same fault hits, same step trace, same system log', async () => {
    const first = await runToy(11);
    const second = await runToy(11);
    expect(first.report.failure).to.equal(undefined);
    expect(second.report.faults).to.deep.equal(first.report.faults);
    expect(second.report.trace).to.deep.equal(first.report.trace);
    expect(second.log).to.deep.equal(first.log);
    expect(first.report.faults.length).to.be.greaterThan(0);
    const actions = new Set(first.report.trace.map((t) => t.action));
    for (const action of ['tick', 'crash', 'restart', 'park', 'resume', 'pause'] as const) expect(actions.has(action), action).to.equal(true);
  });

  it('diverges for two different seeds', async () => {
    const a = await runToy(11);
    const b = await runToy(12);
    expect(b.report.trace).not.to.deep.equal(a.report.trace);
    expect(b.report.faults).not.to.deep.equal(a.report.faults);
  });

  it('reports a broken invariant with the step and the replay command', async () => {
    let ticks = 0;
    const report = await simulate(
      single(
        async () => void ticks++,
        [invariant('too-many-ticks', async () => ensure(ticks < 25, `ticked ${ticks} times`))],
      ),
      { seed: 3, steps: 100, faults: [], suite: 'toy' },
    );
    expect(report.failure?.invariant).to.equal('too-many-ticks');
    expect(report.failure?.step).to.equal(30);
    expect(report.failure?.replay).to.equal('npm run sim -- --suite toy --seed 3');
    expect((report.failure?.error as Error).message).to.equal('ticked 30 times');
  });

  it('fails the run when a tick throws an ordinary error', async () => {
    const report = await simulate(
      single(() => Promise.reject(new Error('boom'))),
      { seed: 1, steps: 5, faults: [] },
    );
    expect(report.failure?.invariant).to.equal('tick:a');
    expect((report.failure?.error as Error).message).to.equal('boom');
  });

  it('fails a tick that waits on simulated time as stuck', async () => {
    const report = await simulate(
      single((env) => env.clock.sleep(1_000)),
      { seed: 1, steps: 5, faults: [], tickTimeoutMs: 200 },
    );
    expect(report.failure?.invariant).to.equal('stuck:a');
  });

  it('resumes a parked tick only after its delay has passed', async () => {
    const waited: number[] = [];
    const report = await simulate(
      single(async (env) => {
        if (env.quiescing) return;
        const t0 = env.clock.now();
        await env.park(10_000);
        waited.push(env.clock.now() - t0);
      }),
      { seed: 4, steps: 20, faults: [], pauseProbability: 0 },
    );
    expect(report.failure).to.equal(undefined);
    expect(waited.length).to.be.greaterThan(0);
    expect(Math.min(...waited)).to.be.at.least(10_000);
    expect(report.trace.some((t) => t.action === 'park')).to.equal(true);
    expect(report.trace.some((t) => t.action === 'resume')).to.equal(true);
  });

  it('restarts crashed actors in quiescence and checks final invariants there', async () => {
    let ticks = 0;
    const report = await simulate(
      single(
        async (env) => {
          await env.faults.point('outbox.after-insert');
          ticks++;
        },
        [invariant('ticked-after-quiescence', async () => ensure(ticks > 0, 'never ticked'), { final: true })],
      ),
      { seed: 5, steps: 30, faults: [{ point: 'outbox.after-insert', when: 'always', effect: 'crash' }], restartProbability: 1 },
    );
    expect(report.failure).to.equal(undefined);
    expect(ticks).to.be.greaterThan(0);
    expect(report.trace.filter((t) => t.action === 'restart').length).to.be.greaterThan(0);
  });

  it('keeps the crash of parked timer work inside a failing run', async () => {
    // mocha swallows unhandled rejections, so a leak shows up as one that arrives after simulate() returned
    const late: unknown[] = [];
    let returned = false;
    const collect = (reason: unknown) => void (returned && late.push(reason));
    const before = process.listenerCount('unhandledRejection');
    process.on('unhandledRejection', collect);
    try {
      const report = await simulate(
        (env) =>
          single(() => Promise.resolve(), [invariant('fails', async () => ensure(false, 'on purpose'))])(env).then((system): SimSystem => ({
            ...system,
            workload: async (_random, step) => {
              if (step === 0) runInContext(env.replicas.context('a'), () => env.clock.setTimeout(() => void env.park(1_000_000), 10));
            },
          })),
        { seed: 1, steps: 20, faults: [] },
      );
      returned = true;
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(report.failure?.invariant).to.equal('fails');
      expect(late).to.deep.equal([]);
    } finally {
      process.off('unhandledRejection', collect);
    }
    expect(process.listenerCount('unhandledRejection')).to.equal(before);
  });

  it('traps the crash of parked timer work that surfaces while the system disposes', async () => {
    const before = process.listeners('unhandledRejection');
    const escaped: unknown[] = [];
    // the trap is the only listener simulate() adds; a rejection reported without it reached the process
    const watch = (reason: unknown) => {
      if (!process.listeners('unhandledRejection').some((l) => l !== watch && !before.includes(l))) escaped.push(reason);
    };
    process.on('unhandledRejection', watch);
    try {
      let stop = (): void => undefined;
      const stopped = new Promise<void>((resolve) => (stop = resolve));
      const report = await simulate(
        (env) =>
          single(() => Promise.resolve(), [invariant('fails', async () => ensure(false, 'on purpose'))])(env).then((system): SimSystem => ({
            ...system,
            workload: async (_random, step) => {
              if (step !== 0) return;
              // a worker loop that re-raises its crash only once dispose has stopped it
              const worker = async () => {
                try {
                  await env.park(1_000_000);
                } catch (crash) {
                  await stopped;
                  throw crash;
                }
              };
              runInContext(env.replicas.context('a'), () => env.clock.setTimeout(() => void worker(), 10));
            },
            dispose: async () => stop(),
          })),
        { seed: 1, steps: 20, faults: [] },
      );
      await new Promise((resolve) => setImmediate(resolve));
      expect(report.failure?.invariant).to.equal('fails');
      expect(escaped).to.deep.equal([]);
    } finally {
      process.off('unhandledRejection', watch);
    }
  });

  it('reports a dispose that throws as a failure', async () => {
    const report = await simulate(
      (env) => single(() => Promise.resolve())(env).then((system) => ({ ...system, dispose: () => Promise.reject(new Error('dispose broke')) })),
      { seed: 1, steps: 3, faults: [] },
    );
    expect(report.failure?.invariant).to.equal('dispose');
    expect((report.failure?.error as Error).message).to.equal('dispose broke');
  });

  it('picks an actor again after its replica crashed while the tick was parked', async () => {
    let armed = true;
    const steps = 40;
    const report = await simulate(
      single(async (env) => {
        if (!armed || env.quiescing) return;
        armed = false;
        // a background branch of the same incarnation crashes it while the tick is parked
        void new Promise((resolve) => setImmediate(resolve)).then(() => env.faults.point('outbox.after-insert')).catch(() => undefined);
        await env.park(1_000);
      }),
      { seed: 2, steps, faults: [{ point: 'outbox.after-insert', when: 'always', effect: 'crash' }], restartProbability: 1 },
    );
    expect(report.failure).to.equal(undefined);
    expect(report.trace.some((t) => t.action === 'crash')).to.equal(true);
    expect(report.trace.some((t) => t.action === 'restart' && t.step < steps)).to.equal(true);
  });

  it('fails a zero-delay timer chain as a stuck clock', async () => {
    const report = await simulate(
      single(async (env) => {
        const again = (): void => void env.clock.setTimeout(again, 0);
        again();
      }),
      { seed: 1, steps: 3, faults: [] },
    );
    expect(report.failure?.invariant).to.equal('stuck:clock');
  });

  it('labels errors from the workload and from quiesced()', async () => {
    const failing = (patch: Partial<SimSystem>) => (env: SimEnv) => single(() => Promise.resolve())(env).then((system) => ({ ...system, ...patch }));
    const workload = await simulate(failing({ workload: () => Promise.reject(new Error('no work')) }), { seed: 1, steps: 3, faults: [] });
    const quiesced = await simulate(failing({ quiesced: () => Promise.reject(new Error('no quiet')) }), { seed: 1, steps: 3, faults: [] });
    expect(workload.failure?.invariant).to.equal('workload');
    expect(quiesced.failure?.invariant).to.equal('quiesced');
  });

  it('keeps defaults for undefined options and rejects bad counts', () => {
    expect(resolveOptions({ seed: 1, steps: 1, faults: [], maxPauseMs: undefined }).maxPauseMs).to.equal(120_000);
    expect(() => resolveOptions({ seed: 1, steps: 1, faults: [], checkEvery: 0 })).to.throw(RangeError);
    expect(() => resolveOptions({ seed: 1, steps: 1, faults: [], maxPauseMs: 1.5 })).to.throw(RangeError);
  });
});
