# A replayable domain

A computation becomes replayable when four parts exist: the state it reads is tracked, each run is recorded, a `RecordingSource` loads the recording, and a `Replayer` evaluates it again. A process also needs one `StateSource`, shared by every domain. `@spinajs/replay` ships none of them; this page builds all of them for one domain.

## How it works

1. **Track the state.** Every model the computation reads gets a history, for example `@History()` of [`@spinajs/orm-history`](../orm-history/01-tracking-models.md). Coverage starts at the next boot.
2. **Record each run.** When the computation runs, it stores what it read as input, what it answered, and when.
3. **Load the recording.** A `RecordingSource` with the domain's name turns a stored run into a `Recording`.
4. **Rebuild the state.** The process's `StateSource` answers `StateView.keys` and `select` at the recording's instant, from the current rows and the history.
5. **Evaluate again.** A `Replayer` with the domain's name runs the computation's rule against the view and answers a `ReplayOutcome`.
6. `ReplayService.replay(domain, id)` ties them together ([Replay service](03-replay-service.md)).

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `RecordingSource` | `RecordingSource`, one per domain | none | none | `@Injectable(RecordingSource)` on a subclass; set `domain`, implement `load(id)`. |
| `Replayer` | `Replayer`, one per domain | none | none | `@Injectable(Replayer)` on a subclass; set `domain`, implement `replay(recording, view, signal, budget)`. |
| `StateSource` | `StateSource`, one for all domains | none | `HistoryStateSource` of `@spinajs/replay-orm` | `@Injectable(StateSource)` on a subclass; implement `view(at, window, budget, signal)` for every entity any domain reads. |
| `ArtifactSource` | resolved by the replayer | none | none | A subclass with `kind` and `load(hash)`, for a computation that ran on a versioned artifact (a compiled policy, a rule set). |

## Important behaviour

