# Steps and replay

## Steps

`ctx.step(name, fn, opts)` runs `fn` once and journals its result. A replay returns the journaled result without
running `fn`. Results are stored as JSON: a `Date` comes back as a string, and `undefined` keys drop. A result above
`workflow.maxStepResultBytes` (default 256 KiB) fails the step with `WorkflowStepResultTooLarge`.
`persistResult: false` stores nothing, and a replay resolves `undefined`.

A step runs **at least once**. A crash after `fn` returned and before its journal row committed runs it again on the
next owner. Make step bodies idempotent, or make them transactional.

## Transactional steps

`{ transactional: true }` runs `fn` and the journal row in one transaction on the workflow connection. A step that
writes only to that connection through the ORM is then **exactly once**: a crash rolls back both. On SQLite, the
engine clamps `workflow.concurrency` to 1, because a transaction holds the only writer.

```ts sample
import { Workflow, WorkflowDefinition, type WorkflowContext } from '@spinajs/workflow';

@Workflow('ledger')
export class LedgerWorkflow extends WorkflowDefinition<{ account: string }, void> {
  public async run(ctx: WorkflowContext<{ account: string }>): Promise<void> {
    await ctx.step('book', async () => {
      // ORM writes here share the step's transaction
    }, { transactional: true });
  }
}
```

## Retries

A failed step is retried under `retry` (the step's, else the `@Workflow` option, else `workflow.retry`; default 3
attempts, exponential, 1 s to 5 min). The backoff jitter is derived from the instance and the key, so a replay waits
the same time. A `NonRetryableError` fails at once. The final failure is journaled; a replay rethrows it as
`WorkflowStepFailed`.

## Journal keys and fan-outs

Every durable call takes a key `kind:name#n`. A replay maps each call to its recorded outcome by key. `n` counts
calls of the same kind and name **per branch**. Sequential code is one branch and keeps plain keys (`step:save#1`,
`step:save#2`).

Durable calls made in one synchronous turn are siblings, and the code after each of them is a branch of its own,
whose keys end in `@<branch>`. Non-durable awaits between the steps of a branch are safe, and so are `ctx.now()`,
`ctx.uuid()` and `ctx.random()` inside a branch:

```ts sample
import type { WorkflowContext } from '@spinajs/workflow';

export async function reserveAll(ctx: WorkflowContext, items: string[]): Promise<string[]> {
  return Promise.all(
    items.map(async (item) => {
      const reserved = await ctx.step('reserve', () => `reserved ${item}`);
      return ctx.step('charge', () => `charged ${reserved}`);
    }),
  );
}
```

Each `reserve` is called in the same turn, so each item has a branch, and every `charge` replays to its own item
whatever the timing of the work between the two steps.

