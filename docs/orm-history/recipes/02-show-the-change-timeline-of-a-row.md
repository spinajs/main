# Show the change timeline of a row

An admin screen needs a "History" tab under an invoice: every change, oldest first, with who made it and which fields moved. `Invoice.history().of(id)` and `invoice.history().entries()` return the row's entries, and a query narrows them to operations, columns or a time window and pages through long histories.

## When to use

- A detail page shows the changes of one record with their author.
- A support tool answers "when did this field change, and from what".
- You need the full history of a row in pages, for an export.

## What you need

- Packages: `@spinajs/orm-history`
- A model tracked with `@History()` ([Keep a history of every change to a model](01-keep-a-history-of-a-model.md))

## Steps

1. Read the entries of one row. `of(id, query)` on the model takes the key; `entries(query)` on a loaded row reads the row's own.

2. Map each `HistoryEntry` to what the screen shows. `actor` is the principal that made the change, `onBehalfOf` the person acting through it when impersonating, `changed` the columns that changed.

3. Page with `afterSeq`: pass the `seq` of the last entry you got, until a page comes back empty or shorter than `limit`.

```ts sample
import { Model, ModelBase, Primary } from '@spinajs/orm';
import { History } from '@spinajs/orm-history';
import type { HistoryEntry, TrackedModel, TrackedRow } from '@spinajs/orm-history';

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

export interface TimelineItem {
  seq: number;
  at: Date;
  op: string;
  by: string;
  fields: readonly string[];
  before: Readonly<Record<string, unknown>> | null;
  after: Readonly<Record<string, unknown>> | null;
}

function toItem(e: HistoryEntry): TimelineItem {
  return {
    seq: e.seq,
    at: e.at,
    op: e.redacted ? 'erased' : e.op,
    by: e.onBehalfOf ? `${e.onBehalfOf} as ${e.actor}` : e.actor,
    fields: e.changed,
    before: e.before,
    after: e.after,
  };
}

export async function timelinePage(id: number, afterSeq?: number): Promise<TimelineItem[]> {
  const entries = await Invoice.history().of(id, { afterSeq, limit: 50 });
  return entries.map(toItem);
}

export async function statusChangesIn(invoice: Invoice, from: Date, to: Date): Promise<TimelineItem[]> {
  const entries = await invoice.history().entries({ changed: ['Status'], from, to });
  return entries.map(toItem);
}

export async function wholeHistory(id: number): Promise<HistoryEntry[]> {
  const all: HistoryEntry[] = [];
  let afterSeq: number | undefined;
  for (;;) {
    const page = await Invoice.history().of(id, { afterSeq, limit: 1000 });
    all.push(...page);
    if (page.length < 1000) return all;
    afterSeq = page[page.length - 1].seq;
  }
}
```

## How it works

Each read lists the row's `data` events of the model's trail, on the model's connection, in `seq` order. `seq` is the position in the trail table, so it is the cursor for paging; `at` is when history recorded the statement, to the millisecond. `before` holds the previous values of the changed columns, `after` the row after the write (the whole row, or the key with the tracked columns when the model records `columns`), so every entry stands on its own. Values are raw driver values as JSON: a date is ISO text, not a `Date`.

| Query field | Default | Use |
| --- | --- | --- |
| `limit` | 100 | 1 to 1000 entries a read |
| `afterSeq` | none | Next page after this `seq` |
| `ops` | all | Only `insert`, `update`, `delete`, `soft_delete`, `restore` |
| `from`, `to` | none | Inclusive bounds on `at` |
| `changed` | none | Only entries that changed one of these columns |

Details: [Reading history](../02-reading-history.md).

## Variations

- A model tracked by `registerHistory()` or by an `audit.data.rules` entry has no typed `history()`: `historyOf(Model).of(id)` and `historyOf(row).entries()` return the same.
- Follow every change of a model, for a projection or a sync job: `since(seq, query)` pages through all rows of the model in `seq` order. Keep the last `seq` you processed. The feed also holds `lost` markers (`op: 'lost'`, `id: '*'`), which are not rows:

  ```ts sample
  import type { ModelBaseClass } from '@spinajs/orm';
  import { historyOf } from '@spinajs/orm-history';

  export async function followChanges(model: ModelBaseClass, after: number, handle: (op: string, id: string) => Promise<void>): Promise<number> {
    const entries = await historyOf(model).since(after, { limit: 500 });
    for (const e of entries) if (e.op !== 'lost') await handle(e.op, e.id);
    return entries.at(-1)?.seq ?? after;
  }
  ```

- The last entry of many rows at once: `latest(ids)` returns a map from id to entry, one index read per id.

## Pitfalls

- `changed` filters the payload, which the trail cannot index: a narrow filter over a long history reads all of it in pages of 1000 events. Bound it with `from`, `to` or `afterSeq`.
- Inserts and deletes list no changed column, so a `changed` filter never returns them. Ask for them with `ops: ['insert', 'delete']`.
- `limit` outside 1 to 1000 is refused with `HistoryConfigError`.
- An entry erased with `forget` keeps its place in the timeline with `redacted: true` and no payload; show it as erased, not as an empty change.
- An integer key beyond `Number.MAX_SAFE_INTEGER` must be passed as a string or a bigint; a rounded number is refused.
- The reads apply no authorization. An endpoint that exposes them checks who may see the record's history.
- Inside a tenant scope of `@spinajs/tenancy-orm` the reads are refused with `NotSupported`: call them outside a scope or inside `runAcrossTenants(reason)`.

## See also

- [Reading history](../02-reading-history.md)
- [Read a row as it was at a past date](03-read-a-row-as-it-was.md)
- [Find who changed a row and what else they changed](04-find-who-changed-what.md)
- [Page and stream large result sets](../../orm/recipes/06-page-and-stream-large-results.md)