- One `StateSource` serves every domain of the process. When several are registered, the one registered last is used: import `@spinajs/replay-orm`, and `@spinajs/authz-replay`, which imports it, before your own source ([why](03-replay-service.md#services-and-extension-points)).
- `@spinajs/replay-orm` registers `HistoryStateSource` when its index is imported: an application that installs it needs no `StateSource` of its own (the package does step 4, "Rebuild the state") and makes each model readable with `registerReplayState`.
- A model the state source reads must be tracked before the instants you want to replay: [coverage](../orm-history/05-coverage.md) starts at the boot that tracks it, and every earlier instant is a gap.
- Writes the history does not see (raw SQL, builders without a model) show as gaps, never as a wrong state.
- The recorded and the replayed outcome compare as JSON. Store the outcome in a form that reads back the same: a database that returns a boolean column as `1` turns every replay `divergent` unless the source converts it.

## Best practices

- Record the instant after the computation read its state, and its duration: the window reaches `durationMs` back from it.
- Keep the domain name the same in the recording, the source and the replayer: a recording of another domain is `unreplayable`.
- Read every input through the view, so the service sees a failed read; answer `'unknown'` with the input in `missing` when a key is a gap.

## Examples

### Replay a salesman's discount approval

A salesman may give a discount up to the limit set for them. Was an approval right under the limit of that moment, even after the limit changed?

```ts sample
import { randomUUID } from 'node:crypto';

import { DI, Injectable } from '@spinajs/di';
import { Model, ModelBase, Primary } from '@spinajs/orm';
import type { ModelBaseClass } from '@spinajs/orm';
import { History, HistoryCoverage, historyOf } from '@spinajs/orm-history';
import type { HistoryEntry, HistoryOp, TrackedModel, TrackedRow } from '@spinajs/orm-history';
import { RecordingSource, RecordingUnreadable, ReplayHistory, ReplayService, Replayer, StateSource, stateAt } from '@spinajs/replay';
import type { ChangePage, ChangeReader, KeyState, Recording, ReplayBudget, ReplayChange, ReplayOutcome, ReplayReport, ReplayWindow, StateView } from '@spinajs/replay';

// 1. The state the approval reads, tracked in the trail `history`.
export interface DiscountLimit extends TrackedRow {}

@Model('discount_limit')
@History({ columns: ['MaxPercent'] })
export class DiscountLimit extends ModelBase<DiscountLimit> {
  declare static history: TrackedModel['history'];

  @Primary()
  public Id: string;

  public MaxPercent: number;
}

// 2. One row per approval: what it read, what it answered, when.
@Model('discount_decision')
export class DiscountDecision extends ModelBase<DiscountDecision> {
  @Primary()
  public Id: string;

  public SalesmanId: string;
  public OfferId: string;
  public Percent: number;
  public Allowed: boolean;
  public DecidedAt: string;
  public DurationMs: number;
}

export async function approveDiscount(salesmanId: string, offerId: string, percent: number): Promise<boolean> {
  const started = Date.now();
  const limit = await DiscountLimit.where('Id', salesmanId).first();
  const allowed = percent <= (limit?.MaxPercent ?? 0);
  const decidedAt = Date.now();
  await DiscountDecision.insert({ Id: randomUUID(), SalesmanId: salesmanId, OfferId: offerId, Percent: percent, Allowed: allowed, DecidedAt: new Date(decidedAt).toISOString(), DurationMs: decidedAt - started });
  return allowed;
}

// 3. The recordings of the domain `discount`.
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
    // Boolean(): a driver may return the column as 0 or 1, which never equals a replayed true or false.
    return { id, domain: 'discount', at, now: at, durationMs: row.DurationMs, outcome: Boolean(row.Allowed), versions: {}, payload };
  }
}

// 4. The state of tracked models at an instant, for every domain of the process.
const ROW_OPS: readonly HistoryOp[] = ['insert', 'update', 'delete', 'soft_delete', 'restore'];

function toChange(e: HistoryEntry): ReplayChange {
  const common = { entity: e.entity, key: e.id, at: e.at, seq: e.seq, traceId: e.traceId };
  const op = e.op === 'insert' ? 'add' : e.op === 'delete' ? 'remove' : 'put';
  if (e.redacted) return { ...common, op, image: null, before: null };
  if (op === 'add') return { ...common, op, image: e.after, before: null };
  if (op === 'remove') return { ...common, op, image: e.before, before: e.before };
  return { ...common, op, image: e.after, before: e.before !== null && e.after !== null ? { ...e.after, ...e.before } : null };
}

const TRACKED = new Map<string, ModelBaseClass>([['discount_limit', DiscountLimit]]);

function tracked(entity: string): ModelBaseClass {
  const model = TRACKED.get(entity);
  if (model === undefined) throw new Error(`no tracked model is registered for ${entity}`);
  return model;
}

const reader: ChangeReader = {
  afterInstant: async (entity: string, at: Date, page: ChangePage) =>
    (await historyOf(tracked(entity)).since(page.after ?? 0, { from: new Date(at.getTime() + 1), ops: ROW_OPS, limit: Math.min(page.limit, 1000) })).map(toChange),
  latest: async (entity: string, keys: readonly string[], at?: Date) => {
    const history = historyOf(tracked(entity));
    const found = at === undefined ? await history.latest(keys) : await history.latestBefore(keys, at);
    return new Map([...found].map(([key, entry]): [string, ReplayChange] => [key, toChange(entry)]));
  },
  coveredSince: (entity: string) => DI.resolve(HistoryCoverage).since('history', 'default', entity),
};

@Injectable(StateSource)
export class TrackedModelsState extends StateSource {
  view(at: Date, window: ReplayWindow, budget: ReplayBudget, signal: AbortSignal): StateView {
    let loaded: Promise<ReplayHistory> | undefined;
    const history = (): Promise<ReplayHistory> => (loaded ??= ReplayHistory.load(reader, at, [...TRACKED.keys()], { ...budget, window }, signal));

    const keys = async (entity: string, ids: readonly string[]): Promise<ReadonlyMap<string, KeyState>> => {
      const h = await history();
      const current = await historyOf(tracked(entity)).current(ids);
      await h.catchUp();
      const heads = await h.headOf(entity, ids);
      const befores = await h.beforeOf(entity, ids);
      const since = await h.since(entity);
      return new Map(
        ids.map((id): [string, KeyState] => {
          const after = h.afterFor(entity, id);
          const before = befores.get(id);
          if (heads.get(id)?.seq !== (after.at(-1) ?? before)?.seq) return [id, { known: false, reason: `${entity} ${id} changed during the replay` }];
          return [id, stateAt(at, { entity, current: current.get(id), after, before, since, window, precisionMs: h.precisionMs })];
        }),
      );
    };

    return { at, keys, select: (entity: string) => Promise.resolve({ rows: [], gaps: [{ input: entity, reason: 'this state source answers keys only' }] }) };
  }
}

// 5. The approval rule, evaluated at the recording's instant.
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
    return { outcome: percent <= Number(limit.value?.MaxPercent ?? 0), missing: [], divergences: [], evidence: 'outcome' };
  }
}

// 6. Replay one approval.
export async function replayApproval(id: string): Promise<ReplayReport | undefined> {
  return (await DI.resolve(ReplayService)).replay('discount', id);
}
```

What the report says:

| Situation | `replay` | Detail |
| --- | --- | --- |
| The limit at the approval allowed the discount, and the approval said yes | `faithful` | `evidence: 'outcome'` |
| The approval said yes, the limit of that moment says no (a bug, or a limit changed past the history) | `divergent` | `{ part: 'outcome', recorded: 'true', replayed: 'false' }` |
| The limit changed within seconds of the approval | `unreplayable` | `missing`: `change seq <n> at <instant> is within the ambiguity window of the decision` |
| The approval is older than the limit's tracking | `unreplayable` | `missing`: `the discount_limit history starts at <instant>` |
| The limit row was updated with raw SQL after its last recorded change | `unreplayable` | `missing`: `the current discount_limit differs from its last logged change (seq <n>): a write outside the changelog` |

The trail `history` and `history_coverage` live on the default connection, created by the migrations of `@spinajs/orm-history`; a table for `discount_decision` is the application's own migration.

## Related

- [Replay service](03-replay-service.md): the flow, the verdict rules and the limits.
- [History scan](02-history-scan.md): the read order the state source follows.
- [Tracking models](../orm-history/01-tracking-models.md): `@History`, `registerHistory` and trails.
- [Trails and guarantees](../audit/01-trails-and-guarantees.md): another place to store recordings, with retention and sealing.
