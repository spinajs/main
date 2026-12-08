# History scan

`ReplayHistory` reads a history stream around a recording's instant, within a budget, through a `ChangeReader` you supply. It gives [`stateAt`](01-state-at-an-instant.md) its inputs: each key's changes after the instant, its last change before it, and the entity's coverage. Use it in a [`StateSource`](03-replay-service.md#services-and-extension-points) or wherever a replayer reads history itself.

## How it works

1. `ReplayHistory.load(reader, at, entities, limits, signal?)` checks the limits and runs the first pass of `catchUp()`.
2. A pass scans each entity with `reader.afterInstant(entity, from, { limit: 10_000, after })`, page after page, until a page comes back empty. The first pass starts at `at - window.beforeMs`; a later one starts `window.beforeMs` before the previous pass began.
3. Each page is checked: at most 10,000 changes, all of the scanned entity, in ascending `seq` above the cursor. A page that breaks this throws an `Error` naming the reader.
4. Each new change counts against `maxChanges`; past it the pass throws `ReplayBudgetExceeded`.
5. A change a pass reads new on a page after the first is held back from `afterFor` until a later pass reads it again. Such a page may have passed over an earlier change of the same key whose transaction was still open.
6. Per-key reads follow: `headOf` and `beforeOf` call `reader.latest` in batches of 500 keys, `since` calls `reader.coveredSince`.

Read in this order: load (the scan), the current rows, `catchUp()`, `headOf`, `beforeOf`, and `since` last. A write that commits between two reads then shows as a mismatch, never as a missing change.

## `ChangeReader`

The port a stream implements. Every read must be answered by the primary: a replica that lags shows a stream without its latest writes as complete.

| Method | Returns |
| --- | --- |
| `afterInstant(entity, at, page)` | Changes of `entity` whose `at` is strictly after `at`, in ascending `seq` above `page.after`, at most `page.limit`, read by one statement. An empty page means none is left; a shorter page does not. |
| `latest(entity, keys, at?)` | For each key, its last change at or before `at`, or its last change at all without `at`. Keys without one are absent. |
| `coveredSince(entity)` | From when every write of `entity` up to now is in the stream; `undefined` when never covered. |

`ChangePage` is `{ after?: number; limit: number }`: `after` is the last `seq` of the previous page.

## `ReplayHistory`

| Member | Meaning |
| --- | --- |
| `static load(reader, at, entities, limits, signal?)` | Loads and scans. Throws `RangeError` for an invalid `at` or limit, `ReplayBudgetExceeded` past `maxChanges`, `Error` for a broken page, the signal's reason on abort. |
| `catchUp()` | Scans what was committed since the previous pass. One pass at a time. |
| `afterFor(entity, key)` | The key's scanned changes in `seq` order, without the held-back ones. Throws for an entity that was not scanned. |
| `changesOf(entity)` | Every scanned change of the entity. |
| `beforeOf(entity, keys)` | Each key's last change at or before `at`. |
| `headOf(entity, keys)` | Each key's last change at any time; counts the keys against `maxKeys`. |
| `reserve(entity, keys)` | Counts keys against `maxKeys` before anything is read for them. |
| `since(entity)` | The entity's coverage, read on every call. |
| `at`, `entities`, `limits`, `window`, `precisionMs` | What the history was loaded with; `precisionMs` defaults to 1. |
| `changes`, `keys` | Changes scanned and distinct keys resolved so far. |

### Limits: `ReplayHistoryLimits`

| Member | Type | Allowed values | Meaning |
| --- | --- | --- | --- |
| `maxChanges` | `number` | integer, 0 or more | Distinct changes over all passes. |
| `maxKeys` | `number` | integer, 0 or more | Distinct keys `reserve` and `headOf` resolve. |
| `window` | `ReplayWindow` | `beforeMs`, `afterMs` finite, 0 or more | The ambiguity window; `beforeMs` sets where the scan starts. |
| `precisionMs` | `number` | finite, above 0; default 1 | The precision of instants inside images. |
| `now` | `() => number` | finite numbers; default `Date.now` | The clock catch-up passes overlap from. |

