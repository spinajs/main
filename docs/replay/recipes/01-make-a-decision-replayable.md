# Make a decision replayable from the ORM history

A discount approval reads a salesman's limit, answers yes or no, and the limit changes the next week. Months later someone asks: was that approval right under the limit of that moment? Record each approval, register two small classes, and `ReplayService.replay('discount', id)` answers `faithful`, `divergent` or `unreplayable` with the reason.

## When to use

- A decision must be checked later against the data it saw: approvals, prices, eligibility, fraud scores.
- An auditor or a support engineer asks "why did the system answer that on that day?".
- You want to find decisions a bug got wrong, without trusting today's data.

## What you need

- Packages: `@spinajs/replay`, `@spinajs/replay-orm`, `@spinajs/orm-history`, `@spinajs/orm`
- The migrations of `@spinajs/orm-history` (the trail table `orm_history` and `history_coverage` on the default connection), and a table for your recordings.
- The models the decision reads must be tracked **before** the decisions you want to replay: history [coverage](../../orm-history/05-coverage.md) starts at the first boot that tracks them.

## Steps

1. Track the state the decision reads with `registerReplayState(Model, options)`. It calls `registerHistory` of `@spinajs/orm-history` and makes the model's table readable by replay. Importing `@spinajs/replay-orm` also registers `HistoryStateSource`, the one `StateSource` of the process.
2. Record each decision: its input, its answer, the instant after it read its state, and how long it read.
3. Add a `RecordingSource` for the domain: `load(id)` turns a stored decision into a `Recording`.
4. Add a `Replayer` for the domain: it runs the same rule against the `StateView` it gets, which holds the state at the recording's instant.
5. Call `ReplayService.replay(domain, id)`.

```ts sample
import { randomUUID } from 'node:crypto';

import { DI, Injectable } from '@spinajs/di';
import { Model, ModelBase, Primary } from '@spinajs/orm';
import { RecordingSource, RecordingUnreadable, ReplayService, Replayer } from '@spinajs/replay';
import type { Recording, ReplayOutcome, ReplayReport, StateView } from '@spinajs/replay';
import { registerReplayState } from '@spinajs/replay-orm';

@Model('discount_limit')
export class DiscountLimit extends ModelBase<DiscountLimit> {
  @Primary()
  public Id: string;

  public MaxPercent: number;
}

registerReplayState(DiscountLimit, { columns: ['MaxPercent'] });

@Model('discount_decision')
export class DiscountDecision extends ModelBase<DiscountDecision> {
  @Primary()
  public Id: string;

  public SalesmanId: string;
  public Percent: number;
  public Allowed: boolean;
  public DecidedAt: string;
  public DurationMs: number;
}

export function discountAllowed(percent: number, maxPercent: number): boolean {
  return percent <= maxPercent;
}

export async function approveDiscount(salesmanId: string, percent: number): Promise<{ id: string; allowed: boolean }> {
  const started = Date.now();
  const limit = await DiscountLimit.where('Id', salesmanId).first();
  const allowed = discountAllowed(percent, limit?.MaxPercent ?? 0);
  const decidedAt = Date.now();
  const id = randomUUID();
  await DiscountDecision.insert({ Id: id, SalesmanId: salesmanId, Percent: percent, Allowed: allowed, DecidedAt: new Date(decidedAt).toISOString(), DurationMs: decidedAt - started });
  return { id, allowed };
}

interface DiscountPayload {
  salesmanId: string;
  percent: number;
}

@Injectable(RecordingSource)
export class DiscountRecordings extends RecordingSource {
  readonly domain = 'discount';

  async load(id: string): Promise<Recording | undefined> {
    const row = await DiscountDecision.where('Id', id).first();
    if (row === undefined) return undefined;
    const at = new Date(row.DecidedAt);
    if (Number.isNaN(at.getTime())) throw new RecordingUnreadable(`discount decision ${id} has no valid DecidedAt`);
    const payload: DiscountPayload = { salesmanId: row.SalesmanId, percent: row.Percent };
    // A driver may return the column as 0 or 1, which never equals a replayed true or false.
    return { id, domain: 'discount', at, now: at, durationMs: row.DurationMs, outcome: Boolean(row.Allowed), versions: {}, payload };
  }
}

@Injectable(Replayer)
export class DiscountReplayer extends Replayer {
  readonly domain = 'discount';

  async replay(recording: Recording, view: StateView, signal: AbortSignal): Promise<ReplayOutcome> {
    const { salesmanId, percent } = recording.payload as DiscountPayload;
    const limit = (await view.keys('discount_limit', [salesmanId])).get(salesmanId);
    signal.throwIfAborted();
    if (limit === undefined || !limit.known) {
      return { outcome: 'unknown', missing: [{ input: 'discount_limit', key: salesmanId, reason: limit?.known === false ? limit.reason : 'not read' }], divergences: [] };
    }
    return { outcome: discountAllowed(percent, Number(limit.value?.MaxPercent ?? 0)), missing: [], divergences: [] };
  }
}

export async function checkApproval(id: string): Promise<ReplayReport | undefined> {
  const service = await DI.resolve(ReplayService);
  return service.replay('discount', id);
}
```

