# Simulate a crash at a named fault point

The hard bugs of durable code hide in the gap between two writes: the message went out but was not marked, the step ran but its journal row did not commit. The outbox relay, the workflow engine, the scheduler, the queue and idempotency call a `FaultInjector` at exactly those gaps. Register one of your own in a test and you can crash or fail the process there on purpose, then check that another replica recovers.

## When to use

- You rely on the outbox, workflows, scheduled runs or idempotency keys and want a test that proves the guarantee you depend on (at least once, no lost step, no double charge).
- You changed a handler or a step and must check it tolerates a repeat after a crash.
- You want to know which fault points a scenario passes, in order.

## What you need

- Packages: `@spinajs/durable`, `@spinajs/di`, and the package under test (`@spinajs/queue`, `@spinajs/workflow`, `@spinajs/scheduler` or `@spinajs/idempotency`)
- A `FakeClock`, so the test can move past a lease or claim: [Test lease and retry timing with a fake clock](05-test-with-a-fake-clock.md)

## Steps

1. Write a `FaultInjector` that records every point it passes and, when armed, throws there. An error with `crash: true` stands for a dead process; any other error is an ordinary failure (the database is away, the disk is full).
2. Register it for `FaultInjector` before anything resolves the component under test: each of them injects the fault injector when it is built.

```ts sample
import { DI } from '@spinajs/di';
import { FaultInjector, type FaultPointName } from '@spinajs/durable';

export class SimulatedCrash extends Error {
  public readonly crash = true;

  constructor(point: FaultPointName) {
    super(`simulated crash at ${point}`);
    this.name = 'SimulatedCrash';
  }
}

type Rule = (point: FaultPointName, detail?: Record<string, unknown>) => Error | undefined;

export class ScriptedFaults extends FaultInjector {
  public static hits: string[] = [];
  protected static rule: Rule | undefined;

  public static crashOnce(point: FaultPointName): void {
    let fired = false;
    ScriptedFaults.rule = (p) => {
      if (fired || p !== point) return undefined;
      fired = true;
      return new SimulatedCrash(point);
    };
  }

  public static failWhile(point: FaultPointName, error: () => Error, until: () => boolean): void {
    ScriptedFaults.rule = (p) => (p === point && !until() ? error() : undefined);
  }

  public static reset(): void {
    ScriptedFaults.rule = undefined;
    ScriptedFaults.hits = [];
  }

  public point(name: FaultPointName, detail?: Record<string, unknown>): void {
    ScriptedFaults.hits.push(name);
    const error = ScriptedFaults.rule?.(name, detail);
    if (error) throw error;
  }
}

export function installScriptedFaults(): void {
  DI.register(ScriptedFaults).as(FaultInjector);
}
```

3. Arm a point, drive the component by hand, and assert what the next replica does. With the outbox enabled and a message emitted in a committed transaction, a crash between publish and mark leaves the row claimed; once the claim ends, a second relay publishes it again with the same `MessageId`:

```ts
ScriptedFaults.crashOnce('outbox.after-publish');

const first = await DI.resolve(OutboxRelay, [{ replicaId: 'relay-1', autoStart: false }]);
await assert.rejects(first.tick(), SimulatedCrash);

await clock.advance(30_000); // queue.outbox.claimTtl
const second = await DI.resolve(OutboxRelay, [{ replicaId: 'relay-2', autoStart: false }]);
await second.tick();

// the transport saw the message twice: consumers must tolerate the repeat
```

## How it works

1. `FaultInjector` is an abstract class with one method, `point(name, detail)`. `NoFaults` is the registered default and does nothing, so production code pays one empty call per point.
2. The components inject it through DI, so `DI.register(...).as(FaultInjector)` before they resolve replaces it everywhere. A component built before the registration keeps `NoFaults`.
3. Each point passes a `detail` object that names what it is working on, so a rule can crash for one message, instance or step only:

| Point | Called by | Detail | A crash there stands for |
| --- | --- | --- | --- |
| `outbox.after-insert` | outbox writer, after the outbox row is written in the business transaction | `messageId`, `connection` | the process dying before the commit |
| `outbox.after-publish` | outbox relay, after the transport confirmed | `messageId`, `connection` | published but not marked: the row is published again |
| `outbox.before-mark` | outbox relay, just before the row is marked `published` | `messageId`, `connection` | the same gap, one call later |
| `workflow.before-journal` | workflow engine, before a journal row is written | `instanceId`, `key` | the activation dying before the call is recorded |
| `workflow.after-step-fn` | workflow engine, after a step body returned | `instanceId`, `key` | the step ran but its result is not recorded: the body runs again |
| `workflow.after-journal` | workflow engine, after a journal row is written | `instanceId`, `key` | the activation dying right after a recorded call |
| `workflow.lease-renew` | workflow engine, in each lease renewal | `instanceId`, `replicaId` | the replica dying while an instance runs |
| `scheduler.lease-renew` | scheduler, in each run lease renewal | `runId`, `attempt` | the replica dying while a run executes |
| `queue.before-ack` | queue service, after the handler and before the transport ack | `messageId`, `subscriptionId` | handled but not acknowledged: the delivery comes again |
| `idempotency.after-claim` | idempotency leases, after a key is claimed | `key` | the process dying while it holds the key |

4. What a component does with the thrown error is its own contract. The workflow engine and the outbox relay treat `crash: true` as a dead replica: they stop writing at once and leave the rows to another replica's lease or claim. A plain error goes the way of any failure at that spot.

See [Fault points](../README.md#fault-points), the outbox's [Guarantees](../../queue/10-outbox.md#guarantees) and the workflow [delivery guarantees](../../workflow/05-operations.md).

## Variations

- **Trace a scenario.** Leave the injector unarmed and read `ScriptedFaults.hits` after the run: it lists the points passed, in order, which is the quickest way to see which gaps a scenario crosses.
- **An outage instead of a crash.** `ScriptedFaults.failWhile('workflow.lease-renew', () => new Error('database unreachable'), () => restored)` fails every renewal until the test sets `restored`, to check that the lease is lost after a full TTL and taken over.
- **One target only.** Match on `detail` in the rule, for example `detail?.key === 'step:charge#1'`, to crash one workflow step and not the others.

## Pitfalls

- **DI keeps registrations across tests.** Register the injector once for the whole run, keep it inert until a test arms it, and call `ScriptedFaults.reset()` after each test.
- **Registering after the component resolved.** The component already holds `NoFaults` and the rule never fires. Register before the app boots, or start from a fresh container.
- **A crash is not a failure.** An error without `crash: true` is handled as an ordinary error. Thrown at `outbox.after-publish`, it fails that relay pass, which is logged and tried again at the next tick; a crash there stops the relay loop for good, as the death of its process.
- **Never register a test injector in production.** It is a test double; `NoFaults` is the only implementation meant to ship.

## See also

- [Fault points](../README.md#fault-points)
- [Test lease and retry timing with a fake clock](05-test-with-a-fake-clock.md)
- [Send a message only when your transaction commits](../../queue/recipes/05-emit-with-your-transaction.md)
- [Handle each event once](../../queue/recipes/06-handle-each-event-once.md)