A value out of range throws a `RangeError` that names it: `ReplayHistory: maxChanges must be an integer of 0 or more, not NaN`.

### `ReplayBudgetExceeded`

Thrown when a read passes a limit. `limit` is `'maxChanges'` or `'maxKeys'`, `count` the number read. The [replay service](03-replay-service.md) turns it into an `unreplayable` verdict with `input: 'history-budget'`.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `ChangeReader` | none: an interface passed to `ReplayHistory.load` | none | `MemoryChangeReader` from `@spinajs/replay/testing` | Implement the three reads over your stream. |

### `ChangeReader`: a reader over `@spinajs/orm-history`

`@spinajs/orm-history` holds the row history of ORM models. Its entries map onto `ReplayChange`; an update's `before` holds only the changed columns, so the full before-image is `after` with them put back. `lost` markers are left out: they move coverage, which `coveredSince` reports.

```ts sample
import { DI } from '@spinajs/di';
import type { ModelBaseClass } from '@spinajs/orm';
import { HistoryCoverage, historyOf } from '@spinajs/orm-history';
import type { HistoryEntry, HistoryOp } from '@spinajs/orm-history';
import type { ChangePage, ChangeReader, ReplayChange } from '@spinajs/replay';

const ROW_OPS: readonly HistoryOp[] = ['insert', 'update', 'delete', 'soft_delete', 'restore'];

export function toChange(e: HistoryEntry): ReplayChange {
  const common = { entity: e.entity, key: e.id, at: e.at, seq: e.seq, traceId: e.traceId };
  const op = e.op === 'insert' ? 'add' : e.op === 'delete' ? 'remove' : 'put';
  // A forgotten row's entries keep no payload; stateAt never takes a null image for a state.
  if (e.redacted) return { ...common, op, image: null, before: null };
  if (op === 'add') return { ...common, op, image: e.after, before: null };
  if (op === 'remove') return { ...common, op, image: e.before, before: e.before };
  return { ...common, op, image: e.after, before: e.before !== null && e.after !== null ? { ...e.after, ...e.before } : null };
}

/** The history of the given models on one connection, read from one trail. */
export class OrmHistoryChangeReader implements ChangeReader {
  constructor(
    private readonly models: ReadonlyMap<string, ModelBaseClass>,
    private readonly trail = 'history',
    private readonly connection = 'default',
  ) {}

  async afterInstant(entity: string, at: Date, page: ChangePage): Promise<readonly ReplayChange[]> {
    // `from` is inclusive and instants have millisecond precision; history pages hold at most 1000 entries.
    const entries = await historyOf(this.model(entity)).since(page.after ?? 0, { from: new Date(at.getTime() + 1), ops: ROW_OPS, limit: Math.min(page.limit, 1000) });
    return entries.map(toChange);
  }

  async latest(entity: string, keys: readonly string[], at?: Date): Promise<ReadonlyMap<string, ReplayChange>> {
    const history = historyOf(this.model(entity));
    const found = at === undefined ? await history.latest(keys) : await history.latestBefore(keys, at);
    return new Map([...found].map(([key, entry]): [string, ReplayChange] => [key, toChange(entry)]));
  }

  coveredSince(entity: string): Promise<Date | undefined> {
    return DI.resolve(HistoryCoverage).since(this.trail, this.connection, entity);
  }

  private model(entity: string): ModelBaseClass {
    const model = this.models.get(entity);
    if (model === undefined) throw new Error(`no tracked model is registered for ${entity}`);
    return model;
  }
}
```

<!-- TODO(docs-hook): verify that `historyOf(Model).since()` reads the trail on the primary, as `latestBefore` and `latest` do on a table trail -->

`seq` counts per connection in a trail table, so one reader serves the models of one connection.

## Testing: `MemoryChangeReader`

`@spinajs/replay/testing` exports `MemoryChangeReader`, a `ChangeReader` in memory:

