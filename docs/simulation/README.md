# Simulation

`@spinajs/simulation` runs the loop-driven engines under a seeded scheduler. A seed fixes three things:

- **Time:** `SimClock` is the only `Clock` in the app. Timers fire only when the harness moves time, one at a time.
- **Randomness:** `SimRandom` (xoshiro128**, seeded through splitmix32) makes every random choice, both the harness's and the suites'. Fault rules draw from a second stream derived from the seed, so editing the rules does not reshuffle the harness.
- **Order:** exactly one piece of replica code runs at a time: a tick, a resumed pause, or the work one timer started.

## Replicas

A replica is a name plus an incarnation. The harness runs each tick inside an `AsyncLocalStorage` context that
names the replica. Timers, fault points and database statements read that context. A crash kills the incarnation:
its timers are dropped, its statements are rejected, and its pending COMMIT becomes a ROLLBACK. A restart
creates a new incarnation, and engines register it under the replica id `<name>.<incarnation>`. An engine whose
loop runs in `inRootContext()` of `@spinajs/durable` leaves that context, so its suite has to enter the replica again
for each tick, as `SimScheduler` in `suites/scheduler.sim.ts` does.

All replicas share one sqlite file (`os.tmpdir()/spinajs-sim-<seed>-<random>/sim.sqlite`) through one driver,
whose handle runs statements one at a time in the order they were issued. A dead incarnation cannot begin a
transaction, and a transaction whose COMMIT became a ROLLBACK rejects with `SimCrash`. The file is deleted
when a seed passes. When a seed fails, the file is kept and the report and summary line name it, for the first
20 failing seeds of a process (`SIM_KEEP_DBS` changes the limit).

A suite that passes `template` to `boot()` gets a copy of the database as it was right after the first boot of
that template and the same aliases, so the boot itself must not write rows.

## Faults

Production code calls `FaultInjector.point(name)` at the points listed in `FaultPointName`. Outside a simulation
that is `NoFaults`, a no-op. A rule fires `always`, with a `probability`, or on the `nth` call. Its effect is one of:

- `crash`: the replica dies at that point.
- `delay`: the replica is frozen for `delayMs`, like a GC pause that lets its leases expire. Inside a database
  transaction the pause is deferred until the outermost transaction has ended, because a frozen transaction would
  hold the only sqlite writer; a transactional step gets no mid-step pause.
- `duplicate`: the suite delivers the last message a second time.
- `fail`: an ordinary error at that point (`InjectedFailure`); the replica lives on. Suites call their own points for it (`SuitePointName`), around the work they simulate, such as a handler that fails after its side effect.

A rule may also name a point that starts with `test.` (a `SuitePointName`). No production code calls such a point:
a test double does, at a seam of the code under test, as the query cache's fault suite does with
`test.cache.deliver` and `test.cache.publish` (`docs/cache-orm/04-guarantees.md`).

## Running

    npm run sim -- --suite <name> --seed <n>               # replay one seed
    npm run sim -- --suite <name> --seeds 8 --out sim-reports   # what each CI leg runs (the workflow leg: --seeds 1)
    npm test -w @spinajs/simulation                        # 3 smoke seeds per suite (1 for workflow) plus a replay check; SIM_SEEDS=50 for more

A failing seed prints its report, which includes the replay command, and exits with 1. `--out` is resolved
against the directory `npm run sim` was started in. A seed whose database work never settles fails as
`stuck:database`.

Replicas interleave only between settle points, never inside one `tickOnce()`, so a compare-and-set guard that
is missing between a read and the write that depends on it is not found by the simulation.

The `scheduler` suite calls `tickOnce()` during the steps, so the seed decides who ticks when, and starts the real
scheduler loops for quiescence: a loop also wakes when a run ends and when an occurrence is due, which is what gives
a freed schedule lease to a waiting retry before the next occurrence takes it.

## Profiling

`npm run sim -- --suite <name> --seeds <n> --profile` (or `SIM_PROFILE=1`) prints, per seed, the wall-clock time of
the app boot (and whether the database came from migrations or from the template copy), the rest of the suite's
build, the step loop, quiescence, invariant checks, database settles (with their count) and shutdown, and the number
of ticks. The times are exclusive: a settle inside the step loop counts as settle, not as steps, so the phases add up
to the seed's total. Profiles are not part of the trace, so a profiled seed replays exactly like an unprofiled one.

## Suites

| Suite | Actors | Faults | Invariants |
|---|---|---|---|
| `scheduler` | 3 scheduler replicas ticking one 10 s schedule whose runs sleep 1–21 s and sometimes pause past the lease | crash or 35 s delay at `scheduler.lease-renew`, pause up to 90 s | each occurrence fired once; no finished outcome rewritten and no attempt handed to another owner (sqlite triggers log every such write), every effect under the lease holder; finished runs agree with their attempts; no run left unfinished; at least one run succeeded |
| `idempotency` | 3 callers sharing 3 keys on the ORM store; 3 new keys replace them every 20 steps | crash at `idempotency.after-claim`, the handler failing after its side effect (`idempotency.handler-after-effect`, so the claim is released), pause past the 30 s lease | a stored reply never changes; one execution per claim; no claim on a key starts while another claim on it is live (each effect row records its claim's start, lease and release); the stored reply comes from the final claim (side effects at most 1 per reply); every replay and every caller gets the stored reply. Not covered: lease renewal (an execution takes no simulated time unless it pauses, and a paused replica's heartbeat is frozen) |
| `outbox` | 2 app replicas emitting in transactions (half roll back), 2 relays, 2 consumer replicas taking turns on one deduplicated subscription of the memory transport | crash at `outbox.after-insert` / `after-publish` / `before-mark`, at `queue.before-ack` and at `idempotency.after-claim`, 35 s delay at `after-publish`, duplicate delivery, relay pause up to 60 s | nothing rolled back escapes; every committed message is published; under these faults each is handled once, and a copy that arrives while a crashed consumer's claim still holds its key is redelivered, not dropped; a row that left `pending` is never written again (a sqlite trigger logs every such write, so a stale relay's unfenced mark or release is caught); no row left `pending` or `dead`. Not covered: two handlers of one message running at the same time (consumer ticks never overlap), a consumer dying between its handler's commit and the stored reply, where a message is handled twice, and a stale release that clears another relay's live claim on a row still `pending` (the trigger cannot tell who wrote; at-least-once delivery and deduplication absorb the extra publish) |
| `workflow` | 3 engine replicas, a signal sender, up to 8 order sagas (reserve → two-branch pick/pack fan-out → sleep → approval → charge → ship, 30 % told to fail) | crash at `workflow.after-step-fn`, `workflow.before-journal` and `workflow.after-journal`; 35 s delay after a step body and before a journal write (a stale owner's late write, refused by the epoch fence); extra signals; engine pause up to 90 s. Lease renewal is not exercised: `workflow.lease-renew` is never reached, since a paused replica's heartbeat does not fire and after the thaw the lease is already marked lost | step results never overwritten; every journal row holds the key its branch and call number must hold, and each fan-out row its own branch's result; no instance ends failed; compensations newest first, each with an effect (at least once); transactional effects match the journal exactly; one signal per wait, consumed with its journal row; every instance terminal, completed or compensated as its input and approval say |

## Recipes

A step-by-step guide to writing a suite, reading its report and replaying a seed: [simulation recipes](recipes/README.md).
