// Runs in a fresh node process (see database.test.ts): the log's process handlers would end the mocha process.
import { ensure, invariant, runInContext, simulate } from '../../src/index.js';
import './probe-migration.js';

const report = await simulate(
  async (env) => {
    await env.boot({ config: {}, aliases: ['simprobe'] });
    return {
      actors: [{ name: 'a', replica: 'a', tick: () => Promise.resolve(), restart: () => Promise.resolve() }],
      invariants: [invariant('fails', async () => ensure(false, 'on purpose'))],
      workload: async (_random, step) => {
        if (step === 0) runInContext(env.replicas.context('a'), () => env.clock.setTimeout(() => void env.park(1_000_000), 10));
      },
      dispose: () => Promise.resolve(),
    };
  },
  { seed: 1, steps: 20, faults: [] },
);
process.stdout.write(`__PROBE__returned:${report.failure?.invariant}__PROBE__\n`);
process.exit(0);