| Member | Meaning |
| --- | --- |
| `new MemoryChangeReader(pageSize = 1000)` | The most changes one `afterInstant` returns, whatever the caller asks. A page size that is not a positive integer throws `RangeError`. |
| `append(changes)` | Appends visible changes. Each entity numbers its changes from 1; `at` defaults to now; images go through JSON. |
| `appendPending(changes)` | Appends changes that stay invisible until `commit(pending)`: a transaction that commits late. |
| `cover(entity, since)` | Sets the entity's coverage. |
| `prune(cutoff)` | Drops changes at or before `cutoff` and moves every coverage up to it. |
| `beforeRead` | A hook run before every read with its name (`'afterInstant'`, `'latest'`, `'coveredSince'`), to write between the reads of a replay. |

## Important behaviour

- While a pass runs, and after one failed (the reader, the signal or a budget stopped it), every read throws. A later pass that completes makes the history answer again; it starts where the last completed pass started.
- A transaction open longer than `window.beforeMs` when a pass reads is not seen by that pass.
- `afterFor` of an entity that was not in `entities` throws instead of answering "nothing changed".
- `since` is not memoised: a retention run moves coverage, and it must be read after the history it vouches for.
- A reader that ignores `page.after` would loop forever; `ReplayHistory` refuses its second page instead.

## Best practices

- Pass every entity the replay may read to `load`: an entity added later was never scanned.
- Set `maxChanges` and `maxKeys` from [`replayLimits(domain)`](03-replay-service.md#configuration), or take the `budget` the service hands the replayer.
- Compare `headOf` with the last change `afterFor` and `beforeOf` show: a difference is a write that landed during the replay.

## Examples

### The state of keys at an instant, read in the safe order

```ts sample
import { ReplayHistory, stateAt } from '@spinajs/replay';
import type { ChangeReader, KeyState, RowImage } from '@spinajs/replay';
import { MemoryChangeReader } from '@spinajs/replay/testing';

export async function statesAt(reader: ChangeReader, at: Date, entity: string, keys: readonly string[], currentRows: (keys: readonly string[]) => Promise<ReadonlyMap<string, RowImage>>): Promise<Map<string, KeyState>> {
  const history = await ReplayHistory.load(reader, at, [entity], { maxChanges: 50_000, maxKeys: 5_000, window: { beforeMs: 6_000, afterMs: 1_000 } });
  const current = await currentRows(keys);
  await history.catchUp();
  const heads = await history.headOf(entity, keys);
  const befores = await history.beforeOf(entity, keys);
  const since = await history.since(entity);

  const out = new Map<string, KeyState>();
  for (const key of keys) {
    const after = history.afterFor(entity, key);
    const before = befores.get(key);
    const last = after.at(-1) ?? before;
    if (heads.get(key)?.seq !== last?.seq) {
      out.set(key, { known: false, reason: `${entity} ${key} changed during the replay` });
      continue;
    }
    out.set(key, stateAt(at, { entity, current: current.get(key), after, before, since, window: history.window, precisionMs: history.precisionMs }));
  }
  return out;
}

// In a test: an offer created before the instant and repriced after it.
export async function offerAtNoon(): Promise<KeyState | undefined> {
  const noon = new Date('2026-11-17T12:00:00.000Z');
  const reader = new MemoryChangeReader()
    .cover('offer', new Date('2026-11-01T00:00:00.000Z'))
    .append([
      { entity: 'offer', op: 'add', key: 'o-1', image: { Price: 100 }, at: new Date('2026-11-17T08:00:00.000Z') },
      { entity: 'offer', op: 'put', key: 'o-1', image: { Price: 80 }, before: { Price: 100 }, at: new Date('2026-11-17T15:00:00.000Z') },
    ]);
  const states = await statesAt(reader, noon, 'offer', ['o-1'], () => Promise.resolve(new Map([['o-1', { Price: 80 }]])));
  return states.get('o-1');
  // { known: true, value: { Price: 100 }, origin: 'history', seq: 2 }
}
```

## Related

- [State at an instant](01-state-at-an-instant.md): what `stateAt` does with these reads.
- [Reading history](../orm-history/02-reading-history.md#many-rows-at-once) of `@spinajs/orm-history`: `latestBefore`, `latest` and `current`.
- [Coverage](../orm-history/05-coverage.md): what `HistoryCoverage.since` answers.