What the report says:

| Situation | `replay` | Detail |
| --- | --- | --- |
| The limit of that moment allowed the discount, and the approval said yes | `faithful` | `evidence: 'outcome'` |
| The approval said yes, the limit of that moment says no | `divergent` | `divergences: [{ part: 'outcome', recorded: 'true', replayed: 'false' }]` |
| The limit changed within seconds of the approval | `unreplayable` | `missing`: `change seq <n> at <instant> is within the ambiguity window of the decision` |
| The approval is older than the limit's tracking | `unreplayable` | `missing`: `the discount_limit history starts at <instant>` |
| The limit row was changed with raw SQL after its last recorded change | `unreplayable` | `missing`: `the current discount_limit differs from its last logged change (seq <n>): a write outside the changelog` |
| `checkApproval` got an id with no row | `undefined` | `load` returned `undefined` |

## How it works

- `DomainReplayService` finds the `RecordingSource` and the `Replayer` whose `domain` is `'discount'`, and the process's one `StateSource`. It resolves them on every call, so they can be registered any time before the first replay.
- It builds a window around the recording's instant from `durationMs`, `replay.clockSkewMs` and `replay.commitLagMs`, and asks `HistoryStateSource` for a view at that instant.
- `view.keys` reads the current row and its history, undoes the changes after the instant, and answers a `KeyState`: the value then, or `known: false` with the reason it cannot be proven.
- `verdictOf` compares your recorded `outcome` with the replayed one as JSON values and applies the [verdict rules](../03-replay-service.md#verdict-rules-verdictofrecorded-outcome).

The full flow is in [Replay service](../03-replay-service.md). [A replayable domain](../04-replayable-domain.md) builds the same domain with a hand-written `StateSource`, for a process that does not use `@spinajs/replay-orm`.

## Variations

- **Read a set of rows, not keys.** `view.select(entity, where)` answers the rows whose columns matched `where` at the instant, including rows that matched then and changed later, and the gaps that stop it answering in full:

  ```ts
  const { rows, gaps } = await view.select('discount_limit', { Region: 'EU' });
  if (gaps.length > 0) return { outcome: 'unknown', missing: [...gaps], divergences: [] };
  ```

- **A model tracked elsewhere.** A model that already has `@History()` or an `audit.data.rules` entry is made readable with `declareReplayState(Model, { entity, trail })`, with the entity and trail it is tracked under.
- **Explain the answer.** Put an explanation in the replayer's `tree`; the report carries it as is.

## Pitfalls

- **A determined answer with a gap.** An `outcome` other than `'unknown'` claims that nothing in `missing` could change it. When a key is a gap, answer `'unknown'` and name it.
- **A boolean that comes back as `1`.** The recorded and replayed outcomes compare as JSON: convert the stored value in `load`, or every replay is `divergent`.
- **A floating read of the view.** Await every `view.keys` and `view.select`: a read still running when the replayer answers makes the replay `unreplayable` (`input: 'state'`), and a read issued after the replay ended rejects.
- **Writes around the ORM.** Raw SQL and builders without a model leave no history. They show as gaps, never as a wrong state, but they make those decisions unreplayable.
- **Replaying inside a transaction.** `HistoryStateSource` refuses it with `ReplayReadInTransaction`; call `replay` outside one.
- **Columns the history does not record.** With `columns` or `exclude`, an image holds only the recorded columns. A replayer must not read any other.

## See also

- [Replay a recording and act on the verdict](02-replay-a-batch-by-verdict.md)
- [Test a replayer without a database](04-test-a-replayer-without-a-database.md)
- [Tracking models](../../orm-history/01-tracking-models.md): the options `registerReplayState` passes to `registerHistory`
- [State at an instant](../01-state-at-an-instant.md): how a `KeyState` and its gap reasons are computed
