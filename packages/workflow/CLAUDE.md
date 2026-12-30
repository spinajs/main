# @spinajs/workflow

For editing this package. Usage: [docs/workflow](../../docs/workflow/README.md). Read [durable](../durable/CLAUDE.md).

Applications hold instances that sleep for weeks. A change here is replayed against journals an older release wrote:
a mistake fails those instances with `NonDeterminismError`, which is never compensated, or runs a payment twice.

## Test

From this folder: `npx mocha test/<file>.test.ts --grep "<name>" --bail`.

- `test/integration/*.pg-mysql.test.ts` skip themselves unless `SPINAJS_TEST_PG_HOST` or `SPINAJS_TEST_MYSQL_HOST` is
  set. They drop the workflow tables of that database.
- SQLite clamps `workflow.concurrency` to 1. Two activations of one replica at once run only in the integration tests
  and with `ParallelEngine` of `worker.test.ts`, for steps that open no transaction.
- `bootTestEnv()` (`test/support/env.ts`) gives a `FakeClock` and in-memory SQLite; call `(await engine()).tick()`
  (`test/support/engine.ts`) yourself. DI keeps registrations between boots: register only doubles a test can switch.
- After a change to claims, replay or crash handling, from the root: `npm run sim -- --suite workflow --seed 1`.

## Invariants

- **Stored formats are frozen**: the key `kind:name#n[@branch]`, the `branchId` hash, `WORKFLOW_NAMESPACE`, the text
  given to `unitHash`, `Meta`. Replays, `ctx.uuid()`, backoffs and every emit's `MessageId` derive from them.
- **An activation writes only through `InstanceStore.fenced()` or `update()`.** A bare model write commits after
  another replica took the instance over.
- **Lock the instance row first, then its steps and events**, as `fenced()`, `signal()`, `retry()` and the tenant
  deletion do. The other order can deadlock with a running activation.
- **A durable call takes its key before its first `await`** (`begin` calls `next()` at once). A later key follows the
  timing, and parallel calls swap results on replay.
- **`Meta.order` is taken inside the fence**, under the row lock, so it is the commit order the gate replays.
- **A failed journal write is not a step failure.** It goes through `journalWriteFailed()` and abandons the activation.
- **After a crash (`isCrash`) no activation of the replica writes or releases anything.** The leases expire.
- **Compensation is all or nothing**: `missingCompensations()` is checked before the pass starts.
- **The engine reads `ctx.interruption`, not what `run()` threw**: user code may catch the park.
- **Claims, heartbeats and releases use `workflowDriver()`; a transaction with models in it uses
  `scopedWorkflowDriver()`.** Under a connection router the models are on the tenant's connection.
- **Stored instants come from `DbClock`, timers from `Clock`**, because the clocks of replicas differ. A read that
  decides something is `.onPrimary()`.
- **A replay waits on no global timer** (`nextMacrotask`, `Lineage.currentTurn`): fake timers in an application's tests
  would stall it.
- **`WorkflowTenancy`, `SignalAuthorizer` and listeners are read at every call**: an application may register its own
  after the service was built. In new code use `@LazyInject`, which resolves at each read; `@Autoinject` keeps the
  first one.
- **`Model.create()` gets `jsonColumn(value)` for a `@Json()` column**, because it reads a string as JSON text. The
  static `update()` gets the plain value.

## Where a change reaches further

- `index.ts` names each export: only what an application uses or replaces. Tests of this package import the rest from
  its file.
- Lines moved in `context.ts` or `engine.ts`: re-cut the ranges in `stryker.*.config.json` and in
  `scripts/mutation/README.md`. Check from the root: `node --test scripts/__tests__/mutation-shards.test.mjs`.
- A new field of `WorkflowInstanceView` or `WorkflowStepView` is shown to everybody with `workflow:read`, unless
  `packages/workflow-http/src/views.ts` leaves it out. A new error needs a status in `errors.ts` there.
- A name rule: `dto.ts` of `workflow-http` and `packages/compiler/src/extractors/workflows.ts`. The extractor also
  lists the `ctx` methods with a journaled callback.
- A lifecycle event or step kind: `packages/audit-workflow/src/schema.ts`. An engine `Reason` that is missing in
  `WORKFLOW_ENGINE_REASONS` is audited as `cancelled`.
- A table with rows of an instance: `tenant-rows.ts`, or the deletion of a tenant leaves them.

## Old patterns

They break the rules of `using-di` and `using-configuration`. Do not copy or extend them: `DI.resolve()` in
`context.ts`, `engine.ts`, `service.ts` and `worker.ts`; the functions that need the container in `sql.ts`, `health.ts`,
`lifecycle.ts` and `tenant-rows.ts`; the module state in `registry.ts`;
`resolveWorkflowConfig()`; `@Int8()` instead of `@Int64('number')`.
