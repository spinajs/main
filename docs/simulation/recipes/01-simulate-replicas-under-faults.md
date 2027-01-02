# Simulate replicas under faults and replay a failing seed

A loop-driven engine (a relay, a scheduler, a workflow runner) runs on several replicas that crash, pause and race each other. `simulate()` runs your replicas under one seeded scheduler with injected faults, checks your invariants as it goes, and reports a failure with the command that replays it exactly.

`@spinajs/simulation` is private in 4.x: it lives in the monorepo and is not published to npm. This recipe is for contributors who change or add a durable engine.

## When to use

- You change an engine's claim, lease, fence or retry logic and want to know whether it still holds when a replica dies between two writes.
- A seed failed in the `simulation` CI job and you want to reproduce it on your machine.
- You add a new engine and want it checked on every pull request, like the `scheduler`, `idempotency`, `outbox` and `workflow` suites.

## What you need

- Packages: `@spinajs/simulation` (workspace only), `@spinajs/durable` for the fault point names
- Node 24.11 or later, a built monorepo (`npm run build`)
- The model behind it: [Simulation](../README.md)

## Steps

1. **Describe the system.** A `SimSystem` lists the actors, the invariants, a `workload` that creates work at the start of each step, and `dispose()`. Each `SimActor` names its replica and has a `tick()` (one pass of the engine loop) and a `restart()` (a new process after a crash).
2. **Call fault points where things can go wrong.** `env.faults.point(name)` does nothing unless a `FaultRule` fires there. A `crash` rule kills the replica at that point, a `delay` rule freezes it for `delayMs` of simulated time.
3. **State what must always hold.** `invariant(name, check)` runs every `checkEvery` steps (10 by default). Pass `{ final: true }` for a check that only makes sense once all work is done. Fail with `ensure(condition, message, details)`.
4. **Wrap it in a `SimSuite`** and run seeds with `runSuite(suite, seed)`.

The example is a toy outbox relay. The `outbox` array stands in for the database, so it outlives every crash. A relay publishes the first unsent row, passes the `outbox.after-publish` point and marks the row sent. The `published-once` invariant claims each row is published exactly once.

```ts sample
import { ensure, invariant, overLimit, runSuite, summaryLine, type FaultRule, type SimActor, type SimEnv, type SimSuite, type SimSystem } from '@spinajs/simulation';

interface OutboxRow {
  id: number;
  sent: boolean;
}

const RELAYS = ['relay-1', 'relay-2'];

const RELAY_FAULTS: FaultRule[] = [
  { point: 'outbox.after-publish', when: { probability: 0.05 }, effect: 'crash' },
  { point: 'outbox.after-publish', when: { probability: 0.05 }, effect: 'delay', delayMs: 30_000 },
];

async function buildRelays(env: SimEnv): Promise<SimSystem> {
  const outbox: OutboxRow[] = [];
  const published: number[] = [];
  let nextId = 1;

  const relay = (name: string): SimActor => ({
    name,
    replica: name,
    tick: async () => {
      const row = outbox.find((r) => !r.sent);
      if (!row) return;
      published.push(row.id);
      await env.faults.point('outbox.after-publish');
      row.sent = true;
    },
    restart: () => Promise.resolve(),
  });

  return {
    actors: RELAYS.map(relay),
    invariants: [
      invariant('published-once', async () => {
        const twice = overLimit(published, String);
        ensure(twice.length === 0, 'a row was published more than once', twice);
      }),
      invariant('every-row-sent', async () => ensure(outbox.every((r) => r.sent), 'a row is still pending'), { final: true }),
    ],
    workload: async (random) => {
      if (random.chance(0.3)) outbox.push({ id: nextId++, sent: false });
    },
    quiesced: async () => outbox.every((r) => r.sent),
    dispose: () => Promise.resolve(),
  };
}

export const RELAY_SUITE: SimSuite = {
  name: 'relay',
  steps: 200,
  options: { faults: RELAY_FAULTS, pausableReplicas: RELAYS },
  build: buildRelays,
};

export async function firstFailingSeed(seeds: number): Promise<number | undefined> {
  for (let seed = 1; seed <= seeds; seed++) {
    const report = await runSuite(RELAY_SUITE, seed);
    console.log(summaryLine(RELAY_SUITE.name, report));
    if (report.failure) return seed;
  }
  return undefined;
}
```

5. **Read the failure.** `firstFailingSeed(10)` stops at the first seed:

```text
relay seed=1 steps=90 faults=1 FAIL published-once at step 90; replay: npm run sim -- --suite relay --seed 1
```

The `SimReport` holds the rest:

| Field | What it holds |
| --- | --- |
| `failure.invariant` | The broken invariant, or `tick:<actor>`, `stuck:<actor>`, `stuck:database`, `stuck:clock`, `background-error`, `workload`, `quiesced`, `build`, `dispose` |
| `failure.error` | The thrown error. An `InvariantViolation` carries the `details` you passed to `ensure()`, here the ids published twice. |
| `failure.step`, `failure.replay` | The step the run stopped at and the replay command |
| `faults` | Every fault hit: `point`, `replica`, simulated time `at`, `effect` |
| `trace` | Every harness decision: `step`, `at`, `actor`, `action` (`tick`, `park`, `resume`, `crash`, `restart`, `down`, `pause`, `frozen`, `idle`) |
| `databaseFile` | The sqlite file kept for inspection, when the suite booted a database |

Here a crash or a 30 s delay after the publish leaves the row unsent, and the next relay publishes it again. The relay is at-least-once, so `published-once` claims too much. The real outbox keeps at-least-once publishing and removes the repeat on the consumer side, see [Handle each event once](../../queue/recipes/06-handle-each-event-once.md).

