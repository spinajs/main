# Read a row as it was at a past date

A customer disputes a charge: "my invoice was still a draft on March 1st". `Invoice.history().asOf(id, at)` answers what the row held at that instant, from the trail alone, and says so when the trail cannot tell. For many rows at once, `latestBefore(ids, at)` returns each row's last entry, and `HistoryCoverage` tells you whether a missing entry means "unchanged" or "not recorded".

## When to use

- A dispute, an audit or a support case asks for the state of a record at a date.
- A month-end report must use the values rows held at the cut-off, not today's.
- You rebuild a past state of a set of rows and must not guess where history has gaps.

## What you need

- Packages: `@spinajs/orm-history`
- A model tracked with `@History()` ([Keep a history of every change to a model](01-keep-a-history-of-a-model.md))

## Steps

1. Ask `asOf(id, at)` and handle all four states. `present` carries the stored row, `absent` a delete or a row that did not exist yet, `redacted` a history erased with `forget`, `unknown` an instant the retained entries cannot decide.

2. For many rows, read `latestBefore(ids, at)`, then the coverage of the entity with `HistoryCoverage.since(trail, connection, entity)`. Trust a missing id only when coverage starts at or before the instant. Read the entries first, then the coverage: retention can only move coverage forward between the two reads.

```ts sample
import { DI } from '@spinajs/di';
import { Model, ModelBase, Primary } from '@spinajs/orm';
import { History, HistoryCoverage } from '@spinajs/orm-history';
import type { TrackedModel, TrackedRow } from '@spinajs/orm-history';

export interface Invoice extends TrackedRow {}

@Model('invoice')
@History()
export class Invoice extends ModelBase<Invoice> {
  declare static history: TrackedModel['history'];

  @Primary()
  public Id: number;

  public Status: string;

  public Total: number;
}

export async function statusAt(id: number, at: Date): Promise<string> {
  const then = await Invoice.history().asOf(id, at);
  switch (then.state) {
    case 'present':
      return String(then.row.Status);
    case 'absent':
      return then.seq === null ? 'not created yet' : 'deleted';
    case 'redacted':
      return 'erased on request';
    case 'unknown':
      return 'not known';
  }
}

export type StatusAtCutoff = { id: string; status: string } | { id: string; status: null; reason: 'deleted' | 'erased' | 'no change in covered range' | 'not recorded' };

export async function statusesAt(ids: readonly string[], cutoff: Date): Promise<StatusAtCutoff[]> {
  const last = await Invoice.history().latestBefore(ids, cutoff);
  const coveredSince = await DI.resolve(HistoryCoverage).since('history', 'default', 'invoice');
  const covered = coveredSince !== undefined && coveredSince.getTime() <= cutoff.getTime();

  return ids.map((id): StatusAtCutoff => {
    const entry = last.get(id);
    if (!entry) return { id, status: null, reason: covered ? 'no change in covered range' : 'not recorded' };
    if (entry.redacted) return { id, status: null, reason: 'erased' };
    if (entry.op === 'delete') return { id, status: null, reason: 'deleted' };
    return { id, status: String(entry.after?.Status) };
  });
}
```

`'no change in covered range'` means the trail holds every change of the entity from the start of coverage on, and none of this row between that start and the cut-off. The row was neither inserted nor changed by a tracked write in that range; its state at the cut-off is whatever it held when coverage began, which the trail does not hold. Every other answer comes from an entry.

## How it works

Every entry holds the whole row in `after` (the key and the tracked columns when the model records `columns`), so one entry decides an instant: `asOf` reads the row's last retained entry at or before `at`, by `seq`, and never replays older ones. An entry exactly at `at` counts; of two entries in the same millisecond the later `seq` wins.

`asOf` answers `unknown` rather than guess: when the row's first retained entry is not its insert (the row predates tracking, or retention pruned it), when the entity has no retained change at or before `at`, or when a `lost` marker (an insert whose keys were not reported) falls between the deciding entry and `at`.

`latestBefore` does not judge: an absent id only means the trail holds no entry of it up to the instant. Coverage is the instant from which the trail holds every change of the entity's recorded columns. It starts at the first boot that tracks the entity and moves forward on a `lost` marker and on retention runs.

Details: [As-of and erasure](../03-as-of-and-erasure.md), [Many rows at once](../02-reading-history.md#many-rows-at-once), [Coverage](../05-coverage.md).

## Variations

- On a loaded row: `invoice.history().asOf(at)`.
- The last entry of each row with no instant: `latest(ids)`.
- Compare the past with now: `current(ids)` reads the rows themselves and encodes them the way `after` reads back from the trail, so you can compare a row with a past entry's `after` by deep equality (the cases where equal data still differs are in [Many rows at once](../02-reading-history.md#many-rows-at-once)).
- Rows that hold a value now: `currentWhere({ Status: 'open' }, 100)`, in primary-key order. Only columns history records may be named.

## Pitfalls

- `row` and `after` are stored rows, not models: raw column values as JSON, no converters, `@Hidden()` and excluded columns left out. A date is ISO text.
- A soft-deleted row is `present`, with its soft-delete column set.
- After retention prunes a trail with `retentionDays`, instants before the oldest retained change of the entity answer `unknown`. Pick a trail whose retention covers the questions you need to answer.
- `HistoryCoverage.since` takes the entity name: the table name unless `@History({ entity })` names another. It answers `undefined` for an entity that was never covered, or a connection without `history_coverage`.
- Coverage is about the columns the model records. A column it excludes or masks is never covered: an update of only that column leaves no entry, inside the covered range too.
- `at` is the application's clock when the statement ran, not the commit time.

## See also

- [As-of and erasure](../03-as-of-and-erasure.md)
- [Coverage](../05-coverage.md)
- [Limits](../04-limits.md)
- [Show the change timeline of a row](02-show-the-change-timeline-of-a-row.md)