**A branch must make a durable call before any non-durable await.** A branch that first awaits something else (an
HTTP call, a file read, a timer) has no identity yet: its calls are counted together with those of the other
branches, in the order they happen to be made ([what that costs](#when-branches-share-one-count)). Use `ctx.all`,
which names each branch before it runs:

```ts sample
import type { WorkflowContext } from '@spinajs/workflow';

export async function chargeAll(ctx: WorkflowContext, items: string[], priceOf: (item: string) => Promise<number>): Promise<string[]> {
  return ctx.all(items, async (item) => {
    const price = await priceOf(item);
    return ctx.step('charge', () => `charged ${item} ${price}`);
  });
}
```

- `ctx.all(items, fn)` runs one branch per item, named by its index: the order of `items` must be the same on every
  replay. `ctx.branch(name, fn)` runs one named branch. Neither writes a journal row.
- `ctx.all(items, fn, { concurrency: 4 })` runs at most four branches at a time. Each item keeps the branch of its
  index, whichever branch finishes first.
- The code after `ctx.all` or `ctx.branch` goes on in the branch the caller was in. A durable call started earlier in
  the same synchronous turn still forks: after `await Promise.all([ctx.step('a', ...), ctx.branch('b', ...)])` the
  code is in the branch after `a`.
- Without them, give the steps of such branches per-item names (`charge:${item}`), or make a durable call first. With
  per-item names every recorded result belongs to exactly one call, so the moment a call is made may differ between
  the first run and a replay.

### When branches share one count

In the shapes below, several pieces of code number their calls in one branch, in the order they happen to run. After
a crash, a replay with other timing then does one of two things. It hands one caller the journaled result of
another, and nothing reports it. Or it fails the instance with `NonDeterminismError` although the code did not
change, and an instance that failed with `non-determinism` is **not compensated**. Write the form on the right.

| Shape | Why the branches are not told apart | Write instead |
| --- | --- | --- |
| A branch awaits non-durable work before its first durable call | nothing marks where the branch starts | `ctx.all`, or a durable call first, or per-item names |
| Code goes on after `Promise.race`, `Promise.any` or a `Promise.all` that rejected, while code chained to the last call of the fan-out still makes durable calls | the two share the branch after that call | `ctx.branch` for each side, put the call that has code chained to it first, or wait for every branch (`Promise.allSettled`) |
| A durable call is started later, next to one still running | it is counted after it in the same branch | start concurrent calls in one synchronous turn |
| A concurrency limiter (`p-limit`, `p-map`, a hand-written pool) around `items.map(...)` | it starts most tasks later, in the context of whichever task just finished | `ctx.all(items, fn, { concurrency })`, or `ctx.branch` around each task |
| `AsyncResource.runInAsyncScope` or an `AsyncResource.bind` callback around each branch | it puts the previous async context back, so each branch looks like sequential code | `ctx.branch` inside the wrapper |
| Every branch awaits one durable promise first (`const user = ctx.step('load', ...)`, then `await user` in each) | they all resume where that one call left off | `ctx.all` for the branches, await that call before the fan-out and start each branch with a durable call of its own, or per-item names |

`AsyncLocalStorage.run()` of another store, such as a tracing span around each branch, is safe: it restores only its
own store.

A limiter of your own stays usable when each task is a named branch:

```ts sample
import type { WorkflowContext } from '@spinajs/workflow';

type Limit = <T>(task: () => Promise<T>) => Promise<T>;

export async function importAll(ctx: WorkflowContext, limit: Limit, files: string[], read: (file: string) => Promise<number>): Promise<string[]> {
  return Promise.all(
    files.map((file) =>
      limit(() =>
        ctx.branch(`file:${file}`, async () => {
          const rows = await read(file);
          return ctx.step('import', () => `${file}: ${rows} rows`);
        }),
      ),
    ),
  );
}
```

## Determinism

`run()` must make the same durable calls on every replay. Use `ctx.now()`, `ctx.uuid()` and `ctx.random()` instead of
`Date.now()`, `new Date()` and `Math.random()`; the compiler warns about the latter (`WF004`). Each journal row keeps
the number of its call in its branch. A replay fails with `NonDeterminismError` when the code changed under a running
instance: a call where its branch recorded another one, a repeated name called under another number, or a recorded
call that never comes (when the stall timer, `workflow.leaseTtl`, fires or at the end of the run). A crash in the
middle of a fan-out leaves some calls unrecorded; that is not a change, and the next activation runs them. Unchanged
code can fail the same way only in the shapes of [the table above](#when-branches-share-one-count). Change code under
running instances with a new version ([Versioning](04-versioning.md)).

## Parking

A sleep that is not due, a wait without an event, and a step waiting out its backoff do not suspend the run at once.
The activation parks only when every durable call in flight is parked and no new one is called for a macrotask. So a
branch that is still working can finish a `Promise.race` or a `Promise.all` first. Once `run()` settled, its result
stands, and the losers are abandoned: a loser that catches that cannot journal anything more. Parallel parks merge:
the instance waits if any call waits, wakes at the earliest wake time, and is woken by a signal for any of its
pending waits (`WaitingFor` is `'*'` when they wait for different names, which is why event names cannot contain `#`
or `*`). Code running next to a blocking call must reach its next durable call without a non-durable await;
otherwise it continues only when the park wakes.

Results are handed back in their recorded order: each step row keeps how many results the run had received when it
was called (`Meta.after`) and the position its result committed in (`Meta.order`), and a replay releases a recorded
result, one per event-loop turn, only once the calls before it have been made again; a call may be made earlier or
later than the first time. A sleep that woke and a wait that consumed an event or timed out are results like a
step's; `ctx.now()`, `ctx.uuid()` and `ctx.random()` return synchronously and are not.