6. **Replay it.** The same seed gives the same fault hits and the same trace, so a failure is a bug you can debug step by step:

```ts
const first = await runSuite(RELAY_SUITE, 1);
const again = await runSuite(RELAY_SUITE, 1);
// deep-equal: again.faults, again.trace, again.failure.step
```

7. **Register the suite with the CLI.** Put it in `packages/simulation/suites/relay.sim.ts` (suite files import from `'../src/index.js'`) and add it to the registry, under the file's name:

```ts
// packages/simulation/suites/index.ts
export const SUITES: SuiteRegistry = {
  // ...the existing suites
  relay: async () => (await import('./relay.sim.js')).RELAY_SUITE,
};
```

Then run it from the repository root:

```sh
npm run sim -- --suite relay --seed 1                     # replay one seed
npm run sim -- --suite relay --seeds 50 --out sim-reports # seeds 1..50, one JSON report per failing seed
npm run sim -- --all --seeds 8                            # every registered suite
```

A failing seed prints its summary line and its report as JSON, and the process exits with 1. `--steps <n>` overrides the suite's step count; the replay command then carries it too.

## How it works

One step of `simulate()`:

1. `workload(random, step)` runs outside every replica, then the database settles.
2. The harness picks one live, unfrozen actor at random. With `pauseProbability` (0.05) it also freezes a replica from `pausableReplicas` for up to `maxPauseMs` (120 000 ms).
3. A crashed actor restarts with `restartProbability` (0.3) and stays down otherwise. A live one runs `tick()` inside its replica's context.
4. The clock moves forward by up to `maxClockStepMs` (5 000 ms), firing due timers one at a time.
5. Every `checkEvery` steps (10) the non-final invariants run. That is why the failure above lands on step 90.

After the last step comes quiescence: faults are off, frozen replicas thaw, crashed actors restart, and every actor ticks in turn for up to `quiesceRounds` (40) rounds or until `quiesced()` returns `true`. Then every invariant runs, the final ones included. A crash kills the incarnation: its timers are dropped and its parked work rejects with `SimCrash`. See [Replicas](../README.md#replicas) and [Faults](../README.md#faults).

Randomness comes from `env.random` (seeded), fault rules draw from a second stream derived from the seed, and `env.clock` is the only clock. That is what makes a seed replay.

## Variations

- **Run a real engine.** `env.boot()` boots the app of this seed on a shared sqlite file, with `SimClock`, `SimDbTimeSource` and the fault injector registered in DI. Pass `template` so later seeds copy the migrated file instead of migrating again (the boot itself must then not write rows). The `idempotency` suite starts like this:

  ```ts
  await env.boot({ template: 'idempotency', aliases: ['idempotency'], config: { idempotency: { store: 'OrmIdempotencyStore', lease: '30s', sweepBatch: 500 } } });
  const db = env.database.driver;
  const service = await DI.resolve(IdempotencyService);
  ```

  Inside a tick, `currentReplicaId()` returns `<replica>.<incarnation>`, the id an engine instance registers under.
- **Pause inside a tick.** `await env.park(ms)` freezes the calling replica like a GC pause while others run. It is a no-op outside a replica and while quiescing.
- **Target the rules.** `when: 'always'`, `{ probability }` or `{ nth }` (the nth call that reaches this rule). `replica: 'relay-1'` limits a rule to one replica. Rules are tried in order and the first that fires wins.
- **Fail without dying.** The `fail` effect throws `InjectedFailure` and the replica lives on. Catch it in the tick: an uncaught error from a live replica fails the run as `tick:<actor>`. `duplicate` only reports the hit to `env.faults.onDuplicate(listener)`; the suite decides what a duplicate delivery means.
- **Profile a slow suite.** `npm run sim -- --suite <name> --seeds 5 --profile` (or `SIM_PROFILE=1`) prints boot, build, steps, quiescence, checks, settles and shutdown times per seed. A profiled seed replays like an unprofiled one.

## Pitfalls

- **`Math.random()`, `Date.now()` or host timers in a tick.** The seed does not cover them, so a failure does not replay. Use `env.random` and `env.clock`; booted engines get `SimClock` through the `Clock` token.
- **A tick that awaits simulated time** (`env.clock.sleep()`) never resolves, because time moves only between ticks. The run fails as `stuck:<actor>` after `tickTimeoutMs` (15 000 ms of real time). Use `env.park(ms)` or a timer.
- **A new fault point name.** `FaultRule.point` accepts only `FaultPointName` from `@spinajs/durable` and `SuitePointName`. Add the name to the union and call `FaultInjector.point()` in the engine.
- **Races inside one tick are not found.** Replicas interleave only between ticks and settle points, so a missing compare-and-set between a read and the write that depends on it in the same tick passes.
- **A suite file that is not registered.** `npm test -w @spinajs/simulation` checks that every `suites/*.sim.ts` file is in `SUITES` under its file name, then runs 3 smoke seeds and a replay check per suite. The CI legs list their suites in `.github/workflows/build.yml` and `nightly.yml`; add yours there too.

## See also

- [Simulation](../README.md)
- [`@spinajs/durable`](../../durable/README.md): `Clock`, `DbTimeSource` and `FaultInjector`, the seams the simulation replaces
- [Emit with your transaction](../../queue/recipes/05-emit-with-your-transaction.md): the outbox the `outbox` suite checks
- [Test with a fake clock](../../scheduler/recipes/08-test-with-a-fake-clock.md): a unit test of one engine on a fake clock, without replicas
